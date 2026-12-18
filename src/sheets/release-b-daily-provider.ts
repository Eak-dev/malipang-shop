import { paymentOptionForPair } from '../expense/document';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { continuousDailyTarget } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { scopedDailyPreimageReader, type ScopedDailyPreimageScope } from './scoped-daily-provider';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { prepareReleaseBDailyIntent, releaseBAdoptedDailyScope, releaseBDailyDispatchApprovalSql, releaseBDailyIntegrity,
  validReleaseBDailyApproval, type ReleaseBDailyAdoption } from './release-b-daily-intent';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { readHistoricalExpenseItemIds, readStableExpenseSource } from './stable-expense-source';

type AdoptionScope = ScopedDailyPreimageScope & {source_revision:number};

const reconcile = {outcome:'RECONCILE'} as const;
const unverified = {outcome:'UNVERIFIED'} as const;
const preparing = `EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations d WHERE d.round_id=b.round_id
  AND d.lease_token=b.lease_token AND d.source_revision=b.source_revision)`;

/** Dormant RELEASE B adapter. Its only write path consumes the original
 * invocation's private permit immediately before the canonical client sends.
 * Every prepared outcome still requires separate positive reconciliation. */
export async function dispatchReleaseBDaily(env: Env, job: SheetsSyncJob, adopted: ReleaseBDailyAdoption, approvalDigest?:string) {
  let preparedHere = false;
  let retained = async () => false;
  try {
    const profileUnchanged = captureReleaseBAdoptionProfile(env);
    if (!profileUnchanged || adopted.outcome!=='ADOPTED' || !validReleaseBDailyApproval(env,approvalDigest)) return unverified;
    const {roundId,leaseToken} = adopted;
    const bound = await bindReleaseBLeaseScope(env,job);
    if (!bound) return unverified;
    const {db,args} = bound;
    const [book,worker,writer,,trace] = args;
    if (typeof book!=='string' || !/^[A-Za-z0-9_-]{1,256}$/.test(book)) return unverified;
    const expense = job.entityKey;
    const stable = () => job.kind==='SHEETS_SYNC' && bound.stable() && profileUnchanged();
    retained = async () => stable() &&
      (await db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_preparations d
        JOIN serial_pilot_release_b_reservations b ON b.round_id=d.round_id AND b.source_revision=d.source_revision
        WHERE d.round_id=? AND d.lease_token=? AND b.spreadsheet_id=? AND b.worker_version=? AND b.writer_digest=?
          AND b.expense_id=? AND b.source_version=1 AND b.trace_id=?`)
        .bind(roundId,leaseToken,book,worker,writer,expense,trace).first<{ok:number}>())?.ok===1 && stable();
    if (!stable()) return unverified;

    const pins = [...args,roundId,leaseToken,...(approvalDigest?[approvalDigest]:[])];
    const currentScope = `${releaseBAdoptedDailyScope} AND ${releaseBDailyIntegrity}
      ${approvalDigest?`AND ${releaseBDailyDispatchApprovalSql}`:''}`;
    const scope = await db.prepare(`SELECT b.claim_token,b.source_revision,b.posting_month,b.origin_notice_identity,
      b.origin_notice_stamp,b.notice_style_digest,b.notice_sheet_id,b.notice_sheet_name,b.daily_sheet_id,b.daily_sheet_name,
      b.raw_sheet_id,b.raw_sheet_name,b.detail_sheet_id,b.detail_sheet_name ${currentScope} AND NOT ${preparing}`)
      .bind(...pins).first<AdoptionScope>();
    if (!scope || !stable()) return await retained() ? reconcile : unverified;
    const target = continuousDailyTarget(env);
    if (!stable() || target?.sheetId!==scope.daily_sheet_id || target.sheet!==scope.daily_sheet_name || scope.notice_sheet_name!=='รายวัน') return unverified;
    const source = await readStableExpenseSource(env,job,leaseToken,scope.claim_token);
    if (!source || source.revision!==scope.source_revision || !stable()) return unverified;
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(source.expense.transaction_date));
    const paymentKey = String(source.expense.payment_key);
    if (!date || !paymentOptionForPair(paymentKey,String(source.expense.source_wallet))) return unverified;
    const itemIds = await readHistoricalExpenseItemIds(env,source);
    const authorizeRead = async () => {
      if (!stable()) return false;
      const expectedPreparation = preparedHere;
      const allowed = await db.prepare(`SELECT 1 AS ok ${currentScope}
        AND (${preparing})=?
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches sent WHERE sent.round_id=b.round_id)`)
        .bind(...pins,Number(expectedPreparation)).first<{ok:number}>();
      return allowed?.ok===1 && stable() && expectedPreparation===preparedHere;
    };
    if (!await authorizeRead()) return await retained() ? reconcile : unverified;

    // Adoption reserves 52 units. Its 10-unit cap plus this cap account for
    // one pinned OAuth lease, two bounded proofs and the single mutation here.
    const budget = new ReviewRequestBudget(32,'invocation');
    const oauth = await createGoogleOAuthLease(env,budget,60000);
    const capture=scopedDailyPreimageReader(env,scope,source,expense,itemIds,{
      budget,oauth,authorizeRead,stable,readSource:()=>readStableExpenseSource(env,job,leaseToken,scope.claim_token),
    });

    const baseline = await capture(preparedHere);
    if (!budget.reserveMutation()) return unverified;
    try {
      const intent = await prepareReleaseBDailyIntent(env,job,{outcome:'ADOPTED',roundId,leaseToken},baseline.grid,approvalDigest);
      if (intent.outcome!=='PREPARED') return await retained() ? reconcile : unverified;
      preparedHere = true;
      const {requestBody} = intent;
      const {requests} = JSON.parse(requestBody) as {requests?:unknown[]};
      if (!Array.isArray(requests) || JSON.stringify({requests})!==requestBody || !stable()) return reconcile;
      await batchUpdateSpreadsheetWithReply(env,requests,async () => {
        const final = await capture(preparedHere);
        if (JSON.stringify(final.legacy)!==JSON.stringify(baseline.legacy) ||
            JSON.stringify(final.tabs)!==JSON.stringify(baseline.tabs)) throw Error('RELEASE_B_DAILY_PROVIDER_DRIFT');
        oauth.tokenFor(env);
        if (!stable() || !await intent.authorizeDispatch(requestBody,final.grid) || !stable() || !intent.dispatchWindowOpen())
          throw Error('RELEASE_B_DAILY_SEND_NOT_AUTHORIZED');
      },budget,oauth);
      return reconcile;
    } finally {
      budget.releaseMutation();
    }
  } catch {
    if (preparedHere) return reconcile;
    try { return await retained() ? reconcile : unverified; } catch { return unverified; }
  }
}
