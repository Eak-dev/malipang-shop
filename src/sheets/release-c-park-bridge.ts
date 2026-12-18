import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { readStableExpenseSource } from './stable-expense-source';

type BridgeEnv=Env&{ISSUE348_ROUND_C_PARK_BRIDGE_ENABLED?:string};
export type ReleaseCParkBridgeSelection={
  roundId:string;cJobId:string;claimToken:string;leaseToken:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCParkBridgeSelection;
type Witness={
  c_epoch_id:string;c_source_revision:number;c_source_digest:string;pacing_total_admissions:number;
  parked_at:string;adopted_at:string;lease_until:string;park_grant_digest:string;park_proof_digest:string;adoption_grant_digest:string;
};
type Scope=Witness&{
  origin_notice_identity:string;origin_notice_stamp:string;pause_style_digest:string;
  notice_sheet_id:number;notice_sheet_name:string;daily_sheet_id:number;daily_sheet_name:string;
  raw_sheet_id:number;raw_sheet_name:string;detail_sheet_id:number;detail_sheet_name:string;
};
type Stored=Witness&{receipt_token:string;receipt_digest:string;worker_version:string;reader_digest:string;recorded_at:string};

const reconcile={outcome:'RECONCILE'} as const;
const sha=/^[a-f0-9]{64}$/;
const hash=(value:string)=>sha256Hex(new TextEncoder().encode(value).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integrity)';
const keySql=`p.spreadsheet_id=? AND p.round_id=? AND p.c_job_id=? AND p.c_claim_token=? AND p.lease_token=?
 AND p.grant_digest=? AND p.external_fence_digest=?`;
const authority=`FROM serial_pilot_release_c_park_bridge_authority p WHERE ${keySql}
  AND p.c_expense_id=? AND p.c_trace_id=? AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=?
  AND p.raw_sheet_id=? AND p.raw_sheet_name=? AND p.detail_sheet_id=? AND p.detail_sheet_name=?
  AND p.worker_version=? AND p.reader_digest=?`;
const witnessed=`AND p.c_epoch_id=? AND p.c_source_revision=? AND p.c_source_digest=? AND p.pacing_total_admissions=?
 AND p.parked_at=? AND p.adopted_at=? AND p.lease_until=? AND p.park_grant_digest=? AND p.park_proof_digest=? AND p.adoption_grant_digest=?`;

function selectionKey(request:Selection){
  const {roundId,cJobId,claimToken,leaseToken,grantDigest,externalFenceDigest}=request;
  if(![roundId,claimToken,leaseToken].every(id=>pilotUuid.test(id))||claimToken===leaseToken||!isPilotJobId(cJobId,false)||
    ![grantDigest,externalFenceDigest].every(value=>sha.test(value)))return null;
  return [roundId,cJobId,claimToken,leaseToken,grantDigest,externalFenceDigest] as const;
}

function witnesses(p:Witness){
  return [p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.pacing_total_admissions,p.parked_at,p.adopted_at,
    p.lease_until,p.park_grant_digest,p.park_proof_digest,p.adoption_grant_digest] as const;
}

export function releaseCParkBridgeReaderDigest(email:string){
  return hash(JSON.stringify(['MP348_RELEASE_C_PARK_BRIDGE_READER_V1',email]));
}

function receiptDigest(book:string,key:NonNullable<ReturnType<typeof selectionKey>>,record:Witness,token:string,worker:string,reader:string){
  return hash(JSON.stringify(['MP348_RELEASE_C_PARK_BRIDGE_V1',book,...key,...witnesses(record),token,worker,reader]));
}

async function loadReceipt(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>){
  const receipt=await db.prepare(`SELECT p.* FROM serial_pilot_release_c_park_bridge_receipts p WHERE ${keySql} AND ${integrity}`)
    .bind(book,...key).first<Stored>();
  return receipt&&pilotUuid.test(receipt.receipt_token)&&pilotUuid.test(receipt.worker_version)&&sha.test(receipt.reader_digest)&&
    await receiptDigest(book,key,receipt,receipt.receipt_token,receipt.worker_version,receipt.reader_digest)===receipt.receipt_digest?receipt:null;
}

function summary(receipt:Stored){
  return {outcome:'C_PARK_BRIDGE_RECORDED',receiptDigest:receipt.receipt_digest,recordedAt:receipt.recorded_at} as const;
}

export async function readReleaseCParkBridge(env:Env,selection:Selection,servedVersion:string){
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try{
    const receipt=await loadReceipt(db,book,key);
    return receipt&&stable()?summary(receipt):reconcile;
  }catch{return reconcile;}
}

/** Verify the original adopted C scope while its original PAUSE is in
 * place, and keep one receipt without acquiring another lease or claim. */
export async function bridgeReleaseCParkedAdoption(env:BridgeEnv,job:SheetsSyncJob,selection:Selection){
  try{
    const request={...selection},key=selectionKey(request),worker=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!worker||!pilotUuid.test(worker)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      job.kind!=='SHEETS_SYNC')return reconcile;
    const profile=captureReleaseBAdoptionProfile(env),bound=await bindReleaseBLeaseScope(env,job);
    if(!profile||!bound)return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===worker&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_C_PARK_BRIDGE_ENABLED==='true';
    if(!stable())return reconcile;
    const db=new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db),sheets={...env,DB:db};
    const [book,,,entity,trace,...tabs]=bound.args;
    if(typeof book!=='string')return reconcile;
    const reader=await releaseCParkBridgeReaderDigest(email);
    const args=[book,...key,entity,trace,...tabs,worker,reader];
    const record=async()=>{
      const receipt=await loadReceipt(db,book,key);
      return receipt&&receipt.worker_version===worker&&receipt.reader_digest===reader&&stable()?summary(receipt):null;
    };
    const known=await record();
    if(known)return known;
    if(!(await db.prepare(`SELECT 1 AS ok WHERE ${integrity}`).first<{ok:number}>())?.ok||!stable())return reconcile;
    const scope=await db.prepare(`SELECT p.* ${authority}`).bind(...args).first<Scope>();
    if(!scope||!stable()||!await assertContinuousDailyActivated(sheets)||!stable())return reconcile;
    const live=`${authority} ${witnessed}`,pins=[...args,...witnesses(scope)];
    const authorize=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${live}`)
      .bind(...pins).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readStableExpenseSource(sheets,job,request.leaseToken,request.claimToken);
    const source=await readSource();
    if(!source||source.revision!==scope.c_source_revision||source.digest!==scope.c_source_digest||!await authorize())return reconcile;
    const budget=new ReviewRequestBudget(20,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:authorize,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
    const properties=await withProviderReadAuthority(sheets,policy,checked=>getSpreadsheetSheetProperties(sheets,checked));
    const targets=[
      {sheetId:scope.notice_sheet_id,title:scope.notice_sheet_name},{sheetId:scope.daily_sheet_id,title:scope.daily_sheet_name},
      {sheetId:scope.raw_sheet_id,title:scope.raw_sheet_name,ledger:true},{sheetId:scope.detail_sheet_id,title:scope.detail_sheet_name,ledger:true},
    ];
    if(!targets.every(({sheetId,title})=>properties.filter(p=>p.sheetId===sheetId||p.title===title).length===1&&
      properties.some(p=>p.sheetId===sheetId&&p.title===title)))return reconcile;
    const matches=()=>stableNoticeStyleFingerprint(sheets,scope.origin_notice_identity,'พักแก้ไฟล์',
      scope.origin_notice_stamp,budget,true,scope.notice_sheet_id,authorize,oauth,targets);
    if(await matches()!==scope.pause_style_digest)return reconcile;
    const latest=await readSource();
    if(!latest||latest.revision!==source.revision||latest.digest!==source.digest||latest.fingerprint!==source.fingerprint||
      await matches()!==scope.pause_style_digest||!await authorize())return reconcile;
    oauth.tokenFor(sheets);
    if(!stable())return reconcile;
    const token=crypto.randomUUID(),digest=await receiptDigest(book,key,scope,token,worker,reader);
    if(!stable())return reconcile;
    const apply=db.prepare(`INSERT INTO serial_pilot_release_c_park_bridges
      (round_id,grant_digest,receipt_token,receipt_digest,pacing_total_admissions,recorded_at)
      SELECT p.round_id,p.grant_digest,?,?,p.pacing_total_admissions,strftime('%Y-%m-%dT%H:%M:%fZ','now') ${live}`).bind(token,digest,...pins);
    try{await apply.run();}catch{/* Recover only the original immutable receipt. */}
    return await record()??reconcile;
  }catch{return reconcile;}
}

type ParkExecutionEvidence={
  round_id:string;c_job_id:string;c_claim_token:string;c_epoch_id:string;lease_token:string;receipt_digest:string;
  adoption_digest:string;pause_digest:string;grant_digest:string;external_fence_digest:string;
  c_source_revision:number;c_source_digest:string;c_pause_stamp:string;origin_notice_identity:string;notice_style_digest:string;
  pacing_admitted_ms:number;pacing_total_admissions:number;adopted_at:string;lease_until:string;b_job_id:string;incident_fingerprint:string;
};

export async function verifyReleaseCParkedExecution(
  db:D1Database,book:string,scope:ParkExecutionEvidence,
):Promise<boolean>{
  const key=selectionKey({roundId:scope.round_id,cJobId:scope.c_job_id,claimToken:scope.c_claim_token,leaseToken:scope.lease_token,
    grantDigest:scope.grant_digest,externalFenceDigest:scope.external_fence_digest});
  if(!key||!sha.test(scope.adoption_digest))return false;
  const record=await loadReceipt(db,book,key);
  if(!record||record.receipt_digest!==scope.receipt_digest||
    record.receipt_digest!==scope.adoption_digest||record.receipt_digest!==scope.pause_digest||record.c_epoch_id!==scope.c_epoch_id||
    record.c_source_revision!==scope.c_source_revision||record.c_source_digest!==scope.c_source_digest||
    record.adopted_at!==scope.adopted_at||record.lease_until!==scope.lease_until||record.pacing_total_admissions!==scope.pacing_total_admissions)return false;
  return (await db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_c_park_bridge_receipts p
    WHERE ${keySql} AND p.receipt_digest=? AND p.pacing_admitted_ms=? AND p.origin_notice_identity=? AND p.origin_notice_stamp=?
      AND p.pause_style_digest=? AND p.incident_fingerprint=? AND p.b_job_id=?`)
    .bind(book,...key,record.receipt_digest,scope.pacing_admitted_ms,scope.origin_notice_identity,scope.c_pause_stamp,
      scope.notice_style_digest,scope.incident_fingerprint,scope.b_job_id).first<{ok:number}>())?.ok===1;
}
