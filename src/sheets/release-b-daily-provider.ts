import { paymentOptionForPair } from '../expense/document';
import type { Env, SheetsSyncJob } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { batchUpdateSpreadsheetWithReply, getSpreadsheetSheetProperties } from './client';
import { continuousDailyTarget } from './continuous-daily-route';
import { readContinuousReportHealth } from './continuous-report-health';
import { verifyDailyCarrierEvidence } from './daily-carrier-auth';
import { columnName } from './daily-expense';
import { batchGetExactSheetValues } from './exact-range-read';
import { createGoogleOAuthLease } from './google-auth';
import { assertDailyInsertOpening, inspectLegacyDailyIds, verifiedInsertDailyPayment } from './insert-daily-writer';
import { verifyLegacyMonthCoverage } from './legacy-month-coverage';
import { verifyMixedDailyAccounting } from './mixed-daily-accounting';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { prepareReleaseBDailyIntent, releaseBAdoptedDailyScope, releaseBDailyIntegrity, type ReleaseBDailyAdoption } from './release-b-daily-intent';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { readHistoricalExpenseItemIds, readStableExpenseSource } from './stable-expense-source';

type AdoptionScope = {
  claim_token:string; source_revision:number; posting_month:string;
  origin_notice_identity:string; origin_notice_stamp:string; notice_style_digest:string;
  notice_sheet_id:number; notice_sheet_name:string; daily_sheet_id:number; daily_sheet_name:string;
  raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string;
};

const reconcile = {outcome:'RECONCILE'} as const;
const unverified = {outcome:'UNVERIFIED'} as const;
const preparing = `EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations d WHERE d.round_id=b.round_id
  AND d.lease_token=b.lease_token AND d.source_revision=b.source_revision)`;

/** Dormant RELEASE B adapter. Its only write path consumes the original
 * invocation's private permit immediately before the canonical client sends.
 * Every prepared outcome still requires separate positive reconciliation. */
export async function dispatchReleaseBDaily(env: Env, job: SheetsSyncJob, adopted: ReleaseBDailyAdoption) {
  let preparedHere = false;
  let retained = async () => false;
  try {
    const profileUnchanged = captureReleaseBAdoptionProfile(env);
    if (!profileUnchanged || adopted.outcome!=='ADOPTED') return unverified;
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

    const pins = [...args,roundId,leaseToken];
    const currentScope = `${releaseBAdoptedDailyScope} AND ${releaseBDailyIntegrity}`;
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
    const policy = {kind:'continuous-expense',budget,oauthLease:oauth,authorizeOnceWithOAuthLease:true,
      authorizeRead,exactRanges:true} as const;
    const metadata = async () => {
      const tabs = [
        [scope.notice_sheet_id,scope.notice_sheet_name],[scope.daily_sheet_id,scope.daily_sheet_name],
        [scope.raw_sheet_id,scope.raw_sheet_name],[scope.detail_sheet_id,scope.detail_sheet_name],
      ] as const;
      const actual = await withProviderReadAuthority(env,policy,checked => getSpreadsheetSheetProperties(env,checked));
      const selected = tabs.map(([id,title]) => actual.find(tab => tab.sheetId===id && tab.title===title));
      if (selected.some(tab => !tab)) throw Error('RELEASE_B_DAILY_TAB_UNVERIFIED');
      return {tabs:selected,legacy:selected[0]!,daily:selected[1]!};
    };
    const capture = async () => {
      const {tabs,legacy,daily} = await metadata();
      const {sheetId,title:sheetName,rowCount,columnCount} = daily;
      if (rowCount<5 || rowCount>=5000 || columnCount<29 || columnCount>100 ||
          legacy.rowCount<6 || legacy.rowCount>5000 || legacy.columnCount<24 || legacy.columnCount>100) {
        throw Error('RELEASE_B_DAILY_GRID');
      }
      const ranges = [
        `'${sheetName.replaceAll("'","''")}'!A1:${columnName(columnCount)}${rowCount}`,
        `'รายวัน'!A1:X${legacy.rowCount}`,
      ];
      const [formula,legacyFormula] = await withProviderReadAuthority(env,policy,p => batchGetExactSheetValues(env,ranges,'FORMULA',p));
      const [effective,legacyEffective] = await withProviderReadAuthority(env,policy,p => batchGetExactSheetValues(env,ranges,'EFFECTIVE',p));
      if (!formula || !effective || !legacyFormula || !legacyEffective ||
          [legacyFormula,legacyEffective].some(values => values.length>legacy.rowCount || values.some(row => row.length>24))) {
        throw Error('RELEASE_B_DAILY_GRID_UNVERIFIED');
      }
      const before = {formula,effective};
      const payment = verifiedInsertDailyPayment(formula,paymentKey,Number(date[1]),Number(date[2]),Number(date[3]));
      const {postingYear:year,postingMonth:month} = payment;
      if (String(year)+'-'+String(month).padStart(2,'0')!==scope.posting_month) throw Error('RELEASE_B_DAILY_MONTH_DRIFT');
      const coverage = verifyLegacyMonthCoverage({
        formula:legacyFormula.map(row => row.slice(0,21)),effective:legacyEffective.map(row => row.slice(0,21)),
        rowCount:legacy.rowCount,columnCount:21,year,month,complete:true,
      });
      if (coverage.status!=='VERIFIED' ||
          !inspectLegacyDailyIds([legacyFormula.map(row => row.slice(23,24))],
            [legacyEffective.map(row => row.slice(23,24))],legacy.rowCount,expense)) {
        throw Error('RELEASE_B_DAILY_LEGACY_UNVERIFIED');
      }
      assertDailyInsertOpening(formula,year,month,{...coverage,year,month});
      const absent = preparedHere ? {entityId:expense,operationToken:scope.claim_token,absent:true as const} : undefined;
      if (!verifyMixedDailyAccounting(before,rowCount,columnCount,year,month,{...coverage,year,month}) ||
          !await verifyDailyCarrierEvidence(env,sheetName,sheetId,columnCount,formula,absent) ||
          await readContinuousReportHealth(env,{expenseId:expense,absent:true,absentFromViews:true,itemIds},undefined,policy)!=='OK' ||
          JSON.stringify((await metadata()).tabs)!==JSON.stringify(tabs)) {
        throw Error('RELEASE_B_DAILY_EVIDENCE_UNVERIFIED');
      }
      const freshSource = await readStableExpenseSource(env,job,leaseToken,scope.claim_token);
      if (freshSource?.digest!==source.digest || freshSource.revision!==source.revision ||
          freshSource.fingerprint!==source.fingerprint || !stable()) throw Error('RELEASE_B_DAILY_SOURCE_DRIFT');
      const style = await stableNoticeStyleFingerprint(env,scope.origin_notice_identity,'พักแก้ไฟล์',scope.origin_notice_stamp,
        budget,true,scope.notice_sheet_id,authorizeRead,oauth);
      if (style!==scope.notice_style_digest || !stable()) throw Error('RELEASE_B_DAILY_PAUSE_UNVERIFIED');
      return {grid:{sheetId,sheetName,rowCount,columnCount,before},legacy:{formula:legacyFormula,effective:legacyEffective},tabs};
    };

    const baseline = await capture();
    if (!budget.reserveMutation()) return unverified;
    try {
      const intent = await prepareReleaseBDailyIntent(env,job,{outcome:'ADOPTED',roundId,leaseToken},baseline.grid);
      if (intent.outcome!=='PREPARED') return await retained() ? reconcile : unverified;
      preparedHere = true;
      const {requestBody} = intent;
      const {requests} = JSON.parse(requestBody) as {requests?:unknown[]};
      if (!Array.isArray(requests) || JSON.stringify({requests})!==requestBody || !stable()) return reconcile;
      await batchUpdateSpreadsheetWithReply(env,requests,async () => {
        const final = await capture();
        if (JSON.stringify(final.legacy)!==JSON.stringify(baseline.legacy) ||
            JSON.stringify(final.tabs)!==JSON.stringify(baseline.tabs)) throw Error('RELEASE_B_DAILY_PROVIDER_DRIFT');
        oauth.tokenFor(env);
        if (!stable() || !await intent.authorizeDispatch(requestBody,final.grid) || !stable()) throw Error('RELEASE_B_DAILY_SEND_NOT_AUTHORIZED');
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
