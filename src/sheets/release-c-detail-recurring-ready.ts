import { detailStageEnabled } from '../../scripts/issue348-detail-profile.cjs';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import type { PublicationBatchSnapshot } from './publication-batch-snapshot';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { releaseDetailLedgerPostimagePlan, verifyDetailLedgerPostimage } from './release-b-detail-postimage';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { loadCRecurringDetailReadyProofOrigin, verifyReleaseCRecurringDetailLedgerProof, type ReleaseCRecurringDetailLedgerProof,
  type ReleaseCRecurringDetailLedgerSelection } from './release-c-detail-recurring-ledger';
import { loadReleaseCRecurringDetailPhysical, verifyReleaseCRecurringDetailPauseEvidence } from './release-c-detail-recurring-pause';
import { proveReleaseCRawPhysical } from './release-c-raw-proof';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeStyleFingerprint, stableNoticeTimestamp } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCRecurringDetailReadySource } from './stable-expense-source';

type ReadyEnv=Env&{ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED?:string};
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseCRecurringDetailReadySelection=ReleaseCRecurringDetailLedgerSelection&{proofDigest:string};
type Selection=ReleaseCRecurringDetailReadySelection;
type Proof=ReleaseCRecurringDetailLedgerProof;
type Intent={attempt_token:string;ready_status:string;ready_stamp:string;request_body:string;request_digest:string};
type Spend=Intent&{dispatch_token:string;dispatch_grant_digest:string;dispatch_fence:string;dispatch_worker:string;dispatch_reader:string};
type Cursor={next_stage:'DETAIL'|'FINAL';next_stage_index:number|null;next_item_id:string|null};
type Live=Cursor&Pick<Proof,'c_epoch_id'|'c_source_revision'|'c_source_digest'|'detail_pause_stamp'|'detail_preimage_digest'|
  'admitted_at'|'pacing_total_admissions'|'notice_sheet_id'|'raw_proof_digest'|'ledger_request_digest'|'ledger_journal_rowid'>&{
  next_ready_status:string;observer_attempt_token:string|null;
};
type NoticePins=Pick<Proof,'spreadsheet_id'|'round_id'|'c_job_id'|'c_epoch_id'|'c_source_revision'|'c_source_digest'|'receipt_digest'|
  'plan_digest'|'continuation_digest'|'detail_pause_digest'|'detail_pause_stamp'|'detail_proof_digest'|'detail_preimage_digest'|
  'operation_token'|'lease_token'|'stage_index'|'item_id'|'admitted_at'|'pacing_total_admissions'|'notice_sheet_id'|
  'origin_notice_identity'|'notice_style_digest'|'ledger_journal_rowid'|'ledger_request_digest'>;
export type ReleaseCRecurringDetailReadyEvidence=NoticePins&Cursor&{
  detail_ready_digest:string;detail_ready_verified_at:string;detail_ready_status:string;detail_ready_stamp:string;
  detail_ready_attempt_token:string;detail_ready_dispatch_token:string;detail_ready_request_body:string;detail_ready_request_digest:string;
  detail_ready_dispatch_grant_digest:string;detail_ready_dispatch_fence:string;detail_ready_dispatch_worker:string;detail_ready_dispatch_reader:string;
  detail_ready_observer_grant_digest:string;detail_ready_observer_fence:string;detail_ready_observer_worker:string;detail_ready_observer_reader:string;
};

const prefix='serial_pilot_release_c_detail_recurring_ready_';
const reconcile={outcome:'RECONCILE'} as const;
const paused='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const productionScope=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
const month="strftime('%Y-%m','now','+7 hours')";

/** Validate the exact READY cursor and original ledger without reenabling a retired lease. */
export async function loadCRecurringDetailReadyOrigin(db:D1Database,book:string,p:ReleaseCRecurringDetailReadyEvidence,live:boolean,sealed?:Proof){
  const request={roundId:p.round_id,cJobId:p.c_job_id,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
    continuationDigest:p.continuation_digest,pauseDigest:p.detail_pause_digest,proofDigest:p.detail_proof_digest,
    operationToken:p.operation_token,leaseToken:p.lease_token,stageIndex:p.stage_index,itemId:p.item_id,
    grantDigest:p.detail_ready_observer_grant_digest,externalFenceDigest:p.detail_ready_observer_fence};
  const key=selectionKey(request);
  if(!key)return null;
  const proof=sealed??await loadLedgerProof(db,book,request,key);
  if(!proof||proof.operation_token!==p.operation_token||proof.stage_index!==p.stage_index||proof.item_id!==p.item_id||
    proof.detail_proof_fence!==p.detail_ready_dispatch_fence||proof.detail_proof_fence!==p.detail_ready_observer_fence||
    !await verifyReleaseCRecurringDetailReadyEvidence(book,request,p,proof))return null;
  const prior=await loadCRecurringDetailReadyProofOrigin(db,book,proof,live);
  if(!prior)return null;
  const pins=JSON.stringify([p.round_id,p.operation_token,p.lease_token,p.stage_index,p.item_id,p.continuation_digest,
    p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.detail_proof_digest,p.detail_ready_attempt_token,
    p.detail_ready_dispatch_token,p.detail_ready_request_digest,p.detail_ready_dispatch_grant_digest,prior.fence,
    p.detail_ready_observer_grant_digest,prior.fence,p.detail_ready_digest,p.next_stage,p.next_stage_index,p.next_item_id]);
  const sql=`WITH proved_detail AS MATERIALIZED (${prior.sql}), ready_pins AS MATERIALIZED (SELECT ? AS tuple)
    SELECT 1 AS ok FROM proved_detail CROSS JOIN ready_pins v CROSS JOIN ${prefix}results r
    JOIN ${prefix}spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
      AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
    JOIN ${prefix}grants g ON g.operation_token=s.operation_token AND g.grant_digest=r.observation_grant_digest
      AND g.mode='OBSERVE' AND g.observer_attempt_token=s.attempt_token AND g.lease_token=s.lease_token
      AND g.round_id=s.round_id AND g.receipt_digest=s.receipt_digest AND g.plan_digest=s.plan_digest
      AND g.continuation_digest=s.continuation_digest AND g.pause_digest=s.pause_digest AND g.proof_digest=s.proof_digest
      AND g.stage_index=s.stage_index AND g.item_id=s.item_id AND r.stage_index=s.stage_index
      AND s.started_at<=g.approved_at AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
      AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
    WHERE r.operation_token=json_extract(v.tuple,'$[1]') AND json_array(s.round_id,s.operation_token,s.lease_token,s.stage_index,
      s.item_id,s.continuation_digest,s.receipt_digest,s.plan_digest,s.pause_digest,s.proof_digest,r.attempt_token,r.dispatch_token,
      s.request_digest,s.dispatch_grant_digest,s.dispatch_fence,g.grant_digest,g.external_fence_digest,r.ready_digest,
      r.next_stage,r.next_stage_index,r.next_item_id)=v.tuple
      ${live?`AND NOT EXISTS(SELECT 1 FROM ${prefix}grants active WHERE active.operation_token=r.operation_token
        AND active.revoked_at IS NULL AND active.expires_at>${now})`:''}`;
  return {...prior,proof,sql,args:[...prior.args,pins]};
}

const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity=`SELECT verified FROM ${prefix}integrity`;
const keyWhere=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.continuation_digest=?
  AND a.detail_pause_digest=? AND a.detail_proof_digest=? AND a.operation_token=? AND a.lease_token=? AND a.stage_index=? AND a.item_id=?`;
const authority=`FROM ${prefix}authority a WHERE a.spreadsheet_id=? AND a.ready_worker=? AND a.ready_reader=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=?
  AND ${keyWhere} AND a.ready_grant_digest=? AND a.ready_fence=? AND a.mode=?`;
const witness=`AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.detail_pause_stamp=? AND a.detail_preimage_digest=?
  AND a.admitted_at=? AND a.pacing_total_admissions=? AND a.notice_sheet_id=? AND a.raw_proof_digest=? AND a.ledger_request_digest=?
  AND a.ledger_journal_rowid=? AND a.next_ready_status=? AND a.next_stage=? AND a.next_stage_index IS ? AND a.next_item_id IS ?`;
const fresh=`NOT EXISTS(SELECT 1 FROM ${prefix}attempts t WHERE t.operation_token=a.operation_token)`;
const original=`EXISTS(SELECT 1 FROM ${prefix}attempts t WHERE t.operation_token=a.operation_token
  AND t.grant_digest=a.ready_grant_digest AND t.ready_status=a.next_ready_status AND t.attempt_token=? AND t.request_digest=?)`;
const spent=`EXISTS(SELECT 1 FROM ${prefix}spent s WHERE s.operation_token=a.operation_token AND s.round_id=a.round_id
  AND s.continuation_digest=a.continuation_digest AND s.plan_digest=a.plan_digest AND s.proof_digest=a.detail_proof_digest
  AND s.lease_token=a.lease_token AND s.stage_index=a.stage_index AND s.item_id=a.item_id AND s.ready_status=a.next_ready_status
  AND s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,receiptDigest,planDigest,continuationDigest,pauseDigest,proofDigest,operationToken,leaseToken,
    stageIndex,itemId,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![receiptDigest,planDigest,continuationDigest,pauseDigest,proofDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))||
    !Number.isInteger(stageIndex)||stageIndex<2||stageIndex>500||!/^item_[A-Za-z0-9_-]{1,128}$/.test(itemId))return null;
  return [roundId,cJobId,receiptDigest,planDigest,continuationDigest,pauseDigest,proofDigest,operationToken,leaseToken,stageIndex,itemId,
    grantDigest,externalFenceDigest] as const;
}

export function releaseCRecurringDetailReadyReaderDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_READY_AUTHORITY_V1',mode,email]);
}

function requestsFor(p:NoticePins,status:string,stamp:string) {
  return stableNoticeCompareAndSwapRequests(p.notice_sheet_id,[paused,p.detail_pause_stamp],[status,stamp]);
}

function bodyDigest(book:string,p:NoticePins,body:string) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_READY_POST_V1',book,p.round_id,p.c_job_id,p.receipt_digest,p.plan_digest,p.continuation_digest,
    p.c_epoch_id,p.detail_proof_digest,p.detail_preimage_digest,p.ledger_request_digest,p.ledger_journal_rowid,p.operation_token,p.lease_token,
    p.stage_index,p.item_id,p.detail_pause_digest,p.detail_pause_stamp,p.c_source_revision,p.c_source_digest,p.admitted_at,
    p.pacing_total_admissions,p.origin_notice_identity,p.notice_style_digest,':batchUpdate',body]);
}

function resultDigest(book:string,request:Selection,p:NoticePins,s:Spend,cursor:Cursor,worker:string,reader:string) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_READY_RESULT_V1',book,...selectionKey(request)!,p.c_source_revision,p.c_source_digest,
    p.detail_preimage_digest,p.ledger_request_digest,p.ledger_journal_rowid,p.detail_pause_stamp,p.admitted_at,p.pacing_total_admissions,
    worker,reader,s.attempt_token,s.dispatch_token,s.dispatch_grant_digest,s.dispatch_fence,s.dispatch_worker,s.dispatch_reader,
    s.request_digest,s.ready_status,s.ready_stamp,cursor.next_stage,cursor.next_stage_index,cursor.next_item_id]);
}

async function verifyIntent(book:string,p:NoticePins,i:Intent) {
  return pilotUuid.test(i.attempt_token)&&i.ready_stamp>p.detail_pause_stamp&&
    JSON.stringify({requests:requestsFor(p,i.ready_status,i.ready_stamp)})===i.request_body&&await bodyDigest(book,p,i.request_body)===i.request_digest;
}

function matchesCursor(ordered:readonly string[],p:Cursor&{stage_index:number}) {
  const next=p.stage_index;
  return next===ordered.length?p.next_stage==='FINAL'&&p.next_stage_index===null&&p.next_item_id===null:
    next<ordered.length&&p.next_stage==='DETAIL'&&p.next_stage_index===next+1&&p.next_item_id===ordered[next];
}

export async function verifyReleaseCRecurringDetailReadyEvidence(book:string,request:Selection,p:ReleaseCRecurringDetailReadyEvidence,proof:Proof) {
  if(!selectionKey(request)||p.spreadsheet_id!==book||p.round_id!==request.roundId||p.c_job_id!==request.cJobId||
    p.receipt_digest!==request.receiptDigest||p.plan_digest!==request.planDigest||p.continuation_digest!==request.continuationDigest||
    p.detail_pause_digest!==request.pauseDigest||p.detail_proof_digest!==request.proofDigest||p.operation_token!==request.operationToken||
    p.lease_token!==request.leaseToken||p.stage_index!==request.stageIndex||p.item_id!==request.itemId||
    proof.detail_proof_digest!==p.detail_proof_digest||proof.detail_preimage_digest!==p.detail_preimage_digest||
    proof.ledger_request_digest!==p.ledger_request_digest||proof.ledger_journal_rowid!==p.ledger_journal_rowid||
    proof.c_source_revision!==p.c_source_revision||proof.c_source_digest!==p.c_source_digest||
    proof.detail_pause_stamp!==p.detail_pause_stamp||proof.origin_notice_identity!==p.origin_notice_identity||
    proof.notice_style_digest!==p.notice_style_digest||!matchesCursor(JSON.parse(proof.plan_json) as string[],p))return false;
  const writer=request.grantDigest===p.detail_ready_dispatch_grant_digest&&request.externalFenceDigest===p.detail_ready_dispatch_fence;
  const observer=request.grantDigest===p.detail_ready_observer_grant_digest&&request.externalFenceDigest===p.detail_ready_observer_fence;
  if(!writer&&!observer)return false;
  const read={...request,grantDigest:p.detail_ready_observer_grant_digest,externalFenceDigest:p.detail_ready_observer_fence};
  const s={attempt_token:p.detail_ready_attempt_token,dispatch_token:p.detail_ready_dispatch_token,ready_status:p.detail_ready_status,
    ready_stamp:p.detail_ready_stamp,request_body:p.detail_ready_request_body,request_digest:p.detail_ready_request_digest,
    dispatch_grant_digest:p.detail_ready_dispatch_grant_digest,dispatch_fence:p.detail_ready_dispatch_fence,
    dispatch_worker:p.detail_ready_dispatch_worker,dispatch_reader:p.detail_ready_dispatch_reader};
  return [s.dispatch_token,s.dispatch_worker,p.detail_ready_observer_worker].every(value=>pilotUuid.test(value))&&
    [s.dispatch_reader,p.detail_ready_observer_reader].every(value=>digest.test(value))&&await verifyIntent(book,p,s)&&
    await resultDigest(book,read,p,s,p,p.detail_ready_observer_worker,p.detail_ready_observer_reader)===p.detail_ready_digest;
}

// Pair independent statements so the Workerd planner need not conjoin the
// sqlite_schema catalogue with the live or historical proof expression.
async function checkedRow<T extends object>(db:D1Database,query:D1PreparedStatement):Promise<T|null> {
  const [value,schema]=await db.batch<T|{verified:number}>([query,db.prepare(integrity)]);
  const proof=schema?.results?.[0];
  return value?.success&&value.results?.length===1&&schema?.success&&proof&&'verified' in proof&&proof.verified===1?value.results[0] as T:null;
}

function ledgerQuery(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>) {
  return db.prepare(`SELECT a.* FROM serial_pilot_release_c_detail_recurring_ledger_positive a
    WHERE a.spreadsheet_id=? AND ${keyWhere}`).bind(book,...key.slice(0,11));
}

async function loadLedgerProof(db:D1Database,book:string,request:Selection,key:NonNullable<ReturnType<typeof selectionKey>>) {
  return authenticateLedgerProof(book,request,await checkedRow<Proof>(db,ledgerQuery(db,book,key)));
}

async function authenticateLedgerProof(book:string,request:Selection,p:Proof|null) {
  if(!p||!await verifyReleaseCRecurringDetailLedgerProof(book,{...request,grantDigest:p.detail_proof_grant_digest,
    externalFenceDigest:p.detail_proof_fence,prepareToken:p.ledger_prepare_token,dispatchToken:p.ledger_dispatch_token,
    requestDigest:p.ledger_request_digest},p))return null;
  return p;
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>,current=false) {
  const observer='a.detail_ready_observer_grant_digest=? AND a.detail_ready_observer_fence=?';
  const writer='a.detail_ready_dispatch_grant_digest=? AND a.detail_ready_dispatch_fence=?';
  return checkedRow<ReleaseCRecurringDetailReadyEvidence>(db,db.prepare(`SELECT a.* FROM ${prefix}${current?'current':'positive'} a
    WHERE a.spreadsheet_id=? AND ${keyWhere} AND ${current?`(${observer})`:`((${observer}) OR (${writer}))`}`)
    .bind(book,...key,...(current?[]:[key[11],key[12]])));
}

export type ReleaseCRecurringDetailReadyCheckpointSelection=Omit<Selection,'grantDigest'|'externalFenceDigest'>&{readyDigest:string};

/** Authenticate retained READY against the independently verified original DETAIL proof. */
export async function loadReleaseCRecurringDetailReadyCheckpoint(db:D1Database,book:string,request:ReleaseCRecurringDetailReadyCheckpointSelection) {
  const p=await checkedRow<ReleaseCRecurringDetailReadyEvidence>(db,db.prepare(`SELECT a.* FROM ${prefix}positive a
    WHERE a.spreadsheet_id=? AND a.round_id=? AND a.operation_token=? AND a.detail_ready_digest=?`)
    .bind(book,request.roundId,request.operationToken,request.readyDigest));
  if(!p)return null;
  const original={...request,grantDigest:p.detail_ready_observer_grant_digest,externalFenceDigest:p.detail_ready_observer_fence};
  const key=selectionKey(original),proof=key&&await loadLedgerProof(db,book,original,key);
  return proof&&await verifyReleaseCRecurringDetailReadyEvidence(book,original,p,proof)?{ready:p,proof}:null;
}

function receipt(p:ReleaseCRecurringDetailReadyEvidence) {
  return {stage:'DETAIL',stageIndex:p.stage_index,itemId:p.item_id,successorJobId:p.c_job_id,readyDigest:p.detail_ready_digest,
    verifiedAt:p.detail_ready_verified_at,nextStage:p.next_stage,nextStageIndex:p.next_stage_index,nextItemId:p.next_item_id} as const;
}

/** Read the previously confirmed cursor under either original receipt identity. */
export async function readReleaseCRecurringDetailReady(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env,production=productionScope(env);
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true'&&production===productionScope(env);
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key),proof=p&&await loadLedgerProof(db,book,request,key);
    if(!p||!proof||!await verifyReleaseCRecurringDetailReadyEvidence(book,request,p,proof))return reconcile;
    if(production){
      const origin=await loadCRecurringDetailReadyOrigin(db,book,p,false,proof);
      if(!origin||!(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok)return reconcile;
    }
    return stable()?
      {outcome:'C_RECURRING_DETAIL_READY_HISTORY',...receipt(p)} as const:reconcile;
  } catch { return reconcile; }
}

export async function proveReleaseCRecurringDetailReadyPhysical(sheets:Env,job:SheetsSyncJob,p:Proof,
  context:NonNullable<Awaited<ReturnType<typeof loadReleaseCRecurringDetailPhysical>>>,
  provider:Parameters<typeof proveReleaseCRawPhysical>[6],notice:{status:string;stamp:string}) {
  const {budget,oauth,stable,readSource,authorize}=provider,{status,stamp}=notice;
  const source=await readSource(),item=source&&planStableExpenseProjections(source).details[p.stage_index-1];
  if(!source||!item||item.itemId!==p.item_id||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||
    p.ledger_entity_id!==`${job.entityKey}|${item.itemId}`||!stable())return false;
  const ledger={...p,expense_id:job.entityKey,item_id:item.itemId},plan=releaseDetailLedgerPostimagePlan(ledger,item.values);
  if(plan.body!==p.request_body||!stable())return false;
  const captured:{snapshot?:PublicationBatchSnapshot}={};
  const {ready,parent,target,ordered}=context;
  const image=await proveReleaseCRawPhysical(sheets,job,ready,parent,source,target,{budget,oauth,stable,readSource,
    authorize},{status,stamp},ordered,snapshot=>{captured.snapshot=snapshot;},
    {completedPrefix:p.stage_index-1,pendingItemId:item.itemId});
  const snapshot=captured.snapshot,index=snapshot?.specs.findIndex(spec=>spec.sheetId===p.detail_sheet_id)??-1,grid=snapshot?.specs[index];
  if(image!==ready.raw_preimage_digest||!snapshot||grid?.rows!==plan.rowCount||grid.columns!==26||!stable())return false;
  const confirmed=await verifyDetailLedgerPostimage(sheets,ledger,p.operation_token!,
    {formula:snapshot.formula[index]!,effective:snapshot.effective[index]!},plan);
  return confirmed===p.detail_preimage_digest&&stable();
}

/** Prepare and privately spend one notice-only body, or independently observe that same original pair. */
export async function transitionReleaseCRecurringDetailReady(env:ReadyEnv,job:SheetsSyncJob,selection:Selection,mode:Mode) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      (mode!=='DISPATCH'&&mode!=='OBSERVE'))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env),production=productionScope(env);
    if(!profile||!detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED'))return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const captured=()=>bound.stable()&&profile()&&productionScope(env)===production&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED');
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:49,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCRecurringDetailReadyReaderDigest(email,mode);
    const pins=[book,version,reader,...physical,...key,mode];
    // Later ordinals also authenticate their predecessor. Read the current
    // holder and its ledger proof in one snapshot to stay below 50 D1 calls.
    type Holder=Live&{posting_month:string;grant_expires:string};
    const scope=db.prepare(`SELECT a.c_epoch_id,a.c_source_revision,a.c_source_digest,a.detail_pause_stamp,
      a.detail_preimage_digest,a.admitted_at,a.pacing_total_admissions,a.notice_sheet_id,a.raw_proof_digest,a.ledger_request_digest,
      a.ledger_journal_rowid,a.next_ready_status,a.observer_attempt_token,a.next_stage,a.next_stage_index,a.next_item_id,
      a.posting_month,(SELECT expires_at FROM ${prefix}grants WHERE grant_digest=a.ready_grant_digest) AS grant_expires
      ${authority} ${mode==='DISPATCH'?`AND ${fresh}`:''}`).bind(...pins);
    const [holder,ledger,schema]=await db.batch<Holder|Proof|{verified:number}>([scope,ledgerQuery(db,book,key),db.prepare(integrity)]);
    const verified=schema?.results?.[0];
    if(!schema?.success||!verified||!('verified' in verified)||verified.verified!==1||
      !holder?.success||holder.results?.length!==1||!ledger?.success||ledger.results?.length!==1||!captured())return reconcile;
    const live=holder.results[0] as Holder;
    const expires=Date.parse(live.grant_expires);
    const stable=()=>{
      const at=Date.now();
      return captured()&&(!production||at<expires&&new Date(at+7*3600000).toISOString().slice(0,7)===live.posting_month);
    };
    const p=await authenticateLedgerProof(book,request,ledger.results[0] as Proof);
    if(!p||p.detail_preimage_digest!==live.detail_preimage_digest||p.ledger_journal_rowid!==live.ledger_journal_rowid||
      p.ledger_request_digest!==live.ledger_request_digest||p.detail_pause_stamp!==live.detail_pause_stamp||!stable()||
      !production&&!await verifyReleaseCRecurringDetailPauseEvidence(book,{...request,grantDigest:p.detail_pause_observer_grant_digest,
        externalFenceDigest:p.detail_pause_observer_fence},p))return reconcile;
    const origin=production?await loadCRecurringDetailReadyProofOrigin(db,book,p,true):null;
    if(production&&(!origin||origin.fence!==request.externalFenceDigest||
      !(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok||!stable()))return reconcile;
    const context=await loadReleaseCRecurringDetailPhysical(sheets,p,stable,origin??undefined);
    if(!context||context.ready.notice_sheet_id!==live.notice_sheet_id||!matchesCursor(context.ordered,{...live,stage_index:p.stage_index})||!stable())
      return reconcile;
    const args=[...pins,live.c_epoch_id,live.c_source_revision,live.c_source_digest,live.detail_pause_stamp,live.detail_preimage_digest,
      live.admitted_at,live.pacing_total_admissions,live.notice_sheet_id,live.raw_proof_digest,live.ledger_request_digest,
      live.ledger_journal_rowid,live.next_ready_status,live.next_stage,live.next_stage_index,live.next_item_id];
    // Keep the schema and live holder in one D1 batch. Even a materialized
    // holder combined with sqlite_schema can exhaust Workerd's planner.
    const allow=async(predicate:string,values:string[])=>stable()&&
      (await checkedRow<{ok:number}>(db,db.prepare(`SELECT 1 AS ok ${authority} ${witness} AND ${predicate}`)
        .bind(...args,...values)))?.ok===1&&stable();
    const persist=async<T>(statement:D1PreparedStatement,predicate:string,values:readonly string[])=>{
      if(!origin)return statement.first<T>();
      const guard=(sql:string)=>db.prepare(`WITH current_pins AS MATERIALIZED (${sql})
        SELECT CASE WHEN EXISTS(SELECT 1 FROM current_pins) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`);
      const history=guard(origin.sql).bind(...origin.args);
      const holder=guard(`SELECT 1 ${authority} ${witness} AND a.posting_month=${month} AND ${predicate}`).bind(...args,...values);
      if(!stable())return null;
      const batch=await db.batch<T>([history,holder,statement]);
      return batch[2]?.results?.[0]??null;
    };
    const readSource=()=>readReleaseCRecurringDetailReadySource(sheets,job,request.operationToken,{...request,worker:version,reader,mode});
    const budget=new ReviewRequestBudget(36,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const prove=(status:string,stamp:string,predicate:string,values:string[])=>proveReleaseCRecurringDetailReadyPhysical(sheets,job,p,context,
      {budget,oauth,stable,readSource,authorize:()=>allow(predicate,values)},{status,stamp});
    if(mode==='OBSERVE'){
      const s=await db.prepare(`SELECT attempt_token,ready_status,ready_stamp,request_body,request_digest,dispatch_token,
        dispatch_grant_digest,dispatch_fence,dispatch_worker,dispatch_reader FROM ${prefix}spent
        WHERE round_id=? AND operation_token=? AND lease_token=? AND continuation_digest=? AND proof_digest=? AND attempt_token=?
         AND stage_index=? AND item_id=?`).bind(request.roundId,request.operationToken,request.leaseToken,request.continuationDigest,
        request.proofDigest,live.observer_attempt_token,request.stageIndex,request.itemId).first<Spend>();
      if(!s||production&&s.dispatch_fence!==request.externalFenceDigest||s.ready_status!==live.next_ready_status||!await verifyIntent(book,p,s)||
        !await prove(s.ready_status,s.ready_stamp,`a.observer_attempt_token=? AND ${spent}`,
          [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]))return reconcile;
      const observed=await resultDigest(book,request,p,s,live,version,reader);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      try {
        await persist(db.prepare(`INSERT INTO ${prefix}results
          (operation_token,attempt_token,dispatch_token,observation_grant_digest,ready_digest,stage_index,next_stage,next_stage_index,next_item_id,verified_at)
          VALUES (?,?,?,?,?,?,?,?,?,${now}) RETURNING ready_digest`).bind(request.operationToken,s.attempt_token,s.dispatch_token,request.grantDigest,
          observed,p.stage_index,live.next_stage,live.next_stage_index,live.next_item_id),`a.observer_attempt_token=? AND ${spent}`,
          [s.attempt_token,s.attempt_token,s.dispatch_token,s.request_digest]);
      } catch { /* Resolve a lost reply from the same exact observed D1 result. */ }
      const applied=await loadHistory(db,book,key,true);
      return applied?.detail_ready_digest===observed&&await verifyReleaseCRecurringDetailReadyEvidence(book,request,applied,p)&&stable()?
        {outcome:'C_RECURRING_DETAIL_READY_RECORDED',...receipt(applied)} as const:reconcile;
    }

    if(await stableNoticeStyleFingerprint(sheets,p.origin_notice_identity,paused,p.detail_pause_stamp,budget,true,p.notice_sheet_id,
      ()=>allow(fresh,[]),oauth)!==p.notice_style_digest||!stable()||!budget.reserveMutation())return reconcile;
    try {
      const stamp=stableNoticeTimestamp();
      if(stamp<=p.detail_pause_stamp)return reconcile;
      const requests=requestsFor(p,live.next_ready_status,stamp),body=JSON.stringify({requests}),sealed=await bodyDigest(book,p,body);
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID();
      if(!stable())return reconcile;
      const stored=await persist<{attempt_token:string}>(db.prepare(`INSERT INTO ${prefix}attempts
        (operation_token,grant_digest,attempt_token,ready_status,ready_stamp,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,?,${now}) RETURNING attempt_token`).bind(request.operationToken,request.grantDigest,attempt,live.next_ready_status,
        stamp,body,sealed),fresh,[]);
      if(stored?.attempt_token!==attempt||!stable())return reconcile;
      const spend=db.prepare(`INSERT INTO ${prefix}spends
        (operation_token,attempt_token,dispatch_token,request_digest,started_at) VALUES (?,?,?,?,${now}) RETURNING dispatch_token`)
        .bind(request.operationToken,attempt,dispatch,sealed);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if(!await prove(paused,p.detail_pause_stamp,original,[attempt,sealed]))throw Error('C_RECURRING_DETAIL_READY_PREIMAGE');
        oauth.tokenFor(sheets);
        if(!stable()||(await persist<{dispatch_token:string}>(spend,original,[attempt,sealed]))?.dispatch_token!==dispatch||!stable()||
          !await allow(`${original} AND ${spent}`,[attempt,sealed,attempt,dispatch,sealed]))throw Error('C_RECURRING_DETAIL_READY_SPEND');
        oauth.tokenFor(sheets);
      },budget,oauth);
      return reconcile;
    } finally { budget.releaseMutation(); }
  } catch { return reconcile; }
}
