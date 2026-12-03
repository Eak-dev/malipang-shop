import { paymentOptionForPair } from '../expense/document';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { insertContinuousDailyRowRequests } from './append-daily-template';
import { encodeAtomicDailyPayload } from './atomic-daily-template';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { dailyPayloadDigest, dailySnapshotDigest, type DailyWriteSnapshot } from './continuous-daily-write-evidence';
import { legacySourceWallet } from './daily-expense';
import { planDailyInsertPlacement, verifiedInsertDailyPayment } from './insert-daily-writer';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readStableExpenseSource } from './stable-expense-source';

export type ReleaseBDailyAdoption = { outcome:'ADOPTED'; roundId:string; leaseToken:string };
export type ReleaseBDailyGrid = { sheetId:number; sheetName:string; rowCount:number; columnCount:number; before:DailyWriteSnapshot };
type DailyScope = { claim_token:string; source_revision:number; posting_month:string };

export const releaseBAdoptedDailyScope = `FROM serial_pilot_release_b_adopted_daily_scope b
  WHERE b.spreadsheet_id=? AND b.worker_version=? AND b.writer_digest=? AND b.expense_id=? AND b.trace_id=?
    AND b.notice_sheet_name=? AND b.daily_sheet_id=? AND b.daily_sheet_name=?
    AND b.raw_sheet_id=? AND b.raw_sheet_name=? AND b.detail_sheet_id=? AND b.detail_sheet_name=?
    AND b.round_id=? AND b.lease_token=?`;
export const releaseBDailyIntegrity = 'EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_integrity)';
const lockTime = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** Persistence only. A future adapter must use the canonical writer's provider
 * rereads and its final authenticated dispatch hook. No Sheets client is used here. */
export async function prepareReleaseBDailyIntent(env: Env, job: SheetsSyncJob, adopted: ReleaseBDailyAdoption, input: ReleaseBDailyGrid) {
  const unverified = {outcome:'UNVERIFIED'} as const;
  try {
    const profileUnchanged = captureReleaseBAdoptionProfile(env);
    if (!profileUnchanged || adopted.outcome!=='ADOPTED') return unverified;
    const {roundId,leaseToken} = adopted;
    const {sheetId,sheetName,rowCount,columnCount} = input;
    const before = structuredClone(input.before);
    const bound = await bindReleaseBLeaseScope(env,job);
    if (!bound) return unverified;
    const {db,args} = bound;
    const stable = () => bound.stable() && profileUnchanged();
    if (!stable()) return unverified;
    const target = await assertContinuousDailyActivated(env);
    if (!stable() || target?.sheetId!==sheetId || target.sheet!==sheetName) return unverified;
    const pins = [...args,roundId,leaseToken];
    const scope = await db.prepare(`SELECT b.claim_token,b.source_revision,b.posting_month ${releaseBAdoptedDailyScope} AND ${releaseBDailyIntegrity}
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations d WHERE d.round_id=b.round_id)`)
      .bind(...pins).first<DailyScope>();
    if (!scope || !stable()) return unverified;
    const source = await readStableExpenseSource(env,job,leaseToken,scope.claim_token);
    if (!source || source.revision!==scope.source_revision || !stable()) return unverified;

    const {record} = planStableExpenseProjections(source);
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(record.transactionDate);
    if (!date || !paymentOptionForPair(record.paymentKey,record.sourceWallet)) return unverified;
    const payment = verifiedInsertDailyPayment(before.formula,record.paymentKey,Number(date[1]),Number(date[2]),Number(date[3]));
    if (String(payment.postingYear)+'-'+String(payment.postingMonth).padStart(2,'0')!==scope.posting_month) return unverified;
    const {row,blankTail} = planDailyInsertPlacement(before,{sheetId,rowCount,columnCount},job.entityKey);
    const marker = 'INSERT_'+crypto.randomUUID().replaceAll('-','');
    const payload = encodeAtomicDailyPayload({
      expenseId:job.entityKey,postingYear:payment.postingYear,postingMonth:payment.postingMonth,postingDay:payment.postingDay,
      description:record.description.trim(),amountColumn:payment.amountColumn,amountSatang:Number(source.expense.amount_satang),
      category:record.category.trim(),wallet:legacySourceWallet(record.paymentKey,record.sourceWallet),operationMarker:marker,
    });
    const coordinates = {sheetId,row,rowCount,columnCount};
    const requestBody = JSON.stringify({requests:insertContinuousDailyRowRequests(sheetId,row,rowCount,payload,undefined,blankTail)});
    const [book] = args;
    const [beforeDigest,payloadDigest,requestDigest] = await Promise.all([
      dailySnapshotDigest(before,coordinates),dailyPayloadDigest(payload),
      sha256Hex(new TextEncoder().encode(JSON.stringify(['MP348_B_DAILY_POST_V1',book,':batchUpdate',requestBody])).buffer),
    ]);
    const prepareToken = crypto.randomUUID();
    if (!stable()) return unverified;
    const prepare = db.prepare(`INSERT INTO serial_pilot_release_b_daily_preparations
      (round_id,prepare_token,lease_token,source_revision,source_digest,marker,target_row,before_rows,before_columns,
       before_digest,payload_digest,request_digest,prepared_at)
      SELECT b.round_id,?,b.lease_token,b.source_revision,?,?,?,?,?,?,?,?,${lockTime}
      ${releaseBAdoptedDailyScope} AND b.claim_token=? AND b.source_revision=? AND ${releaseBDailyIntegrity}
      RETURNING prepare_token`)
      .bind(prepareToken,source.digest,marker,row,rowCount,columnCount,beforeDigest,payloadDigest,requestDigest,
        ...pins,scope.claim_token,source.revision);
    if (!stable()) return unverified;
    const saved = await prepare.first<{prepare_token:string}>();
    if (saved?.prepare_token!==prepareToken || !stable()) return unverified;

    let attempted = false;
    const authorizeDispatch = async (body: string, current: ReleaseBDailyGrid): Promise<boolean> => {
      if (attempted) return false;
      attempted = true;
      try {
        if (body!==requestBody || !stable() || current.sheetId!==sheetId || current.sheetName!==sheetName ||
            current.rowCount!==rowCount || current.columnCount!==columnCount ||
            await dailySnapshotDigest(current.before,coordinates)!==beforeDigest || !stable()) return false;
        const currentSource = await readStableExpenseSource(env,job,leaseToken,scope.claim_token);
        if (!currentSource || currentSource.revision!==source.revision || currentSource.digest!==source.digest ||
            currentSource.fingerprint!==source.fingerprint || !stable()) return false;
        const dispatchToken = crypto.randomUUID();
        const spend = db.prepare(`INSERT INTO serial_pilot_release_b_daily_dispatches
          (round_id,prepare_token,dispatch_token,lease_token,request_digest,started_at)
          SELECT b.round_id,?,?,b.lease_token,?,${lockTime}
          ${releaseBAdoptedDailyScope} AND b.claim_token=? AND b.source_revision=? AND ${releaseBDailyIntegrity}
          RETURNING dispatch_token`)
          .bind(prepareToken,dispatchToken,requestDigest,...pins,scope.claim_token,source.revision);
        if (!stable()) return false;
        const acknowledged = await spend.first<{dispatch_token:string}>();
        return acknowledged?.dispatch_token===dispatchToken && stable();
      } catch {
        // A readback of the stored spend cannot restore the right to call Sheets.
        return false;
      }
    };
    return {outcome:'PREPARED',requestBody,authorizeDispatch} as const;
  } catch {
    // Do not recover a private send capability from an unacknowledged intent.
    return unverified;
  }
}
