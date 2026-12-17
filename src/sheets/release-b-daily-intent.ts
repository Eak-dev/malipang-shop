import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { dailyPayloadDigest, dailySnapshotDigest, type DailyWriteSnapshot } from './continuous-daily-write-evidence';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { planScopedDailyInsert } from './scoped-daily-provider';
import { readStableExpenseSource } from './stable-expense-source';

export type ReleaseBDailyAdoption = { outcome:'ADOPTED'; roundId:string; leaseToken:string };
export type ReleaseBDailyGrid = { sheetId:number; sheetName:string; rowCount:number; columnCount:number; before:DailyWriteSnapshot };
type DailyScope = { claim_token:string; source_revision:number; posting_month:string; approval_expires_at?:string };

export const releaseBAdoptedDailyOwnerScope = `FROM serial_pilot_release_b_adopted_daily_scope b
  WHERE b.spreadsheet_id=? AND b.worker_version=? AND b.writer_digest=? AND b.expense_id=? AND b.trace_id=?
    AND b.notice_sheet_name=? AND b.daily_sheet_id=? AND b.daily_sheet_name=?
    AND b.raw_sheet_id=? AND b.raw_sheet_name=? AND b.detail_sheet_id=? AND b.detail_sheet_name=?
    AND b.round_id=?`;
export const releaseBAdoptedDailyScope = `${releaseBAdoptedDailyOwnerScope} AND b.lease_token=?`;
export const releaseBDailyIntegrity = 'EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_integrity)';
export const releaseBDailyDispatchApprovalSql = `EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approvals approval
  JOIN issue348_b_adoption_approval_uses adopted ON adopted.round_id=approval.round_id
    AND adopted.lease_token=approval.lease_token AND adopted.grant_digest=approval.adoption_grant_digest
  WHERE approval.grant_digest=? AND approval.round_id=b.round_id AND approval.lease_token=b.lease_token
    AND approval.spreadsheet_id=b.spreadsheet_id AND approval.job_id=b.job_id AND approval.worker_version=b.worker_version
    AND approval.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  AND EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_integrity)`;

export function validReleaseBDailyApproval(env:Env,approvalDigest?:string){
  return approvalDigest===undefined ? env.APP_ENV!=='production'&&env.RUNTIME_MODE!=='production' : /^[a-f0-9]{64}$/.test(approvalDigest);
}
const lockTime = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** Persistence only. A future adapter must use the canonical writer's provider
 * rereads and its final authenticated dispatch hook. No Sheets client is used here. */
export async function prepareReleaseBDailyIntent(env: Env, job: SheetsSyncJob, adopted: ReleaseBDailyAdoption, input: ReleaseBDailyGrid, approvalDigest?:string) {
  const unverified = {outcome:'UNVERIFIED'} as const;
  try {
    const profileUnchanged = captureReleaseBAdoptionProfile(env);
    if (!profileUnchanged || adopted.outcome!=='ADOPTED' || !validReleaseBDailyApproval(env,approvalDigest)) return unverified;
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
    const scopeSql = approvalDigest ? `${releaseBAdoptedDailyScope} AND ${releaseBDailyDispatchApprovalSql}` : releaseBAdoptedDailyScope;
    const pins = [...args,roundId,leaseToken,...(approvalDigest?[approvalDigest]:[])];
    const expiryColumn = approvalDigest ? `,(SELECT expires_at FROM issue348_b_daily_dispatch_approvals approval
      WHERE approval.grant_digest=? AND approval.round_id=b.round_id) AS approval_expires_at` : '';
    const scope = await db.prepare(`SELECT b.claim_token,b.source_revision,b.posting_month ${expiryColumn} ${scopeSql} AND ${releaseBDailyIntegrity}
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations d WHERE d.round_id=b.round_id)`)
      .bind(...(approvalDigest?[approvalDigest]:[]),...pins).first<DailyScope>();
    if (!scope || !stable()) return unverified;
    const approvalExpiry = approvalDigest&&scope.approval_expires_at ? Date.parse(scope.approval_expires_at) : NaN;
    const dispatchWindowOpen = () => {
      if (!approvalDigest) return true;
      const at = Date.now();
      return at<approvalExpiry && new Date(at+7*60*60*1000).toISOString().slice(0,7)===scope.posting_month;
    };
    if (!dispatchWindowOpen()) return unverified;
    const source = await readStableExpenseSource(env,job,leaseToken,scope.claim_token);
    if (!source || source.revision!==scope.source_revision || !stable()) return unverified;

    const marker = 'INSERT_'+crypto.randomUUID().replaceAll('-','');
    const plan=planScopedDailyInsert(source,scope,{sheetId,sheetName,rowCount,columnCount,before},marker);
    if(!plan) return unverified;
    const {coordinates,payload,requestBody}=plan;
    const {row}=coordinates;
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
      ${scopeSql} AND b.claim_token=? AND b.source_revision=? AND ${releaseBDailyIntegrity}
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
        if (body!==requestBody || !stable() || !dispatchWindowOpen() || current.sheetId!==sheetId || current.sheetName!==sheetName ||
            current.rowCount!==rowCount || current.columnCount!==columnCount ||
            await dailySnapshotDigest(current.before,coordinates)!==beforeDigest || !stable()) return false;
        const currentSource = await readStableExpenseSource(env,job,leaseToken,scope.claim_token);
        if (!currentSource || currentSource.revision!==source.revision || currentSource.digest!==source.digest ||
            currentSource.fingerprint!==source.fingerprint || !stable()) return false;
        const dispatchToken = crypto.randomUUID();
        const spend = db.prepare(`INSERT INTO serial_pilot_release_b_daily_dispatches
          (round_id,prepare_token,dispatch_token,lease_token,request_digest,started_at)
          SELECT b.round_id,?,?,b.lease_token,?,${lockTime}
          ${scopeSql} AND b.claim_token=? AND b.source_revision=? AND ${releaseBDailyIntegrity}
          RETURNING dispatch_token`)
          .bind(prepareToken,dispatchToken,requestDigest,...pins,scope.claim_token,source.revision);
        if (!stable()) return false;
        if (!approvalDigest) {
          const acknowledged = await spend.first<{dispatch_token:string}>();
          return acknowledged?.dispatch_token===dispatchToken && stable();
        }
        const record = db.prepare(`INSERT INTO issue348_b_daily_dispatch_approval_uses
          (round_id,grant_digest,dispatch_token,request_digest) VALUES(?,?,?,?) RETURNING grant_digest`)
          .bind(roundId,approvalDigest,dispatchToken,requestDigest);
        const [sent,used] = await db.batch<{dispatch_token?:string;grant_digest?:string}>([spend,record]);
        return sent?.success===true && used?.success===true && sent.results?.[0]?.dispatch_token===dispatchToken &&
          used.results?.[0]?.grant_digest===approvalDigest && stable() && dispatchWindowOpen();
      } catch {
        // A readback of the stored spend cannot restore the right to call Sheets.
        return false;
      }
    };
    return {outcome:'PREPARED',requestBody,authorizeDispatch,dispatchWindowOpen} as const;
  } catch {
    // Do not recover a private send capability from an unacknowledged intent.
    return unverified;
  }
}
