import { detailStageEnabled } from '../../scripts/issue348-detail-profile.cjs';
import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { resolveCarrierLedgerTarget } from './atomic-expense-ledger-writer';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import type { PublicationBatchSnapshot } from './publication-batch-snapshot';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { releaseDetailLedgerPostimagePlan, verifyDetailLedgerPostimage, type ReleaseBDetailProviderScope } from './release-b-detail-postimage';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { loadReleaseCDetailReady } from './release-c-detail-admission';
import { cDetailLedgerFenced, cDetailLedgerOrigin, releaseCDetailLedgerRequestDigest, type ReleaseCDetailLedgerSelection } from './release-c-detail-ledger';
import { verifyReleaseCDetailPauseEvidence, type ReleaseCDetailPauseEvidence } from './release-c-detail-pause';
import { loadReleaseCRawProofPause, proveReleaseCRawPhysical } from './release-c-raw-proof';
import { ReviewRequestBudget } from './review-request-budget';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCDetailProofSource } from './stable-expense-source';

type ProofEnv=Env&{ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED?:string};
export type ReleaseCDetailProofSelection=ReleaseCDetailLedgerSelection&{prepareToken:string;dispatchToken:string;requestDigest:string};
type Selection=ReleaseCDetailProofSelection;
type Scope=Pick<ReleaseCDetailPauseEvidence,'round_id'|'c_job_id'|'c_epoch_id'|'c_source_revision'|
  'c_source_digest'|'receipt_digest'|'plan_digest'|'plan_json'|'ready_digest'|'raw_proof_digest'|'operation_token'|'lease_token'|
  'stage_index'|'first_item_id'|'detail_pause_digest'|'detail_pause_stamp'|'admitted_at'|'pacing_total_admissions'|
  'origin_notice_identity'|'notice_style_digest'> &
  Pick<ReleaseBDetailProviderScope,'detail_sheet_id'|'detail_sheet_name'|'ledger_target_row'|'ledger_before_rows'|'ledger_write_mode'|'ledger_marker'|
    'ledger_reservation_marker'|'ledger_before_digest'|'ledger_payload_digest'|'grid_digest'|'request_body'> & {
    ledger_marker_rowid:number;ledger_evidence_rowid:number;ledger_journal_rowid:number;ledger_entity_id:string;
    ledger_prepare_token:string;ledger_dispatch_token:string;ledger_request_digest:string;spreadsheet_id:string;
    detail_proof_worker:string;detail_proof_reader:string;
  };
export type ReleaseCDetailProofEvidence=Scope&{
  detail_preimage_digest:string;detail_proof_digest:string;detail_proof_verified_at:string;
  detail_proof_grant_digest:string;detail_proof_fence:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const paused='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_proof_integrity)';
const pauseKey=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.detail_pause_digest=?
  AND a.operation_token=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=?`;
const scopeKey=`${pauseKey} AND a.ledger_prepare_token=? AND a.ledger_dispatch_token=? AND a.ledger_request_digest=?
  AND a.detail_proof_grant_digest=? AND a.detail_proof_fence=?`;
const authority=`FROM serial_pilot_release_c_detail_proof_authority a WHERE a.spreadsheet_id=? AND a.detail_proof_worker=?
  AND a.detail_proof_reader=? AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=?
  AND a.daily_sheet_name=? AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=?
  AND ${scopeKey} AND ${integrity}`;
const scopeFields=`a.round_id,a.c_expense_id,a.c_job_id,a.c_epoch_id,a.c_source_revision,a.c_source_digest,a.receipt_digest,a.plan_digest,
  a.plan_json,a.ready_digest,a.raw_proof_digest,a.operation_token,a.lease_token,a.stage_index,a.first_item_id,a.detail_pause_digest,
  a.detail_pause_stamp,a.admitted_at,a.pacing_total_admissions,a.detail_sheet_id,a.detail_sheet_name,a.ledger_target_row,a.ledger_before_rows,
  a.ledger_write_mode,a.ledger_marker,a.ledger_reservation_marker,a.ledger_before_digest,a.ledger_payload_digest,a.grid_digest,a.request_body,
  a.ledger_marker_rowid,a.ledger_evidence_rowid,a.ledger_journal_rowid,a.ledger_entity_id,
  a.ledger_prepare_token,a.ledger_dispatch_token,a.ledger_request_digest,
  a.spreadsheet_id,a.origin_notice_identity,a.notice_style_digest,a.detail_proof_worker,a.detail_proof_reader`;
const witness=`AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.ready_digest=? AND a.raw_proof_digest=?
  AND a.detail_pause_stamp=? AND a.admitted_at=? AND a.pacing_total_admissions=? AND a.plan_json=? AND a.ledger_marker_rowid=?
  AND a.ledger_evidence_rowid=? AND a.ledger_journal_rowid=? AND a.grid_digest=? AND a.ledger_before_digest=? AND a.ledger_payload_digest=?`;

const productionScope=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
const month="strftime('%Y-%m','now','+7 hours')";
type DetailCursor=Pick<Selection,'roundId'|'cJobId'|'receiptDigest'|'planDigest'|'pauseDigest'|'operationToken'|'leaseToken'|'stageIndex'|'itemId'>;
type DetailSpend=Pick<Selection,'prepareToken'|'dispatchToken'|'requestDigest'|'externalFenceDigest'>;

/** Authenticate the exact 0110 spend. Only new observation requires retired predecessor grants. */
export function cDetailProofOrigin(ready:NonNullable<Awaited<ReturnType<typeof loadReleaseCDetailReady>>>,
  pause:ReleaseCDetailPauseEvidence,request:DetailSpend,live:boolean) {
  const fence=request.externalFenceDigest;
  if(!cDetailLedgerFenced(ready,pause,fence))return null;
  const prior=cDetailLedgerOrigin(ready,pause,live);
  const sql=`WITH ancestor AS MATERIALIZED (${prior.sql})
    SELECT 1 AS ok FROM ancestor WHERE EXISTS(
    SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
    JOIN serial_pilot_release_c_detail_ledger_grants w ON w.grant_digest=d.grant_digest AND w.operation_token=d.operation_token
      AND w.lease_token=d.lease_token AND w.round_id=d.round_id AND w.item_id=d.item_id AND w.stage_index=d.stage_index
    JOIN serial_pilot_release_c_detail_ledger_spends s ON s.operation_token=d.operation_token AND s.prepare_token=d.prepare_token
      AND s.request_digest=d.request_digest AND d.prepared_at<=s.started_at AND s.started_at<w.expires_at
      AND (w.revoked_at IS NULL OR s.started_at<=w.revoked_at)
    WHERE d.round_id=? AND d.operation_token=? AND d.lease_token=? AND d.stage_index=1 AND d.item_id=?
      AND w.receipt_digest=? AND w.plan_digest=? AND w.pause_digest=? AND w.external_fence_digest=?
      AND d.prepare_token=? AND s.dispatch_token=? AND s.request_digest=?
      ${live?`AND (w.revoked_at<=${now} OR w.expires_at<=${now})`:''})`;
  return {sql,rawReady:ready,args:[...prior.args,pause.round_id,pause.operation_token,pause.lease_token,pause.first_item_id,pause.receipt_digest,
    pause.plan_digest,pause.detail_pause_digest,fence,request.prepareToken,request.dispatchToken,request.requestDigest]};
}

export async function loadCDetailProofOrigin(db:D1Database,book:string,request:DetailCursor&DetailSpend,p:Scope,live:boolean) {
  const pause=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_detail_pause_positive a
    WHERE a.spreadsheet_id=? AND ${pauseKey} AND ${integrity}`).bind(book,...physicalKey(request)).first<ReleaseCDetailPauseEvidence>();
  if(!pause||pause.ready_digest!==p.ready_digest||pause.raw_proof_digest!==p.raw_proof_digest||pause.c_source_digest!==p.c_source_digest||
    pause.c_source_revision!==p.c_source_revision||pause.plan_json!==p.plan_json)return null;
  const ready=await loadReleaseCDetailReady(db,book,{roundId:p.round_id,cJobId:p.c_job_id,readyDigest:p.ready_digest,
    rawOperationToken:pause.raw_operation_token,rawLeaseToken:pause.raw_lease_token});
  if(!ready||!await verifyReleaseCDetailPauseEvidence(book,{...request,grantDigest:pause.detail_pause_observer_grant_digest,
    externalFenceDigest:pause.detail_pause_observer_fence},pause,ready))return null;
  return cDetailProofOrigin(ready,pause,request,live);
}

function selectionKey(request:Selection) {
  const {roundId,cJobId,receiptDigest,planDigest,pauseDigest,operationToken,leaseToken,stageIndex,itemId,
    prepareToken,dispatchToken,requestDigest,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken,prepareToken,dispatchToken].every(value=>pilotUuid.test(value))||
    !isPilotJobId(cJobId,false)||![receiptDigest,planDigest,pauseDigest,requestDigest,grantDigest,externalFenceDigest]
      .every(value=>digest.test(value))||stageIndex!==1||!/^item_[A-Za-z0-9_-]{1,128}$/.test(itemId))return null;
  return [roundId,cJobId,receiptDigest,planDigest,pauseDigest,operationToken,leaseToken,stageIndex,itemId,
    prepareToken,dispatchToken,requestDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseCDetailProofReaderDigest(email:string) {
  return hash(['MP348_RELEASE_C_DETAIL_PROOF_READER_V1',email]);
}

function proofDigest(book:string,request:Selection,p:Scope,preimage:string) {
  return hash(['MP348_RELEASE_C_DETAIL_PROOF_V1',book,request.roundId,request.cJobId,request.receiptDigest,
    request.planDigest,request.pauseDigest,request.operationToken,request.leaseToken,request.stageIndex,request.itemId,
    request.prepareToken,request.dispatchToken,request.requestDigest,request.grantDigest,request.externalFenceDigest,
    p.detail_proof_worker,p.detail_proof_reader,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.admitted_at,
    p.pacing_total_admissions,p.ready_digest,p.raw_proof_digest,p.detail_pause_stamp,p.origin_notice_identity,p.notice_style_digest,
    p.detail_sheet_id,p.detail_sheet_name,p.ledger_entity_id,p.ledger_marker,p.ledger_reservation_marker,p.ledger_target_row,
    p.ledger_before_rows,p.ledger_write_mode,p.ledger_before_digest,p.ledger_payload_digest,p.grid_digest,
    p.ledger_marker_rowid,p.ledger_evidence_rowid,p.ledger_journal_rowid,preimage]);
}

export async function verifyReleaseCDetailProofEvidence(book:string,request:Selection,p:ReleaseCDetailProofEvidence) {
  return !!selectionKey(request)&&p.spreadsheet_id===book&&p.round_id===request.roundId&&p.c_job_id===request.cJobId&&p.receipt_digest===request.receiptDigest&&
    p.plan_digest===request.planDigest&&p.detail_pause_digest===request.pauseDigest&&p.operation_token===request.operationToken&&
    p.lease_token===request.leaseToken&&p.stage_index===request.stageIndex&&p.first_item_id===request.itemId&&
    p.ledger_prepare_token===request.prepareToken&&p.ledger_dispatch_token===request.dispatchToken&&p.ledger_request_digest===request.requestDigest&&
    p.detail_proof_grant_digest===request.grantDigest&&p.detail_proof_fence===request.externalFenceDigest&&
    pilotUuid.test(p.detail_proof_worker)&&digest.test(p.detail_proof_reader)&&digest.test(p.detail_preimage_digest)&&
    await releaseCDetailLedgerRequestDigest(book,p,p.request_body)===request.requestDigest&&
    await proofDigest(book,request,p,p.detail_preimage_digest)===p.detail_proof_digest;
}

export type ReleaseCDetailProofPins=Pick<Selection,'roundId'|'cJobId'|'receiptDigest'|'planDigest'|'pauseDigest'|
  'operationToken'|'leaseToken'|'stageIndex'|'itemId'>&{proofDigest:string};

function physicalKey(request:Omit<ReleaseCDetailProofPins,'proofDigest'>) {
  return [request.roundId,request.cJobId,request.receiptDigest,request.planDigest,request.pauseDigest,
    request.operationToken,request.leaseToken,request.stageIndex,request.itemId] as const;
}

export async function loadSealedReleaseCDetailProof(db:D1Database,book:string,request:ReleaseCDetailProofPins) {
  const p=await db.prepare(`SELECT ${scopeFields},a.detail_proof_grant_digest,a.detail_proof_fence,
    a.detail_preimage_digest,a.detail_proof_digest,a.detail_proof_verified_at FROM serial_pilot_release_c_detail_proof_positive a
    WHERE a.spreadsheet_id=? AND ${pauseKey} AND a.detail_proof_digest=? AND ${integrity}`)
    .bind(book,...physicalKey(request),request.proofDigest).first<ReleaseCDetailProofEvidence>();
  return p&&await verifyReleaseCDetailProofEvidence(book,{...request,prepareToken:p.ledger_prepare_token,
    dispatchToken:p.ledger_dispatch_token,requestDigest:p.ledger_request_digest,grantDigest:p.detail_proof_grant_digest,
    externalFenceDigest:p.detail_proof_fence},p)?p:null;
}

export async function loadReleaseCDetailPhysical(sheets:Env,request:Pick<Selection,'roundId'|'cJobId'|'receiptDigest'|'planDigest'|
  'pauseDigest'|'operationToken'|'leaseToken'|'stageIndex'|'itemId'>,p:Scope,stable:()=>boolean) {
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets;
  const pause=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_detail_pause_attached a WHERE a.spreadsheet_id=? AND ${pauseKey}
    AND a.c_source_revision=? AND a.c_source_digest=? AND a.detail_pause_stamp=? AND a.admitted_at=? AND ${integrity}`)
    .bind(book,...physicalKey(request),p.c_source_revision,p.c_source_digest,p.detail_pause_stamp,p.admitted_at)
    .first<ReleaseCDetailPauseEvidence>();
  if(!pause||!stable())return null;
  const ready=await loadReleaseCDetailReady(db,book,{roundId:p.round_id,cJobId:p.c_job_id,readyDigest:p.ready_digest,
    rawOperationToken:pause.raw_operation_token,rawLeaseToken:pause.raw_lease_token});
  if(!ready||!await verifyReleaseCDetailPauseEvidence(book,{...request,grantDigest:pause.detail_pause_observer_grant_digest,
    externalFenceDigest:pause.detail_pause_observer_fence},pause,ready)||!stable())return null;
  const parent=await loadReleaseCRawProofPause(db,book,ready,true),daily=await assertContinuousDailyActivated(sheets);
  const raw=resolveCarrierLedgerTarget(sheets,'EXPENSE_RAW'),detail=resolveCarrierLedgerTarget(sheets,'DETAIL');
  if(!parent||daily?.sheetId!==ready.daily_sheet_id||daily.sheet!==ready.daily_sheet_name||ready.notice_sheet_name!=='รายวัน'||
    raw.sheetId!==ready.raw_sheet_id||raw.sheet!==ready.raw_sheet_name||detail.sheetId!==p.detail_sheet_id||
    detail.sheet!==p.detail_sheet_name||!stable())return null;
  return {ready,parent,daily,detail,pause};
}

/** Prove the original first DETAIL write together with earlier business rows and current paired notice. */
export async function proveReleaseCDetailPhysical(sheets:Env,job:SheetsSyncJob,p:Scope,
  context:NonNullable<Awaited<ReturnType<typeof loadReleaseCDetailPhysical>>>,
  authority:Parameters<typeof proveReleaseCRawPhysical>[6],notice:{status:string;stamp:string}) {
  const {ready,parent,daily,detail}=context,{stable,readSource}=authority;
  const source=await readSource();
  if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!stable())return null;
  const details=planStableExpenseProjections(source).details,ordered=details.map(item=>item.itemId),item=details[0];
  if(!item||item.itemId!==p.first_item_id||JSON.stringify(ordered)!==p.plan_json||p.ledger_entity_id!==`${job.entityKey}|${item.itemId}`)return null;
  const ledger={...p,expense_id:job.entityKey,item_id:item.itemId},plan=releaseDetailLedgerPostimagePlan(ledger,item.values);
  if(plan.body!==p.request_body||await releaseCDetailLedgerRequestDigest(sheets.GOOGLE_SPREADSHEET_ID,p,plan.body)!==p.ledger_request_digest||
    !stable()||!p.operation_token)return null;
  const captured:{snapshot?:PublicationBatchSnapshot}={};
  const rawProof=await proveReleaseCRawPhysical(sheets,job,ready,parent,source,daily,authority,
    notice,ordered,snapshot=>{captured.snapshot=snapshot;},{completedPrefix:0,pendingItemId:item.itemId});
  if(rawProof!==ready.raw_preimage_digest||!captured.snapshot||!stable())return null;
  const snapshot=captured.snapshot,i=snapshot.specs.findIndex(spec=>spec.sheetId===detail.sheetId),grid=snapshot.specs[i];
  if(!grid||grid.rows!==plan.rowCount||grid.columns!==26)return null;
  const preimage=await verifyDetailLedgerPostimage(sheets,ledger,p.operation_token,
    {formula:snapshot.formula[i]!,effective:snapshot.effective[i]!},plan);
  return stable()?preimage:null;
}

function receipt(p:ReleaseCDetailProofEvidence) {
  return {outcome:'C_DETAIL_VERIFIED',stage:'DETAIL',successorJobId:p.c_job_id,stageIndex:p.stage_index,itemId:p.first_item_id,
    proofDigest:p.detail_proof_digest,verifiedAt:p.detail_proof_verified_at} as const;
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>) {
  return db.prepare(`SELECT ${scopeFields},a.detail_proof_grant_digest,a.detail_proof_fence,
    a.detail_preimage_digest,a.detail_proof_digest,a.detail_proof_verified_at FROM serial_pilot_release_c_detail_proof_positive a
    WHERE a.spreadsheet_id=? AND ${scopeKey} AND ${integrity}`).bind(book,...key).first<ReleaseCDetailProofEvidence>();
}

/** Original D1 receipt lookup under a replacement Worker. */
export async function readReleaseCDetailProof(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env,production=productionScope(env);
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true'&&productionScope(env)===production;
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key);
    if(!p||!await verifyReleaseCDetailProofEvidence(book,request,p)||!stable())return reconcile;
    if(production){
      const origin=await loadCDetailProofOrigin(db,book,request,p,false);
      if(!origin||!(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok)return reconcile;
    }
    return stable()?receipt(p):reconcile;
  } catch {
    return reconcile;
  }
}

/** Read back only the original first DETAIL request and settle its D1 journal. */
export async function observeReleaseCDetailProof(env:ProofEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))return reconcile;
    const production=productionScope(env),profile=captureReleaseBAdoptionProfile(env);
    if(!profile||!detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED'))return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const captured=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      detailStageEnabled(env, 'ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED')&&productionScope(env)===production;
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCDetailProofReaderDigest(email);
    const pins=[book,version,reader,...physical,...key];
    const p=await db.prepare(`SELECT ${scopeFields},a.posting_month,
      (SELECT expires_at FROM serial_pilot_release_c_detail_proof_grants WHERE grant_digest=a.detail_proof_grant_digest) AS proof_expires_at
      ${authority}`).bind(...pins).first<Scope&{posting_month:string;proof_expires_at:string}>();
    if(!p||!captured())return reconcile;
    const deadline=Date.parse(p.proof_expires_at);
    const stable=()=>{
      const at=Date.now();
      return captured()&&(!production||at<deadline&&new Date(at+7*3600000).toISOString().slice(0,7)===p.posting_month);
    };
    if(!stable()||await releaseCDetailLedgerRequestDigest(book,p,p.request_body)!==request.requestDigest)return reconcile;
    const context=await loadReleaseCDetailPhysical(sheets,request,p,stable);
    if(!context||!stable())return reconcile;
    const origin=production?cDetailProofOrigin(context.ready,context.pause,request,true):null;
    if(production&&(!origin||!(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok||!stable()))return reconcile;
    const args=[...pins,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.ready_digest,p.raw_proof_digest,
      p.detail_pause_stamp,p.admitted_at,p.pacing_total_admissions,p.plan_json,p.ledger_marker_rowid,p.ledger_evidence_rowid,
      p.ledger_journal_rowid,p.grid_digest,p.ledger_before_digest,p.ledger_payload_digest];
    const authorize=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${authority} ${witness}`)
      .bind(...args).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseCDetailProofSource(sheets,job,request.operationToken,{...request,worker:version,reader});
    const budget=new ReviewRequestBudget(38,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const preimage=await proveReleaseCDetailPhysical(sheets,job,p,context,{budget,oauth,authorize,stable,readSource},
      {status:paused,stamp:p.detail_pause_stamp});
    if(!preimage||!stable())return reconcile;
    const sealed=await proofDigest(book,request,p,preimage);
    oauth.tokenFor(sheets);
    if(!stable())return reconcile;
    try {
      const insert=db.prepare(`INSERT INTO serial_pilot_release_c_detail_proofs
        (operation_token,grant_digest,prepare_token,dispatch_token,request_digest,journal_rowid,preimage_digest,proof_digest,verified_at)
        VALUES (?,?,?,?,?,?,?,?,${now}) RETURNING proof_digest`)
        .bind(request.operationToken,request.grantDigest,request.prepareToken,request.dispatchToken,request.requestDigest,
          p.ledger_journal_rowid,preimage,sealed);
      if(origin){
        // Split the two deep witnesses inside one D1 transaction for Workerd's SQL depth limit.
        const prior=db.prepare(`WITH lineage AS MATERIALIZED (${origin.sql})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM lineage) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...origin.args);
        const current=db.prepare(`WITH held AS MATERIALIZED (SELECT 1 ${authority} ${witness} AND a.posting_month=${month})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM held) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...args);
        if(!stable())return reconcile;
        await db.batch([prior,current,insert]);
      }else await insert.first();
    } catch { /* Resolve an uncertain reply only from the exact positively applied D1 receipt. */ }
    const stored=await loadHistory(db,book,key);
    return stored?.detail_proof_digest===sealed&&await verifyReleaseCDetailProofEvidence(book,request,stored)&&captured()?receipt(stored):reconcile;
  } catch {
    return reconcile;
  }
}
