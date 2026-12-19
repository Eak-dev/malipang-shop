import type { Env } from '../types';
import { sha256Hex } from '../shared/ids';
import { withProviderReadAuthority } from '../sheets/approved-sheet-read';
import { getSpreadsheetSheetProperties } from '../sheets/client';
import { createGoogleOAuthLease } from '../sheets/google-auth';
import type { ParkedPilotEnv } from '../sheets/parked-notice-adoption';
import { captureReleaseBOperatorProfile } from '../sheets/release-b-adoption';
import { releaseBWriterDigest, releaseMonthlyWriterIdle } from '../sheets/release-b-queue';
import { ReviewRequestBudget } from '../sheets/review-request-budget';
import { stableNoticeStyleFingerprint } from '../sheets/stable-edit-notice';
import { releaseBProviderProofDigest, retainedWriterGrant } from './serial-round-b-reservation';
import { isPilotJobId, pilotUuid } from './serial-pilot-identity';

type ParkSelection = {
  roundId: string;
  fingerprint: string;
  bJobId: string;
  cJobId: string;
  grantDigest: string;
  proofDigest: string;
  externalFenceDigest: string;
  pauseStyleDigest: string;
};
type ParkEnv = ParkedPilotEnv & {ISSUE348_ROUND_C_FROM_PARK_ENABLED?:string};
type ParkPreview = Pick<ParkSelection,'roundId'|'fingerprint'|'bJobId'|'cJobId'|'externalFenceDigest'> & {bProofDigest:string};
type Witness = {
  round_id:string;spreadsheet_id:string;incident_fingerprint:string;job_id:string;c_job_id:string;c_expense_id:string;c_trace_id:string;
  claim_token:string;epoch_id:string;owner_grant_digest:string;provider_proof_digest:string;source_revision:number;posting_month:string;
  origin_claim_token:string;preimage_digest:string;expense_id:string;source_version:number;trace_id:string;
  worker_version:string;writer_digest:string;b_fence:string;origin_notice_identity:string;origin_notice_stamp:string;notice_style_digest:string;
  notice_sheet_id:number;notice_sheet_name:string;daily_sheet_id:number;daily_sheet_name:string;
  raw_sheet_id:number;raw_sheet_name:string;detail_sheet_id:number;detail_sheet_name:string;
};
type Receipt = {
  roundId: string;
  predecessorJobId: string;
  successorJobId: string;
  reservedByVersion: string;
  reservedAt: string;
};

const reconcile = { outcome: 'RECONCILE' } as const;
const sha256 = /^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const production=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
const hash=(parts:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(parts)).buffer);

const noDaily=(round:string)=>`NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations WHERE round_id=${round})
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches WHERE round_id=${round})
  AND NOT EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_uses WHERE round_id=${round})
  AND EXISTS(SELECT 1 FROM issue348_b_daily_dispatch_approval_integrity)`;

// This history is independent of a current C lease and retains the original B grant.
export const cParkWitnessSql=`SELECT b.*,g.external_fence_digest AS b_fence,g.notice_sheet_name,g.daily_sheet_name,g.raw_sheet_name,
    g.detail_sheet_name,j.job_id AS c_job_id,j.entity_key AS c_expense_id,j.trace_id AS c_trace_id
  FROM serial_pilot_release_b_reservations b
  JOIN serial_pilot_release_b_writer_grants g ON ${retainedWriterGrant}
    AND g.approved_at<=b.reserved_at AND b.reserved_at<g.expires_at AND (g.revoked_at IS NULL OR b.reserved_at<=g.revoked_at)
  JOIN serial_pilot_round_items b_item ON b_item.round_id=b.round_id AND b_item.ordinal=0 AND b_item.job_id=b.job_id
  JOIN serial_pilot_round_items c_item ON c_item.round_id=b.round_id AND c_item.ordinal=1 AND c_item.job_id<>b.job_id
  JOIN sync_jobs j ON j.job_id=c_item.job_id AND j.entity_type='EXPENSE' AND j.entity_version=1 AND j.entity_key<>b.expense_id
  JOIN serial_pilot_release_b_unadopted u ON u.round_id=b.round_id
  WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=?
    AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_integrity)
    AND EXISTS(SELECT 1 FROM serial_pilot_release_b_grant_integrity) AND ${noDaily('b.round_id')}`;

// 0078 additionally guards every projection and provider journal inside the park transaction.
export const cParkCandidateSql=`${cParkWitnessSql} AND b.job_id=? AND j.job_id=?
  AND b.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s USING(round_id)
    JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=s.source_revision
    WHERE r.round_id=b.round_id AND r.state='OPEN' AND s.spreadsheet_id=b.spreadsheet_id
      AND s.fingerprint=b.incident_fingerprint AND s.source_revision=b.source_revision)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=b.epoch_id AND e.spreadsheet_id=b.spreadsheet_id
    AND e.target_type='EXPENSE' AND e.target_key=b.expense_id AND e.target_version=1 AND e.state='ARMED')
  AND EXISTS(SELECT 1 FROM sync_jobs prior WHERE prior.job_id=b.job_id AND prior.entity_type='EXPENSE' AND prior.entity_key=b.expense_id
    AND prior.entity_version=1 AND prior.trace_id=b.trace_id AND prior.status='PENDING' AND prior.attempt_count=0
    AND prior.lease_token IS NULL AND prior.lease_until IS NULL AND prior.last_error IS NULL)
  AND j.status='PENDING' AND j.attempt_count=0 AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM issue348_b_adoption_approvals a WHERE a.round_id=b.round_id AND a.expires_at>${now})
  AND ${releaseMonthlyWriterIdle('b.spreadsheet_id')}`;

const tabs=(w:Witness)=>[[w.notice_sheet_id,w.notice_sheet_name],[w.daily_sheet_id,w.daily_sheet_name],
  [w.raw_sheet_id,w.raw_sheet_name],[w.detail_sheet_id,w.detail_sheet_name]] as const;

export function hasOriginalBParkProof(w:Witness) {
  return releaseBProviderProofDigest({roundId:w.round_id,book:w.spreadsheet_id,fingerprint:w.incident_fingerprint,
    originClaim:w.origin_claim_token,preimage:w.preimage_digest,revision:w.source_revision,jobId:w.job_id,expenseId:w.expense_id,
    sourceVersion:w.source_version,traceId:w.trace_id,postingMonth:w.posting_month,worker:w.worker_version,writer:w.writer_digest,
    fenceDigest:w.b_fence,tabs:tabs(w),style:w.notice_style_digest}).then(proof=>proof===w.provider_proof_digest);
}

export function releaseCParkProofDigest(w:Witness,fence:string) {
  return hash(['MP348_RELEASE_C_FROM_PARK_V1',w.round_id,w.spreadsheet_id,w.incident_fingerprint,w.owner_grant_digest,
    w.provider_proof_digest,w.job_id,w.claim_token,w.epoch_id,w.source_revision,w.posting_month,w.c_job_id,w.c_expense_id,w.c_trace_id,
    w.origin_notice_identity,w.origin_notice_stamp,w.notice_style_digest,tabs(w),w.worker_version,w.writer_digest,fence]);
}

const selectionScope=(book:string,selection:ParkPreview)=>
  [selection.roundId,book,selection.fingerprint,selection.bJobId,selection.cJobId];

async function proveNotice(env:ParkEnv,selection:ParkPreview,authorizeExtra=async()=>true) {
  const {DB:db,GOOGLE_SPREADSHEET_ID:book,GOOGLE_SERVICE_ACCOUNT_EMAIL:email}=env;
  const version=env.CF_VERSION_METADATA?.id,profile=captureReleaseBOperatorProfile(env);
  const {roundId,fingerprint,bJobId,cJobId,bProofDigest,externalFenceDigest}=selection;
  if(!profile||env.ISSUE348_ROUND_C_FROM_PARK_ENABLED!=='true'||!book||!version||!pilotUuid.test(version)||!email||
    !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||!env.GOOGLE_PRIVATE_KEY_BASE64||!pilotUuid.test(roundId)||
    !isPilotJobId(bJobId,false)||!isPilotJobId(cJobId,false)||bJobId===cJobId||
    ![fingerprint,bProofDigest,externalFenceDigest].every(digest=>sha256.test(digest)))return null;
  const binding=()=>JSON.stringify([env.SHEET_EXPENSE_DAILY,env.CONTINUOUS_DAILY_ENABLED,env.CONTINUOUS_DAILY_SHEET_ID,
    env.CONTINUOUS_DAILY_SHEET,env.CONTINUOUS_RAW_SHEET_ID,env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_DETAIL_SHEET_ID,env.CONTINUOUS_DETAIL_SHEET]);
  const pinned=binding(),stable=()=>profile()&&env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===version&&
    env.ISSUE348_ROUND_C_FROM_PARK_ENABLED==='true'&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&binding()===pinned;
  const candidate=db.prepare(`${cParkCandidateSql} AND b.worker_version=? AND b.writer_digest=? AND b.provider_proof_digest=?`)
    .bind(...selectionScope(book,selection),version,await releaseBWriterDigest(email),bProofDigest);
  const w=await candidate.first<Witness>();
  if(!w||!stable()||env.CONTINUOUS_DAILY_ENABLED!=='true'||!await hasOriginalBParkProof(w)||
    JSON.stringify(tabs(w))!==JSON.stringify([[w.notice_sheet_id,env.SHEET_EXPENSE_DAILY],
      [Number(env.CONTINUOUS_DAILY_SHEET_ID),env.CONTINUOUS_DAILY_SHEET],[Number(env.CONTINUOUS_RAW_SHEET_ID),env.CONTINUOUS_RAW_SHEET],
      [Number(env.CONTINUOUS_DETAIL_SHEET_ID),env.CONTINUOUS_DETAIL_SHEET]]))return null;
  const snapshot=JSON.stringify(w);
  const authorize=async()=>stable()&&await authorizeExtra()&&JSON.stringify(await candidate.first<Witness>())===snapshot&&stable();
  if(!await authorize())return null;
  const budget=new ReviewRequestBudget(12,'invocation'),oauth=await createGoogleOAuthLease(env,budget,60_000);
  const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:authorize,authorizeOnceWithOAuthLease:true} as const;
  const properties=await withProviderReadAuthority(env,policy,checked=>getSpreadsheetSheetProperties(env,checked));
  if(!tabs(w).every(([id,name])=>properties.some(sheet=>sheet.title===name&&sheet.sheetId===id)))return null;
  const style=await stableNoticeStyleFingerprint(env,w.origin_notice_identity,'พักแก้ไฟล์',w.origin_notice_stamp,
    budget,true,w.notice_sheet_id,authorize,oauth);
  if(style!==w.notice_style_digest||!await authorize())return null;
  const proofDigest=await releaseCParkProofDigest(w,externalFenceDigest);
  return stable()?{proofDigest,pauseStyleDigest:style,writerDigest:w.writer_digest}:null;
}

export async function prepareReleaseCPark(env:ParkEnv,selection:ParkPreview) {
  try {
    const proof=await proveNotice(env,{...selection});
    return proof?{outcome:'PREPARED',...proof} as const:reconcile;
  }catch{
    return reconcile;
  }
}

function selectionKey(book: string, selection: ParkSelection) {
  const { roundId, fingerprint, bJobId, cJobId, grantDigest, proofDigest, externalFenceDigest, pauseStyleDigest } = selection;
  if (!pilotUuid.test(roundId) || !isPilotJobId(bJobId, false) || !isPilotJobId(cJobId, false) || bJobId === cJobId ||
    ![fingerprint, grantDigest, proofDigest, externalFenceDigest, pauseStyleDigest].every(value => sha256.test(value))) return null;
  return [roundId, book, fingerprint, bJobId, cJobId, grantDigest, proofDigest, externalFenceDigest, pauseStyleDigest];
}

export const cParkReceiptSql=(current:boolean)=>`SELECT p.round_id AS roundId,b.job_id AS predecessorJobId,p.c_job_id AS successorJobId,
    g.worker_version AS reservedByVersion,p.parked_at AS reservedAt,p.c_claim_token,p.c_epoch_id
    FROM serial_pilot_release_c_park_reservations p
    JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.claim_token=p.b_claim_token
    JOIN serial_pilot_release_c_park_grants g ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id
      AND g.c_job_id=p.c_job_id AND g.c_expense_id=p.c_expense_id AND g.worker_version=b.worker_version
      AND g.writer_digest=b.writer_digest AND g.approved_at<=p.parked_at AND p.parked_at<g.expires_at
      AND (g.revoked_at IS NULL OR p.parked_at<=g.revoked_at)
    JOIN serial_pilot_release_b_unadopted u ON u.round_id=b.round_id
    JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id
      AND j.entity_version=b.source_version AND j.trace_id=b.trace_id AND j.status='REVIEW'
      AND j.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED' AND j.updated_at=p.parked_at
    JOIN stable_recovery_epochs previous ON previous.epoch_id=b.epoch_id AND previous.spreadsheet_id=b.spreadsheet_id
      AND previous.state='CLOSED' AND previous.target_type='EXPENSE' AND previous.target_key=b.expense_id
      AND previous.target_version=b.source_version AND previous.updated_at=p.parked_at
    JOIN stable_recovery_epochs next ON next.epoch_id=p.c_epoch_id AND next.spreadsheet_id=b.spreadsheet_id
      AND next.target_type='EXPENSE' AND next.target_key=p.c_expense_id AND next.target_version=1 AND next.created_at=p.parked_at
    JOIN continuous_normal_recovery_admissions a ON a.epoch_id=next.epoch_id AND a.spreadsheet_id=next.spreadsheet_id
      AND a.expense_id=next.target_key AND a.source_version=next.target_version AND a.created_at=p.parked_at
    JOIN serial_pilot_round_items member ON member.round_id=p.round_id AND member.ordinal=1 AND member.job_id=p.c_job_id
    WHERE p.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND b.job_id=? AND p.c_job_id=?
      AND p.grant_digest=? AND g.proof_digest=? AND g.external_fence_digest=? AND p.pause_style_digest=?
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations WHERE round_id=b.round_id)
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches WHERE round_id=b.round_id)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_integrity)
      ${current ? `AND next.state='ARMED'
        AND EXISTS(SELECT 1 FROM sync_jobs successor WHERE successor.job_id=p.c_job_id AND successor.entity_type='EXPENSE'
          AND successor.entity_key=p.c_expense_id AND successor.entity_version=1 AND successor.trace_id=g.c_trace_id
          AND successor.status='PENDING' AND successor.attempt_count=0 AND successor.lease_token IS NULL
          AND successor.lease_until IS NULL AND successor.last_error IS NULL)
        AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=next.spreadsheet_id AND c.operation_token=p.c_claim_token
          AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_identity IS NULL AND c.notice_stamp IS NULL
          AND c.review_reason IS NULL)` : ''}`;

async function readReceipt(db: D1Database, key: string[], current = true) {
  const result=await db.prepare(cParkReceiptSql(current)).bind(...key).first<Receipt>();
  if(!result)return reconcile;
  const {roundId,predecessorJobId,successorJobId,reservedByVersion,reservedAt}=result;
  return {outcome:'PARKED_UNADOPTED',roundId,predecessorJobId,successorJobId,reservedByVersion,reservedAt} as const;
}

async function observeReceipt(env: Env, db: D1Database, book: string, key: string[], current = true) {
  if (env.DB !== db || env.GOOGLE_SPREADSHEET_ID !== book) return reconcile;
  try {
    if(production(env)){
      const w=await db.prepare(`${cParkWitnessSql} AND b.job_id=? AND j.job_id=?`).bind(...key.slice(0,5)).first<Witness>();
      if(!w||w.notice_style_digest!==key[8]||!await hasOriginalBParkProof(w)||await releaseCParkProofDigest(w,key[7]!)!==key[6])return reconcile;
    }
    const receipt = await readReceipt(db, key, current);
    return env.DB === db && env.GOOGLE_SPREADSHEET_ID === book ? receipt : reconcile;
  } catch {
    return reconcile;
  }
}

export async function readReleaseCPark(env: Env, selection: ParkSelection) {
  const { DB: db, GOOGLE_SPREADSHEET_ID: book } = env;
  const key = book && selectionKey(book, selection);
  return book && key ? observeReceipt(env, db, book, key) : reconcile;
}

/** Historical B park and its original ordinal-one edge. Carries no current C authority. */
export async function readOriginalReleaseCPark(env: Env, selection: ParkSelection) {
  const { DB: db, GOOGLE_SPREADSHEET_ID: book } = env;
  const key = book && selectionKey(book, selection);
  return book && key ? observeReceipt(env, db, book, key, false) : reconcile;
}

/** Internal, unconnected D1 stage. The caller must have positively observed the exact
 * unchanged pause and fenced external writers. The digests must match the owner's grant.
 */
export async function recordReleaseCPark(env: ParkEnv, selection: ParkSelection) {
  const request={...selection};
  const { DB: db, GOOGLE_SPREADSHEET_ID: book, GOOGLE_SERVICE_ACCOUNT_EMAIL: email } = env;
  const version = env.CF_VERSION_METADATA?.id;
  const sheets = () => [env.SHEET_EXPENSE_DAILY, env.CONTINUOUS_DAILY_SHEET_ID, env.CONTINUOUS_DAILY_SHEET,
    env.CONTINUOUS_RAW_SHEET_ID, env.CONTINUOUS_RAW_SHEET, env.CONTINUOUS_DETAIL_SHEET_ID, env.CONTINUOUS_DETAIL_SHEET] as const;
  const sheetBinding = sheets();
  const [notice, dailyId, daily, rawId, raw, detailId, detail] = sheetBinding;
  const key = book && selectionKey(book, request);
  if (!book || !key) return reconcile;
  const protectedPark=production(env);
  const profile = captureReleaseBOperatorProfile(env);
  const stable = () => env.DB === db && env.GOOGLE_SPREADSHEET_ID === book && env.CF_VERSION_METADATA?.id === version &&
    env.GOOGLE_SERVICE_ACCOUNT_EMAIL === email && sheets().every((value, index) => value === sheetBinding[index]) &&
    !!profile?.()&&production(env)===protectedPark&&(!protectedPark||env.ISSUE348_ROUND_C_FROM_PARK_ENABLED==='true');

  try {
    const prior = await observeReceipt(env,db,book,key);
    if (prior.outcome === 'PARKED_UNADOPTED') {
      return env.DB === db && env.GOOGLE_SPREADSHEET_ID === book ? prior : reconcile;
    }
    // The exact edge remains reserved even after its untouched-C observation ends.
    if ((await readReceipt(db, key, false)).outcome === 'PARKED_UNADOPTED') return reconcile;
    if (!version || !pilotUuid.test(version) || !email || !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email) ||
      !notice || !daily || !raw || !detail || ![dailyId, rawId, detailId].every(
        id => id && /^(0|[1-9]\d*)$/.test(id) && Number(id) <= 2147483647) ||
      !stable()) return reconcile;
    const writer = await releaseBWriterDigest(email);
    if (!stable()) return reconcile;
    if(protectedPark){
      const eligible=db.prepare(`SELECT b.provider_proof_digest FROM serial_pilot_release_c_park_eligible b
        WHERE b.round_id=? AND b.spreadsheet_id=? AND b.incident_fingerprint=? AND b.b_job_id=? AND b.c_job_id=? AND b.grant_digest=?
          AND b.proof_digest=? AND b.external_fence_digest=? AND b.notice_style_digest=? AND b.worker_version=? AND b.writer_digest=?
          AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_grants other WHERE other.round_id=b.round_id
            AND other.grant_digest<>b.grant_digest AND other.revoked_at IS NULL AND other.expires_at>${now})`)
        .bind(...key,version,writer);
      const target=await eligible.first<{provider_proof_digest:string}>();
      if(!target||!stable())return reconcile;
      const proof=await proveNotice(env,{...request,bProofDigest:target.provider_proof_digest},async()=>
        stable()&&(await eligible.first<{provider_proof_digest:string}>())?.provider_proof_digest===target.provider_proof_digest);
      if(!proof||proof.proofDigest!==request.proofDigest||proof.pauseStyleDigest!==request.pauseStyleDigest||!stable())return reconcile;
    }
    await db.prepare(`INSERT INTO serial_pilot_release_c_park_reservations
      (round_id,grant_digest,b_claim_token,c_job_id,c_expense_id,c_claim_token,c_epoch_id,pause_style_digest,parked_at)
      SELECT round_id,grant_digest,b_claim_token,c_job_id,c_expense_id,?,'normal_scoped348_c_'||round_id,
        notice_style_digest,strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM serial_pilot_release_c_park_eligible
      WHERE round_id=? AND spreadsheet_id=? AND incident_fingerprint=? AND b_job_id=? AND c_job_id=? AND grant_digest=?
        AND proof_digest=? AND external_fence_digest=? AND notice_style_digest=? AND worker_version=? AND writer_digest=?
        AND notice_sheet_name=? AND daily_sheet_id=? AND daily_sheet_name=? AND raw_sheet_id=? AND raw_sheet_name=?
        AND detail_sheet_id=? AND detail_sheet_name=?
        ${protectedPark?`AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_grants other
          WHERE other.round_id=serial_pilot_release_c_park_eligible.round_id AND other.grant_digest<>serial_pilot_release_c_park_eligible.grant_digest
            AND other.revoked_at IS NULL AND other.expires_at>${now})
          AND NOT EXISTS(SELECT 1 FROM issue348_b_adoption_approvals a
            WHERE a.round_id=serial_pilot_release_c_park_eligible.round_id AND a.expires_at>${now})`:''}
        AND ${releaseMonthlyWriterIdle('serial_pilot_release_c_park_eligible.spreadsheet_id')}`)
      .bind(crypto.randomUUID(), ...key, version, writer, notice, Number(dailyId), daily, Number(rawId), raw,
        Number(detailId), detail).run();
  } catch {
    // A concurrent commit or a lost response can be resolved only by the original receipt.
  }
  return observeReceipt(env, db, book, key);
}
