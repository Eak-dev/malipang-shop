import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import type { CarrierLedgerRow } from './atomic-expense-ledger-template';
import type { PreparedAbsentDetailCarrier } from './atomic-expense-ledger-auth';
import { batchUpdateSpreadsheetWithReply, getSpreadsheetSheetProperties } from './client';
import { withProviderReadAuthority } from './approved-sheet-read';
import { readEvidenceRange } from './exact-range-read';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import type { PublicationBatchSnapshot } from './publication-batch-snapshot';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { releaseDetailLedgerPostimagePlan, verifyDetailLedgerPostimage, type ReleaseBDetailProviderScope } from './release-b-detail-postimage';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { scopedReleaseCDetailGrid } from './release-c-detail-ledger';
import { loadReleaseCRecurringDetailPhysical, verifyReleaseCRecurringDetailPauseEvidence,
  type ReleaseCRecurringDetailPauseEvidence, type ReleaseCRecurringDetailPauseSelection } from './release-c-detail-recurring-pause';
import { proveReleaseCRawPhysical } from './release-c-raw-proof';
import { ReviewRequestBudget } from './review-request-budget';
import { planScopedLedgerConfirmation } from './scoped-ledger-preparation';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCRecurringDetailLedgerSource } from './stable-expense-source';

type LedgerEnv=Env&{ISSUE348_ROUND_C_DETAIL_RECURRING_LEDGER_ENABLED?:string};
type Mode='DISPATCH'|'OBSERVE';
export type ReleaseCRecurringDetailLedgerSelection=ReleaseCRecurringDetailPauseSelection&{pauseDigest:string};
export type ReleaseCRecurringDetailLedgerProofSelection=ReleaseCRecurringDetailLedgerSelection&{
  prepareToken:string;dispatchToken:string;requestDigest:string;
};
type Selection=ReleaseCRecurringDetailLedgerSelection;
type ProofSelection=ReleaseCRecurringDetailLedgerProofSelection;
type Scope=ReleaseCRecurringDetailPauseEvidence&{
  spreadsheet_id:string;detail_sheet_id:number;detail_sheet_name:string;
  operation_token:string;lease_token:string;
};
type Ledger=Pick<ReleaseBDetailProviderScope,'detail_sheet_id'|'detail_sheet_name'|'ledger_target_row'|'ledger_before_rows'|'ledger_write_mode'|
  'ledger_marker'|'ledger_reservation_marker'|'ledger_before_digest'|'ledger_payload_digest'|'grid_digest'|'request_body'>&{
  ledger_marker_rowid:number;ledger_evidence_rowid:number;ledger_journal_rowid:number;ledger_entity_id:string;
  ledger_prepare_token:string;ledger_dispatch_token:string;ledger_request_digest:string;
};
export type ReleaseCRecurringDetailLedgerProof=Scope&Ledger&{
  detail_proof_digest:string;detail_preimage_digest:string;detail_proof_verified_at:string;
  detail_proof_grant_digest:string;detail_proof_fence:string;detail_proof_worker:string;detail_proof_actor:string;
};

const prefix='serial_pilot_release_c_detail_recurring_ledger_';
const reconcile={outcome:'RECONCILE'} as const;
const paused='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity=`SELECT verified FROM ${prefix}integrity`;
const keyWhere=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.continuation_digest=?
  AND a.detail_pause_digest=? AND a.operation_token=? AND a.lease_token=? AND a.stage_index=? AND a.item_id=?`;
const authority=`FROM ${prefix}authority a WHERE a.spreadsheet_id=? AND a.ledger_worker=? AND a.ledger_actor=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=?
  AND ${keyWhere} AND a.ledger_grant_digest=? AND a.ledger_fence=? AND a.mode=?`;
const witness=`AND a.incident_fingerprint=? AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=?
  AND a.ready_digest=? AND a.raw_proof_digest=? AND a.prior_ready_digest=? AND a.prior_proof_digest=?
  AND a.origin_notice_identity=? AND a.notice_style_digest=? AND a.detail_pause_stamp=? AND a.admitted_at=?
  AND a.pacing_total_admissions=? AND a.plan_json=?`;
const fresh='a.current_prepare_token IS NULL';
const prepared=`a.current_prepare_token=? AND EXISTS(SELECT 1 FROM ${prefix}preparations d WHERE d.operation_token=a.operation_token
  AND d.prepare_token=a.current_prepare_token AND d.request_digest=?)`;
const unspent=`NOT EXISTS(SELECT 1 FROM ${prefix}spends s WHERE s.operation_token=a.operation_token)`;
const spent=`EXISTS(SELECT 1 FROM ${prefix}spends s WHERE s.operation_token=a.operation_token
  AND s.prepare_token=a.current_prepare_token AND s.dispatch_token=? AND s.request_digest=?)`;
const ledgerFields=`ledger_target_row,ledger_before_rows,ledger_write_mode,ledger_marker,ledger_reservation_marker,
  ledger_before_digest,ledger_payload_digest,grid_digest,request_body,ledger_marker_rowid,ledger_evidence_rowid,ledger_journal_rowid,
  ledger_entity_id,ledger_prepare_token,ledger_dispatch_token,ledger_request_digest`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,receiptDigest,planDigest,continuationDigest,pauseDigest,operationToken,leaseToken,stageIndex,itemId,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![receiptDigest,planDigest,continuationDigest,pauseDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))||
    !Number.isInteger(stageIndex)||stageIndex<2||stageIndex>500||!/^item_[A-Za-z0-9_-]{1,128}$/.test(itemId))return null;
  return [roundId,cJobId,receiptDigest,planDigest,continuationDigest,pauseDigest,operationToken,leaseToken,stageIndex,itemId,grantDigest,externalFenceDigest] as const;
}

function proofKey(request:ProofSelection) {
  const key=selectionKey(request);
  if(!key||![request.prepareToken,request.dispatchToken].every(value=>pilotUuid.test(value))||!digest.test(request.requestDigest))return null;
  return [...key,request.prepareToken,request.dispatchToken,request.requestDigest] as const;
}

export function releaseCRecurringDetailLedgerAuthorityDigest(email:string,mode:Mode) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_LEDGER_AUTHORITY_V1',mode,email]);
}

function requestDigest(book:string,p:Scope,body:string) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_LEDGER_REQUEST_V1',book,p.round_id,p.c_job_id,p.c_epoch_id,p.incident_fingerprint,
    p.c_source_revision,p.c_source_digest,p.receipt_digest,p.plan_digest,p.continuation_digest,p.ready_digest,p.raw_proof_digest,
    p.prior_ready_digest,p.prior_proof_digest,p.detail_pause_digest,p.detail_pause_stamp,p.operation_token,p.lease_token,
    p.stage_index,p.item_id,p.detail_sheet_id,p.detail_sheet_name,p.admitted_at,p.pacing_total_admissions,':batchUpdate',body]);
}

function proofDigest(book:string,request:ProofSelection,p:Scope&Ledger,actor:string,worker:string,preimage:string) {
  return hash(['MP348_RELEASE_C_RECURRING_DETAIL_LEDGER_PROOF_V1',book,...proofKey(request)!,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
    p.ready_digest,p.raw_proof_digest,p.prior_ready_digest,p.prior_proof_digest,p.origin_notice_identity,p.notice_style_digest,p.detail_pause_stamp,
    p.admitted_at,p.pacing_total_admissions,worker,actor,p.detail_sheet_id,p.detail_sheet_name,p.ledger_entity_id,
    p.ledger_marker,p.ledger_reservation_marker,p.ledger_target_row,p.ledger_before_rows,p.ledger_write_mode,p.ledger_before_digest,
    p.ledger_payload_digest,p.grid_digest,p.ledger_marker_rowid,p.ledger_evidence_rowid,p.ledger_journal_rowid,preimage]);
}

export async function verifyReleaseCRecurringDetailLedgerProof(book:string,request:ProofSelection,p:ReleaseCRecurringDetailLedgerProof) {
  const key=proofKey(request);
  return !!key&&p.spreadsheet_id===book&&JSON.stringify(key)===JSON.stringify([p.round_id,p.c_job_id,p.receipt_digest,p.plan_digest,
    p.continuation_digest,p.detail_pause_digest,p.operation_token,p.lease_token,p.stage_index,p.item_id,p.detail_proof_grant_digest,
    p.detail_proof_fence,p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest])&&pilotUuid.test(p.detail_proof_worker)&&
    digest.test(p.detail_proof_actor)&&digest.test(p.detail_preimage_digest)&&await requestDigest(book,p,p.request_body)===request.requestDigest&&
    await proofDigest(book,request,p,p.detail_proof_actor,p.detail_proof_worker,p.detail_preimage_digest)===p.detail_proof_digest;
}

// Every provider authorization checks the exact catalogue and live holder in
// one D1 batch. Keeping them as separate statements bounds Workerd's SQL plan.
async function scopedRow<T extends object>(db:D1Database,query:D1PreparedStatement):Promise<T|null> {
  const [value,schema]=await db.batch<T|{verified:number}>([query,db.prepare(integrity)]);
  const verified=schema?.results?.[0];
  return value?.success&&value.results?.length===1&&schema?.success&&verified&&'verified' in verified&&verified.verified===1?value.results[0] as T:null;
}

function loadProof(db:D1Database,book:string,key:NonNullable<ReturnType<typeof proofKey>>) {
  const query=db.prepare(`SELECT a.* FROM ${prefix}positive a WHERE a.spreadsheet_id=? AND ${keyWhere}
    AND a.detail_proof_grant_digest=? AND a.detail_proof_fence=? AND a.ledger_prepare_token=? AND a.ledger_dispatch_token=?
    AND a.ledger_request_digest=?`).bind(book,...key);
  return scopedRow<ReleaseCRecurringDetailLedgerProof>(db,query);
}

function receipt(p:ReleaseCRecurringDetailLedgerProof) {
  return {successorJobId:p.c_job_id,stageIndex:p.stage_index,itemId:p.item_id,proofDigest:p.detail_proof_digest,verifiedAt:p.detail_proof_verified_at};
}

/** The original immutable proof is readable without acquiring a new writer or reader grant. */
export async function readReleaseCRecurringDetailLedgerProof(env:Env,selection:ProofSelection,servedVersion:string) {
  const request={...selection},key=proofKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadProof(db,book,key);
    return p&&await verifyReleaseCRecurringDetailLedgerProof(book,request,p)&&stable()?
      {outcome:'C_RECURRING_DETAIL_LEDGER_PROOF_HISTORY',...receipt(p)} as const:reconcile;
  } catch { return reconcile; }
}

async function bindLedgerScope(env:LedgerEnv,job:SheetsSyncJob,request:Selection,mode:Mode,
  predicate:string,values:readonly string[]) {
  const key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))return null;
  const profile=captureReleaseBAdoptionProfile(env);
  if(!profile||env.ISSUE348_ROUND_C_DETAIL_RECURRING_LEDGER_ENABLED!=='true')return null;
  const bound=await bindReleaseBLeaseScope(env,job);
  if(!bound)return null;
  const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
    env.ISSUE348_ROUND_C_DETAIL_RECURRING_LEDGER_ENABLED==='true';
  const sheets={...env,DB:new InvocationBindingBudget({d1:49,queue:1}).wrapD1(bound.db)};
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,[,,,...physical]=bound.args;
  const actor=await releaseCRecurringDetailLedgerAuthorityDigest(email,mode);
  const pins=[book,version,actor,...physical,...key,mode];
  const p=await scopedRow<Scope>(db,db.prepare(`SELECT a.* ${authority} AND ${predicate}`).bind(...pins,...values));
  if(!p||!stable()||!await verifyReleaseCRecurringDetailPauseEvidence(book,{...request,
    grantDigest:p.detail_pause_observer_grant_digest,externalFenceDigest:p.detail_pause_observer_fence},p))return null;
  const context=await loadReleaseCRecurringDetailPhysical(sheets,p,stable);
  if(!context||!stable())return null;
  const args=[...pins,p.incident_fingerprint,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.ready_digest,p.raw_proof_digest,
    p.prior_ready_digest,p.prior_proof_digest,p.origin_notice_identity,p.notice_style_digest,p.detail_pause_stamp,p.admitted_at,
    p.pacing_total_admissions,p.plan_json];
  const allow=async(predicate:string,values:readonly string[])=>stable()&&
    (await scopedRow<{ok:number}>(db,db.prepare(`SELECT 1 AS ok ${authority} ${witness} AND ${predicate}`).bind(...args,...values)))?.ok===1&&stable();
  const readSource=()=>readReleaseCRecurringDetailLedgerSource(sheets,job,request.operationToken,{...request,worker:version,actor,mode});
  const source=await readSource(),item=source&&planStableExpenseProjections(source).details[p.stage_index-1];
  if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||item?.itemId!==request.itemId||!stable())return null;
  const budget=new ReviewRequestBudget(37,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
  const prove=async(authorize:()=>Promise<boolean>,detail:{pendingItemId?:string;preparedAbsent?:PreparedAbsentDetailCarrier})=>{
    const captured:{snapshot?:PublicationBatchSnapshot}={};
    const {ready,parent,target,ordered}=context;
    const image=await proveReleaseCRawPhysical(sheets,job,ready,parent,source,target,{budget,oauth,stable,readSource,authorize},
      {status:paused,stamp:p.detail_pause_stamp},ordered,snapshot=>{captured.snapshot=snapshot;},{completedPrefix:p.stage_index-1,...detail});
    return image===ready.raw_preimage_digest&&stable()?captured.snapshot:null;
  };
  return {sheets,db,book,p,context,version,actor,stable,allow,item,budget,oauth,prove};
}

/** The planning reads are scoped to the target. The grouped physical proof below is the dispatch fence. */
async function readPlanningGrid(bound:NonNullable<Awaited<ReturnType<typeof bindLedgerScope>>>,authorizeRead:()=>Promise<boolean>) {
  const {sheets,p,context,budget,oauth,stable}=bound;
  const {detail,ready}=context;
  const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
  const read=<T>(operation:(scoped:typeof policy)=>Promise<T>)=>withProviderReadAuthority(sheets,policy,operation);
  const metadata=await read(scoped=>getSpreadsheetSheetProperties(sheets,scoped));
  const targets=[[p.notice_sheet_id,ready.notice_sheet_name],[ready.daily_sheet_id,ready.daily_sheet_name],
    [ready.raw_sheet_id,ready.raw_sheet_name],[detail.sheetId,detail.sheet]] as const;
  if(!stable()||targets.some(([id,title])=>{
    const matches=metadata.filter(tab=>tab.sheetId===id||tab.title===title);
    return matches.length!==1||matches[0]?.sheetId!==id||matches[0].title!==title;
  }))return null;
  const grid=metadata.find(tab=>tab.sheetId===detail.sheetId)!;
  const legacy=metadata.filter(tab=>tab.title===(sheets.SHEET_PURCHASE_DETAILS||'รายละเอียดการซื้อ'));
  const combined=metadata.filter(tab=>tab.title==='V52_PURCHASE_DETAIL_ALL');
  if(grid.rowCount<2||grid.rowCount>5000||grid.columnCount!==26||legacy.length!==1||combined.length!==1)return null;
  const range=`'${detail.sheet.replaceAll("'", "''")}'!A1:Z${grid.rowCount}`;
  const [formula]=await read(scoped=>readEvidenceRange(sheets,[range],'FORMULA',scoped));
  const [effective]=await read(scoped=>readEvidenceRange(sheets,[range],'EFFECTIVE',scoped));
  if(!formula||!effective||!stable())return null;
  return {formula,effective,rows:grid.rowCount,canAppend:combined[0]!.rowCount>=legacy[0]!.rowCount+grid.rowCount};
}

/** A lost preparation, spend or provider reply leaves the original operation held for independent proof. */
export async function dispatchReleaseCRecurringDetailLedger(env:LedgerEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},bound=await bindLedgerScope(env,job,request,'DISPATCH',fresh,[]);
    if(!bound)return reconcile;
    const {sheets,db,book,p,context,stable,allow,item,budget,oauth,prove}=bound;
    const {detail}=context;
    const grid=await readPlanningGrid(bound,()=>allow(fresh,[]));
    if(!grid||!stable()||!budget.reserveMutation())return reconcile;
    try {
      const legacyTitle=sheets.SHEET_PURCHASE_DETAILS||'รายละเอียดการซื้อ';
      const row:CarrierLedgerRow={projection:'DETAIL',expenseId:job.entityKey,itemId:item.itemId,confirmedVersion:1,
        status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values:item.values};
      const nonce=crypto.randomUUID().replaceAll('-',''),plan=await planScopedLedgerConfirmation(grid,detail.sheetId,row,nonce);
      const token=crypto.randomUUID(),sealed=await requestDigest(book,p,plan.requestBody);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      const saved=await db.prepare(`INSERT INTO ${prefix}preparations
        (operation_token,round_id,grant_digest,prepare_token,spreadsheet_id,c_expense_id,c_source_digest,detail_sheet_id,detail_sheet_name,
         lease_token,stage_index,item_id,nonce,reservation_marker,marker,target_row,before_rows,write_mode,
         before_digest,grid_digest,payload_digest,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now}) RETURNING prepare_token,request_body,grid_digest,target_row`)
        .bind(request.operationToken,request.roundId,request.grantDigest,token,book,job.entityKey,p.c_source_digest,detail.sheetId,detail.sheet,
          request.leaseToken,request.stageIndex,request.itemId,nonce,plan.reservationMarker,plan.marker,plan.coordinates.row,
          grid.rows,plan.coordinates.mode,plan.beforeDigest,plan.gridDigest,plan.payloadDigest,plan.requestBody,sealed)
        .first<{prepare_token:string;request_body:string;grid_digest:string;target_row:number}>();
      if(saved?.prepare_token!==token||saved.request_body!==plan.requestBody||saved.grid_digest!==plan.gridDigest||
        saved.target_row!==plan.coordinates.row||!stable())return reconcile;
      const oneUse=()=>allow(`${prepared} AND ${unspent}`,[token,sealed]);
      await batchUpdateSpreadsheetWithReply(sheets,[plan.request],async()=>{
        const late=await prove(oneUse,{preparedAbsent:{entityId:`${job.entityKey}|${item.itemId}`,version:1,
          claim:request.operationToken,marker:plan.marker,kind:'ABSENT'}});
        if(!late||!stable())throw Error('C_RECURRING_DETAIL_LEDGER_GRID');
        const checked=await planScopedLedgerConfirmation(scopedReleaseCDetailGrid(late,detail.sheetId,legacyTitle),detail.sheetId,row,nonce);
        if(checked.requestBody!==saved.request_body||checked.beforeDigest!==plan.beforeDigest||checked.gridDigest!==saved.grid_digest||
          await requestDigest(book,p,checked.requestBody)!==sealed||!stable())throw Error('C_RECURRING_DETAIL_LEDGER_REQUEST_DRIFT');
        oauth.tokenFor(sheets);
        const dispatch=crypto.randomUUID();
        const spentRow=await db.prepare(`INSERT INTO ${prefix}spends
          (operation_token,prepare_token,dispatch_token,request_digest,started_at) VALUES(?,?,?,?,${now}) RETURNING dispatch_token`)
          .bind(request.operationToken,token,dispatch,sealed).first<{dispatch_token:string}>();
        if(spentRow?.dispatch_token!==dispatch||!stable()||!await allow(`${prepared} AND ${spent}`,[token,sealed,dispatch,sealed]))
          throw Error('C_RECURRING_DETAIL_LEDGER_SPEND');
        oauth.tokenFor(sheets);
      },budget,oauth);
      return reconcile;
    } finally { budget.releaseMutation(); }
  } catch { return reconcile; }
}

/** Close only the original journal after independent positive readback of the exact canonical row. */
export async function observeReleaseCRecurringDetailLedger(env:LedgerEnv,job:SheetsSyncJob,selection:ProofSelection) {
  try {
    const request={...selection},key=proofKey(request);
    if(!key)return reconcile;
    const predicate=`a.observer_dispatch_token=? AND ${prepared} AND ${spent}`;
    const values=[request.dispatchToken,request.prepareToken,request.requestDigest,request.dispatchToken,request.requestDigest];
    const bound=await bindLedgerScope(env,job,request,'OBSERVE',predicate,values);
    if(!bound)return reconcile;
    const {sheets,db,book,p,actor,version,stable,allow,item,oauth,prove}=bound;
    const original=await db.prepare(`SELECT detail_sheet_id,detail_sheet_name,${ledgerFields}
      FROM ${prefix}spent WHERE operation_token=? AND ledger_prepare_token=? AND ledger_dispatch_token=? AND ledger_request_digest=?
       AND ledger_state='IN_FLIGHT' AND spreadsheet_id=? AND lease_token=? AND stage_index=? AND item_id=?`)
      .bind(request.operationToken,request.prepareToken,request.dispatchToken,request.requestDigest,book,request.leaseToken,request.stageIndex,request.itemId)
      .first<Ledger>();
    if(!original||original.ledger_entity_id!==`${job.entityKey}|${item.itemId}`||!stable())return reconcile;
    const ledger={...p,...original,expense_id:job.entityKey,item_id:item.itemId};
    const plan=releaseDetailLedgerPostimagePlan(ledger,item.values);
    if(plan.body!==ledger.request_body||await requestDigest(book,ledger,plan.body)!==request.requestDigest||!stable())return reconcile;
    const image=await prove(()=>allow(predicate,values),{pendingItemId:item.itemId});
    const index=image?.specs.findIndex(spec=>spec.sheetId===p.detail_sheet_id)??-1,grid=image?.specs[index];
    if(!image||!grid||grid.rows!==plan.rowCount||grid.columns!==26||!stable())return reconcile;
    const preimage=await verifyDetailLedgerPostimage(sheets,ledger,p.operation_token,
      {formula:image.formula[index]!,effective:image.effective[index]!},plan);
    if(!preimage||!stable())return reconcile;
    const sealed=await proofDigest(book,request,ledger,actor,version,preimage);
    oauth.tokenFor(sheets);
    if(!stable())return reconcile;
    try {
      await db.prepare(`INSERT INTO ${prefix}proofs
        (operation_token,grant_digest,prepare_token,dispatch_token,request_digest,journal_rowid,preimage_digest,proof_digest,verified_at)
        VALUES (?,?,?,?,?,?,?,?,${now}) RETURNING proof_digest`).bind(request.operationToken,request.grantDigest,request.prepareToken,
        request.dispatchToken,request.requestDigest,ledger.ledger_journal_rowid,preimage,sealed).first();
    } catch { /* A lost acknowledgement permits only the exact original proof readback. */ }
    const stored=await loadProof(db,book,key);
    return stored?.detail_proof_digest===sealed&&await verifyReleaseCRecurringDetailLedgerProof(book,request,stored)&&stable()?
      {outcome:'C_RECURRING_DETAIL_LEDGER_VERIFIED',...receipt(stored)} as const:reconcile;
  } catch { return reconcile; }
}
