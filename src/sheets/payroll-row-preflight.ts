import type { Env, SheetsSyncJob } from "../types";
import { queueRetryDelaySeconds } from "../shared/retry";
import { isIsoDate } from "../shared/time";
import { readVerifiedSheetFormulaRanges, SheetsHttpError, SheetsReadNetworkError } from "./client";

type PayrollBlockReason =
  | "PAYROLL_SHEET_ROW_CONFLICT"
  | "PAYROLL_SHEET_FORMULA_CONFLICT"
  | "PAYROLL_SHEET_READ_UNVERIFIED"
  | "PAYROLL_SHEET_READ_DEFERRED"
  | "PAYROLL_SHEET_LEASE_LOST";

export class PayrollSheetWriteBlocked extends Error {
  constructor(readonly reason: PayrollBlockReason, cause?: unknown) {
    super(reason, { cause });
    this.name = "PayrollSheetWriteBlocked";
  }
}

const isBlank = (cell: unknown) => cell === null || cell === undefined || cell === "";
const isFormula = (cell: unknown) => typeof cell === "string" && cell.trimStart().startsWith("=");

function payrollTargetRow(rows: unknown[][], width: number): unknown[] {
  const row = rows[0] ?? [];
  if (rows.length > 1 || row.length > width) throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_READ_UNVERIFIED");
  if (row.some(isFormula)) throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_FORMULA_CONFLICT");
  return row;
}

async function inspectPayrollRow(env: Env, sheet: string, rowNumber: number, rowRange: string, values: unknown[], weekly: boolean) {
  const [rows] = await readVerifiedSheetFormulaRanges(env, sheet, [rowRange]);
  const row = payrollTargetRow(rows!, values.length);

  const dateColumn = weekly ? 1 : 0;
  const date = values[dateColumn];
  const employee = values[dateColumn + 1];
  if (row[dateColumn] === date && row[dateColumn + 1] === employee) return;
  if (!row.every(isBlank)) throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_ROW_CONFLICT");

  // Read the target and key columns together so a filled target during the scan cannot be missed.
  const [target, keys] = await readVerifiedSheetFormulaRanges(env, sheet, [rowRange, weekly ? "B2:C" : "A2:B"]);
  if (!target || !keys || keys.some(key => key.length > 2)) {
    throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_READ_UNVERIFIED");
  }
  if (!payrollTargetRow(target, values.length).every(isBlank) || !(keys[rowNumber - 2] ?? []).every(isBlank) ||
    keys.some(([otherDate, otherEmployee]) => otherDate === date && otherEmployee === employee)) {
    throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_ROW_CONFLICT");
  }
  // A formula or localized date matters only when the compound key could match.
  if (keys.some(([otherDate, otherEmployee]) => (otherEmployee === employee || isFormula(otherEmployee)) &&
    (otherDate === date || typeof otherDate !== "string" || !isIsoDate(otherDate)))) {
    throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_READ_UNVERIFIED");
  }
}

export async function authorizePayrollSheetWrite(
  env: Env, job: SheetsSyncJob, lease: string, sheet: string, row: number, rowRange: string, values: unknown[]
): Promise<void> {
  const db = env.DB;
  const book = env.GOOGLE_SPREADSHEET_ID;
  if (!Number.isSafeInteger(row) || row < 2 || !sheet || !book) {
    throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_READ_UNVERIFIED");
  }
  try {
    await inspectPayrollRow(env, sheet, row, rowRange, values, job.entityType === "WEEKLY_PAYROLL");
  } catch (error) {
    if (error instanceof PayrollSheetWriteBlocked) throw error;
    if (queueRetryDelaySeconds(error, 1, () => 0) !== undefined || error instanceof SheetsReadNetworkError ||
      error instanceof SheetsHttpError && error.status === 408) {
      throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_READ_DEFERRED", error);
    }
    throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_READ_UNVERIFIED");
  }

  let current: { row_number: number | null } | null;
  try {
    current = await db.prepare(
      "SELECT i.row_number FROM sync_jobs j LEFT JOIN sheet_row_index i ON i.sheet_name=? AND i.entity_key=j.entity_key " +
      "WHERE j.entity_type=? AND j.entity_key=? AND j.entity_version=? AND j.status='PROCESSING' AND j.lease_token=? AND j.lease_until>?"
    ).bind(sheet, job.entityType, job.entityKey, job.entityVersion, lease, new Date().toISOString()).first<{ row_number: number | null }>();
  } catch (error) {
    throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_READ_DEFERRED", error);
  }
  if (!current) throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_LEASE_LOST");
  if (env.DB !== db || env.GOOGLE_SPREADSHEET_ID !== book || current.row_number !== row) {
    throw new PayrollSheetWriteBlocked("PAYROLL_SHEET_ROW_CONFLICT");
  }
}
