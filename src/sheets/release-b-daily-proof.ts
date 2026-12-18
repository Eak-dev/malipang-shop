import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { insertContinuousDailyRowRequests } from './append-daily-template';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { proveDailyProviderPostimage } from './exact-daily-provider-proof';
import { createGoogleOAuthLease } from './google-auth';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { stableExpensePreimageDigest } from './stable-expense-preimage';
import { readReleaseBDailyProofSource } from './stable-expense-source';
import { stablePacingValid } from './stable-sheet-pacing';

type Selection = { roundId:string; grantDigest:string; requestDigest:string };
type ProofReceipt = { proof_digest:string; worker_version:string };
type ProofTarget = {
  expense_id:string; trace_id:string; dispatch_token:string; source_revision:number;
  sheet_id:number; sheet_name:string; source_version:number; source_digest:string; operation_token:string;
  marker:string; target_row:number; before_rows:number; before_columns:number; before_digest:string; payload_digest:string;
  notice_sheet_id:number; notice_stamp:string; notice_identity:string; notice_style_digest:string; projection_state:string;
};
const unverified = {outcome:'UNVERIFIED'} as const;
const digest = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const readerEmail = /^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/;
const integrity = 'EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proof_integrity)';
export const protectedBDailySpendFor = (scope:'b'|'i'|'p'|'s') => `EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_uses spend
  WHERE spend.round_id=${scope}.round_id AND spend.dispatch_token=${scope}.dispatch_token
    AND spend.request_digest=${scope}.request_digest)
  AND EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_integrity)`;
export const protectedBDailySpend = protectedBDailySpendFor('b');

export async function hasProtectedBDailySpend(db:D1Database,roundId:string):Promise<boolean> {
  const row=await db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches b
    WHERE b.round_id=? AND ${protectedBDailySpend}`).bind(roundId).first<{ok:number}>();
  return row?.ok===1;
}
const live = `FROM serial_pilot_release_b_daily_proof_candidates b
  WHERE b.spreadsheet_id=? AND b.round_id=? AND b.grant_digest=? AND b.request_digest=?
    AND b.verification_worker_version=? AND b.reader_digest=? AND b.notice_sheet_name=?
    AND b.daily_sheet_id=? AND b.daily_sheet_name=? AND b.raw_sheet_id=? AND b.raw_sheet_name=?
    AND b.detail_sheet_id=? AND b.detail_sheet_name=? AND ${integrity}`;
const proofBinding = [
  'APP_ENV','RUNTIME_MODE','ISSUE348_ROUND_B_DAILY_PROOF_ENABLED','SHEETS_SYNC_ENABLED','STABLE_PHASE1_ENABLED','STABLE_CANCELLATION_PREIMAGE_ENABLED',
  'STABLE_SHEETS_PACING_ENABLED','STABLE_SHEETS_READ_BUDGET_PER_MINUTE','CONTINUOUS_DAILY_ENABLED',
  'GOOGLE_SERVICE_ACCOUNT_EMAIL','GOOGLE_PRIVATE_KEY_BASE64','EXTERNAL_API_TIMEOUT_MS',
  'SHEET_EXPENSE_DAILY','SHEET_EXPENSE_RAW','SHEET_PURCHASE_DETAILS','SHEET_PERSONAL_USE_RAW',
  'SHEET_STAFF_CONFIG','SHEET_ATTENDANCE_RAW','SHEET_DAILY_PAYROLL','SHEET_WEEKLY_PAYROLL','SHEET_WAGE_HISTORY',
  'SHEET_SHIFT_SCHEDULE','SHEET_OT_REQUESTS','SHEET_SYSTEM_LOG',
  'CONTINUOUS_DAILY_SHEET_ID','CONTINUOUS_DAILY_SHEET','CONTINUOUS_RAW_SHEET_ID','CONTINUOUS_RAW_SHEET',
  'CONTINUOUS_DETAIL_SHEET_ID','CONTINUOUS_DETAIL_SHEET',
] as const satisfies readonly (keyof Env)[];

function hash(value: readonly unknown[]): Promise<string> {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(value)).buffer);
}

export function releaseBDailyReaderDigest(email:string): Promise<string> {
  return hash(['MP348_RELEASE_B_DAILY_READER_V1',email]);
}

function bindSelection(env:Env,input:Selection,servedVersion:string) {
  const {DB:db,GOOGLE_SPREADSHEET_ID:book} = env;
  const {roundId,grantDigest,requestDigest} = input;
  const production = env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
  if (!book || !uuid.test(roundId) || !uuid.test(servedVersion) || !digest.test(grantDigest) || !digest.test(requestDigest)) return null;
  const stable = () => env.DB===db && env.GOOGLE_SPREADSHEET_ID===book && env.CF_VERSION_METADATA?.id===servedVersion &&
    input.roundId===roundId && input.grantDigest===grantDigest && input.requestDigest===requestDigest &&
    (env.APP_ENV==='production'||env.RUNTIME_MODE==='production')===production;
  return {db,book,roundId,grantDigest,requestDigest,production,stable};
}

async function readReceipt(db:D1Database,book:string,roundId:string,grantDigest:string,requestDigest:string,production:boolean) {
  const row = await db.prepare(`SELECT p.proof_digest,g.worker_version FROM serial_pilot_release_b_daily_proofs p
    JOIN serial_pilot_release_b_daily_verification_grants g ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id
      AND g.dispatch_token=p.dispatch_token
    JOIN serial_pilot_release_b_daily_proof_intents b ON b.round_id=p.round_id AND b.dispatch_token=p.dispatch_token
      AND b.request_digest=g.request_digest AND b.projection_state='VERIFIED' AND b.projection_updated_at=p.verified_at
    JOIN stable_expense_projection_preimages image ON image.spreadsheet_id=b.spreadsheet_id AND image.entity_type='EXPENSE'
      AND image.entity_id=b.expense_id AND image.projection='DAILY' AND image.sheet_id=b.daily_sheet_id
      AND image.sheet_name=b.daily_sheet_name AND image.source_version=b.source_version AND image.source_digest=b.source_digest
      AND image.preimage_width=b.before_columns AND image.preimage_digest=p.preimage_digest AND image.created_at=p.verified_at
    WHERE b.spreadsheet_id=? AND b.round_id=? AND p.grant_digest=? AND b.request_digest=? AND ${integrity}
      ${production?`AND ${protectedBDailySpend}`:''}`)
    .bind(book,roundId,grantDigest,requestDigest).first<ProofReceipt>();
  return row && uuid.test(row.worker_version) && digest.test(row.proof_digest)
    ? {outcome:'VERIFIED', proofDigest:row.proof_digest, verifiedByVersion:row.worker_version} as const : unverified;
}

/** D1 receipt only. Historical verifier, lease and grant remain evidence. */
export async function readReleaseBDailyProof(env:Env,input:Selection,servedVersion:string) {
  const scope = bindSelection(env,input,servedVersion);
  if (!scope?.stable() || env.ISSUE348_ROUND_READ_ENABLED!=='true') return unverified;
  try {
    const answer = await readReceipt(scope.db,scope.book,scope.roundId,scope.grantDigest,scope.requestDigest,scope.production);
    return scope.stable() && env.ISSUE348_ROUND_READ_ENABLED==='true' ? answer : unverified;
  } catch {
    return unverified;
  }
}

/** Positive-only provider reads and one D1 commit. No Worker entry point calls this. */
export async function verifyReleaseBDailyProof(env:Env,input:Selection,servedVersion:string) {
  const scope = bindSelection(env,input,servedVersion);
  const email = env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  if (!scope?.stable() || env.ISSUE348_ROUND_B_DAILY_PROOF_ENABLED!=='true' || env.SHEETS_SYNC_ENABLED!=='true' ||
    !stablePacingValid(env) || !email || !readerEmail.test(email) || !env.GOOGLE_PRIVATE_KEY_BASE64) return unverified;
  const {db,book,roundId,grantDigest,requestDigest,production} = scope;
  const candidate = production?`${live} AND ${protectedBDailySpend}`:live;
  const profile = proofBinding.map(key => env[key]);
  const stable = () => scope.stable() && proofBinding.every((key,index) => env[key]===profile[index]);
  const observe = async () => {
    if (!stable()) return unverified;
    try {
      const answer = await readReceipt(db,book,roundId,grantDigest,requestDigest,production);
      return stable() ? answer : unverified;
    } catch {
      return unverified;
    }
  };
  try {
    const known = await observe();
    if (known.outcome==='VERIFIED') return known;
    if (!stable()) return unverified;
    const reader = await releaseBDailyReaderDigest(email);
    const target = await assertContinuousDailyActivated(env);
    if (!target || !stable()) return unverified;
    const args = [book,roundId,grantDigest,requestDigest,servedVersion,reader,env.SHEET_EXPENSE_DAILY,
      target.sheetId,target.sheet,Number(env.CONTINUOUS_RAW_SHEET_ID),env.CONTINUOUS_RAW_SHEET,
      Number(env.CONTINUOUS_DETAIL_SHEET_ID),env.CONTINUOUS_DETAIL_SHEET];
    const row = await db.prepare(`SELECT b.expense_id,b.trace_id,b.dispatch_token,b.source_revision,b.daily_sheet_id AS sheet_id,
      b.daily_sheet_name AS sheet_name,b.source_version,b.source_digest,b.claim_token AS operation_token,b.marker,b.target_row,
      b.before_rows,b.before_columns,b.before_digest,b.payload_digest,b.notice_sheet_id,b.origin_notice_stamp AS notice_stamp,
      b.origin_notice_identity AS notice_identity,b.notice_style_digest,b.projection_state ${candidate}`).bind(...args).first<ProofTarget>();
    if (!row || !stable()) return await observe();
    const selected = `${candidate} AND b.dispatch_token=?`;
    const pins = [...args,row.dispatch_token];
    const authorize = async () => stable() &&
      (await db.prepare(`SELECT 1 AS ok ${selected}`).bind(...pins).first<{ok:number}>())?.ok===1 && stable();
    const job:SheetsSyncJob = {kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:row.expense_id,entityVersion:row.source_version,traceId:row.trace_id};
    const readSource = () => readReleaseBDailyProofSource(env,job,row.operation_token,
      {roundId,grantDigest,requestDigest,worker:servedVersion,reader});
    const source = await readSource();
    if (!source || source.revision!==row.source_revision || source.digest!==row.source_digest || !await authorize()) return await observe();
    const budget = new ReviewRequestBudget(48,'invocation');
    const oauthLease = await createGoogleOAuthLease(env,budget,60000);
    const policy = {kind:'continuous-expense',budget,oauthLease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
    const verifyNotice = async () => await stableNoticeStyleFingerprint(env,row.notice_identity,'พักแก้ไฟล์',row.notice_stamp,
      budget,true,row.notice_sheet_id,authorize,oauthLease)===row.notice_style_digest;
    const verifyRequest = async (payload:string,growth:number) => {
      for (const padding of [false,true]) {
        if (growth!==1 && !(padding && growth===2)) continue;
        const requests = insertContinuousDailyRowRequests(row.sheet_id,row.target_row,row.before_rows,payload,undefined,padding);
        if (await hash(['MP348_B_DAILY_POST_V1',book,':batchUpdate',JSON.stringify({requests})])===requestDigest) return true;
      }
      return false;
    };
    const proof = await proveDailyProviderPostimage(env,job,row.operation_token,row,source,target,policy,stable,readSource,
      verifyNotice,'either',()=>{},false,undefined,{legacySheetId:row.notice_sheet_id,verifyRequest,recheckPostimageAfterReports:true});
    const cells = proof?.snapshot.formula[row.target_row-1];
    if (!cells || !stable()) return await observe();
    const preimage = await stableExpensePreimageDigest(cells,row.before_columns);
    const proofDigest = await hash(['MP348_RELEASE_B_DAILY_PROOF_V1',book,roundId,grantDigest,row.dispatch_token,requestDigest,
      row.source_revision,row.source_digest,row.marker,row.before_digest,row.payload_digest,preimage]);
    if (!stable()) return unverified;
    try {
      await db.prepare(`INSERT INTO serial_pilot_release_b_daily_proofs
        (round_id,grant_digest,dispatch_token,preimage_digest,proof_digest,verified_at)
        SELECT b.round_id,b.grant_digest,b.dispatch_token,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${selected}
        RETURNING proof_digest`).bind(preimage,proofDigest,...pins).first();
    } catch {
      // A transport error may follow a complete transaction. Only its exact
      // receipt can establish success, and observing it conveys no authority.
    }
    return await observe();
  } catch {
    return await observe();
  }
}
