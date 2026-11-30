import type {Env} from '../types';
import {anchorRawDigest, type HistoricalAnchor} from '../admin/historical-anchor-raw-state';
import {paymentOptionForPair} from '../expense/document';
import {decodeAtomicDailyPayload} from './atomic-daily-template';
import {decodeLedgerCarrier, type CarrierLedgerRow} from './atomic-expense-ledger-template';
import {nextCarrierLedgerRow, verifyCarrierLedgerSnapshot} from './atomic-expense-ledger-writer';
import {getSpreadsheetSheetProperties} from './client';
import {dailyPayloadDigest} from './continuous-daily-write-evidence';
import {readContinuousReportHealth, type ContinuousReportReadPolicy} from './continuous-report-health';
import {columnName, legacySourceWallet} from './daily-expense';
import {stableDailyExpenseKey} from './daily-stable-row-plan';
import {batchGetExactSheetValues} from './exact-range-read';
import {stableExpensePreimageDigest} from './stable-expense-preimage';
import {planStableExpenseProjections} from './stable-expense-projection-plan';
import {readHistoricalExpenseItemIds, type StableExpenseSource} from './stable-expense-source';

const quote = (title: string) => "'" + title.replaceAll("'", "''") + "'";
const blank = (v: unknown) => v === null || v === undefined || v === '';
const valueError = (value: unknown) => typeof value === 'string' && /^#(?:REF!|N\/A|ERROR!|DIV\/0!|VALUE!|NUM!|NAME\?|NULL!)/i.test(value);
const amountColumns = ['F','G','H','K','L','M','N','O','P','Q'];
type Snapshot = {formula: unknown[][]; effective: unknown[][]};

function within(rows: unknown[][], maxRows: number, maxCols: number): boolean {
  return rows.length <= maxRows && rows.every(row => row.length <= maxCols && row.every(v =>
    blank(v) || typeof v === 'string' || typeof v === 'number' && Number.isFinite(v) || typeof v === 'boolean'));
}

export async function proveHistoricalAnchorRaw(env: Env, anchor: HistoricalAnchor, source: StableExpenseSource,
  policy: ContinuousReportReadPolicy, marker?: string) {
  const r = anchor.row, id = r.entity_id, key = stableDailyExpenseKey(id);
  const plan = planStableExpenseProjections(source), record = plan.record;
  const itemIds = await readHistoricalExpenseItemIds(env, source);
  if (source.digest !== r.source_digest || record.expenseId !== id || plan.details.length ||
      !paymentOptionForPair(record.paymentKey, record.sourceWallet)) throw Error('ANCHOR_RAW_SOURCE');

  const readGrid = async () => {
    const all = await getSpreadsheetSheetProperties(env, policy);
    const get = (title: string) => {
      const grid = all.find(x => x.title === title);
      if (!grid || grid.rowCount < 2 || grid.rowCount > 5000 || grid.columnCount < 2 || grid.columnCount > 100) {
        throw Error('ANCHOR_RAW_GRID');
      }
      return grid;
    };
    const daily = get(r.sheet_name), legacy = get(env.SHEET_EXPENSE_DAILY);
    const raw = get(r.raw_sheet_name), rawOld = get(env.SHEET_EXPENSE_RAW);
    const detail = get(r.detail_sheet_name), detailOld = get(env.SHEET_PURCHASE_DETAILS || 'รายละเอียดการซื้อ');
    if (daily.sheetId !== r.sheet_id || daily.columnCount !== r.before_columns || legacy.sheetId !== r.legacy_sheet_id ||
        legacy.columnCount < 24 || raw.sheetId !== r.raw_sheet_id || raw.columnCount !== 26 ||
        detail.sheetId !== r.detail_sheet_id || detail.columnCount !== 26 ||
        new Set([daily,legacy,raw,rawOld,detail,detailOld].map(g => g.sheetId)).size !== 6) throw Error('ANCHOR_RAW_GRID');
    return {daily,legacy,raw,rawOld,detail,detailOld};
  };
  const grid = await readGrid();
  const ranges = [
    [grid.daily,'X','Y'], [grid.legacy,'X','X'], [grid.raw,'A','Z'],
    [grid.rawOld,'A','A'], [grid.detail,'A','B'], [grid.detail,'Z','Z'], [grid.detailOld,'A','B'],
  ] as const;
  const requests = ranges.map(([g,start,end]) => `${quote(g.title)}!${start}1:${end}${g.rowCount}`);
  const formula = await batchGetExactSheetValues(env, requests, 'FORMULA', policy);
  const effective = await batchGetExactSheetValues(env, requests, 'EFFECTIVE', policy);
  const widths = [2,1,26,1,2,1,2];
  if ([formula,effective].some(tables => tables.length !== ranges.length ||
      tables.some((table,i) => !within(table,ranges[i]![0].rowCount,widths[i]!)))) throw Error('ANCHOR_RAW_GRID');

  const identity = (v: unknown) => typeof v === 'string' && (v.trim() === id || v.trim() === key || v.trim().startsWith(id+'|'));
  const dailyMatches = (rows: unknown[][]) => rows.flatMap(([x,y],i) => {
    const p = decodeAtomicDailyPayload(y);
    return identity(x) || p?.expenseId === id || p?.operationMarker === r.marker || typeof y === 'string' && (y.includes(key) || y.includes(r.marker)) ? [i+1] : [];
  });
  const positions = dailyMatches(formula[0]!), visible = dailyMatches(effective[0]!);
  const dailyRow = positions[0];
  if (!dailyRow || dailyRow < 4 || positions.length !== 1 || visible.length !== 1 || visible[0] !== dailyRow ||
      [formula[1]!,effective[1]!].some(rows => rows.some(([v]) => identity(v) || valueError(v)))) throw Error('ANCHOR_RAW_DAILY_ID');

  const dailyRange = `${quote(grid.daily.title)}!A${dailyRow}:${columnName(r.before_columns)}${dailyRow}`;
  const [df] = await batchGetExactSheetValues(env, [dailyRange], 'FORMULA', policy);
  const [de] = await batchGetExactSheetValues(env, [dailyRange], 'EFFECTIVE', policy);
  const carrier = df?.[0]?.[24], p = decodeAtomicDailyPayload(carrier), shown = de?.[0], satang = Number(source.expense.amount_satang);
  if (!df || !de || df.length !== 1 || de.length !== 1 || !within(df,1,r.before_columns) || !within(de,1,r.before_columns) ||
      !p || !shown || typeof carrier !== 'string' || carrier !== formula[0]![dailyRow-1]?.[1] ||
      carrier !== effective[0]![dailyRow-1]?.[1] || shown[24] !== carrier || shown[23] !== key || p.expenseId !== id ||
      p.operationMarker !== r.marker || p.publicationVersion !== undefined ||
      p.amountSatang !== satang || p.description !== record.description.trim() || p.category !== record.category.trim() ||
      p.wallet !== legacySourceWallet(record.paymentKey,record.sourceWallet) ||
      shown[0] !== p.postingYear || shown[1] !== p.postingMonth || shown[2] !== p.postingDay ||
      shown[3] !== p.description || !blank(shown[4]) || shown[21] !== p.category || shown[22] !== p.wallet ||
      amountColumns.some(c => c === p.amountColumn ? shown[c.charCodeAt(0)-65] !== satang/100 : !blank(shown[c.charCodeAt(0)-65])) ||
      await dailyPayloadDigest(carrier) !== r.payload_digest ||
      await stableExpensePreimageDigest(df[0]!,r.before_columns) !== r.preimage_digest) throw Error('ANCHOR_RAW_DAILY_PREIMAGE');

  const raw: Snapshot = {formula:formula[2]!,effective:effective[2]!};
  const expected: CarrierLedgerRow = {projection:'EXPENSE_RAW',expenseId:id,itemId:'',confirmedVersion:1,status:'CONFIRMED',
    cancelVersion:null,cancelledAt:'',values:plan.raw,...marker ? {writeMarker:marker} : {}};
  const rawRow = verifyCarrierLedgerSnapshot(raw,grid.raw.rowCount,26,'EXPENSE_RAW',expected);
  if (marker ? !rawRow : !!rawRow) throw Error('ANCHOR_RAW_CARDINALITY');
  if (!marker && nextCarrierLedgerRow(raw,grid.raw.rowCount,'EXPENSE_RAW') > grid.raw.rowCount) throw Error('ANCHOR_RAW_CAPACITY');
  const items = new Set(itemIds);
  for (const sheets of [formula,effective]) {
    if (sheets[3]!.some(([v]) => identity(v) || valueError(v)) ||
        [sheets[4]!,sheets[6]!].some(rows => rows.some(([item,expense]) =>
          identity(item) || identity(expense) || (typeof item === 'string' && items.has(item.trim())) || valueError(item) || valueError(expense))) ||
        sheets[5]!.some(([v]) => {
          const detail = decodeLedgerCarrier(v);
          return detail?.expenseId === id || (detail && items.has(detail.itemId)) ||
            typeof v === 'string' && (v.includes(id) || valueError(v));
        })) throw Error('ANCHOR_RAW_OTHER_PROJECTION');
  }
  if (await readContinuousReportHealth(env, marker ? {
    expenseId:id, transactionDate:record.transactionDate, amountSatang:satang, wallet:record.sourceWallet,
    category:record.category,itemIds:[],canonicalRawDescription:record.description,
  } : {expenseId:id,absent:true,absentFromViews:true,itemIds}, undefined, policy) !== 'OK' ||
      JSON.stringify(await readGrid()) !== JSON.stringify(grid)) throw Error('ANCHOR_RAW_REPORT');

  const digest = await anchorRawDigest(['issue296-historical-anchor-raw-grid-v1',anchor.fingerprint,
    grid,dailyRow,itemIds,rawRow,raw]);
  return {digest, raw, rawRow, rawGrid:grid.raw};
}
