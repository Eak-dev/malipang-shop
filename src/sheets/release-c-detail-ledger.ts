import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import type { CarrierLedgerRow } from './atomic-expense-ledger-template';
import { resolveCarrierLedgerTarget } from './atomic-expense-ledger-writer';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { planInstalledReportFormulas, verifyInstalledReportFormulaSnapshot, type FormulaGroup } from './continuous-report-health';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { capturePublicationBatchSnapshot, type PublicationBatchSnapshot, type PublicationSnapshotSpec } from './publication-batch-snapshot';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { loadReleaseCDetailReady } from './release-c-detail-admission';
import { verifyReleaseCDetailPauseEvidence, type ReleaseCDetailPauseEvidence } from './release-c-detail-pause';
import { loadReleaseCRawProofPause, proveReleaseCRawPhysical } from './release-c-raw-proof';
import { ReviewRequestBudget } from './review-request-budget';
import { planScopedLedgerConfirmation, type ScopedLedgerGrid } from './scoped-ledger-preparation';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCDetailLedgerSource } from './stable-expense-source';

type DetailEnv=Env&{ISSUE348_ROUND_C_DETAIL_LEDGER_ENABLED?:string};
export type ReleaseCDetailLedgerSelection={
  roundId:string;cJobId:string;receiptDigest:string;planDigest:string;pauseDigest:string;operationToken:string;leaseToken:string;
  stageIndex:number;itemId:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCDetailLedgerSelection;
type Scope=Pick<ReleaseCDetailPauseEvidence,'c_source_revision'|'c_source_digest'|'c_epoch_id'|'ready_digest'|'raw_proof_digest'|
  'raw_ready_status'|'raw_ready_stamp'|'detail_pause_stamp'|'admitted_at'|'pacing_total_admissions'|'plan_json'|'incident_fingerprint'>;
type RequestPins=Pick<ReleaseCDetailPauseEvidence,'round_id'|'c_job_id'|'receipt_digest'|'plan_digest'|'detail_pause_digest'|
  'c_source_revision'|'c_source_digest'|'raw_proof_digest'|'operation_token'|'lease_token'|'stage_index'|'first_item_id'> & {detail_sheet_id:number};
type History=RequestPins&{request_body:string;ledger_request_digest:string;ledger_dispatch_token:string|null};

const reconcile={outcome:'RECONCILE'} as const;
const projection='DETAIL';
const paused='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)';
const scopeKey=`a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.detail_pause_digest=?
  AND a.operation_token=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=?`;
const authority=`FROM serial_pilot_release_c_detail_ledger_authority a WHERE a.spreadsheet_id=? AND a.ledger_worker=? AND a.ledger_writer=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=?
  AND ${scopeKey} AND a.ledger_grant_digest=? AND a.ledger_fence=? AND ${integrity}`;
const witness=`AND a.incident_fingerprint=? AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=?
  AND a.ready_digest=? AND a.raw_proof_digest=? AND a.detail_pause_stamp=? AND a.admitted_at=? AND a.pacing_total_admissions=? AND a.plan_json=?`;
const fresh='a.ledger_prepare_token IS NULL';
const prepared=`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_prepared_rows d WHERE d.operation_token=a.operation_token
  AND d.grant_digest=a.ledger_grant_digest AND d.prepare_token=? AND d.request_digest=? AND d.ledger_state='IN_FLIGHT')`;
const unspent='NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_spends s WHERE s.operation_token=a.operation_token)';
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_spends s WHERE s.operation_token=a.operation_token
  AND s.prepare_token=? AND s.request_digest=? AND s.dispatch_token=?)`;

function selectionKey(request:Selection) {
  const {roundId,cJobId,receiptDigest,planDigest,pauseDigest,operationToken,leaseToken,stageIndex,itemId,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![receiptDigest,planDigest,pauseDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))||
    stageIndex!==1||!/^item_[A-Za-z0-9_-]{1,128}$/.test(itemId))return null;
  return [roundId,cJobId,receiptDigest,planDigest,pauseDigest,operationToken,leaseToken,stageIndex,itemId,grantDigest,externalFenceDigest] as const;
}

export function releaseCDetailLedgerWriterDigest(email:string) {
  return hash(['MP348_RELEASE_C_DETAIL_LEDGER_WRITER_V1',email]);
}

export function releaseCDetailLedgerRequestDigest(book:string,p:RequestPins,body:string) {
  return hash(['MP348_C_DETAIL_LEDGER_POST_V1',book,p.round_id,p.c_job_id,p.receipt_digest,p.plan_digest,p.detail_pause_digest,
    p.c_source_revision,p.c_source_digest,p.raw_proof_digest,p.operation_token,p.lease_token,p.stage_index,p.first_item_id,
    p.detail_sheet_id,':batchUpdate',body]);
}

/** Inspect the original durable intent without conferring a writer capability. */
export async function readReleaseCDetailLedger(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const row=await db.prepare(`SELECT a.round_id,a.c_job_id,a.receipt_digest,a.plan_digest,a.detail_pause_digest,a.c_source_revision,
      a.c_source_digest,a.raw_proof_digest,a.operation_token,a.lease_token,a.stage_index,a.first_item_id,
      a.detail_sheet_id,a.request_body,a.ledger_request_digest,s.dispatch_token AS ledger_dispatch_token
      FROM serial_pilot_release_c_detail_ledger_retained a
      LEFT JOIN serial_pilot_release_c_detail_ledger_spends s ON s.operation_token=a.operation_token AND s.prepare_token=a.ledger_prepare_token
        AND s.request_digest=a.ledger_request_digest AND s.started_at>=a.ledger_prepared_at AND s.started_at<a.ledger_grant_expires_at
        AND (a.ledger_grant_revoked_at IS NULL OR s.started_at<=a.ledger_grant_revoked_at)
      WHERE a.spreadsheet_id=? AND ${scopeKey} AND a.ledger_grant_digest=? AND a.ledger_fence=? AND ${integrity}`)
      .bind(book,...key).first<History>();
    return row&&await releaseCDetailLedgerRequestDigest(book,row,row.request_body)===row.ledger_request_digest&&stable()?
      {outcome:'C_DETAIL_LEDGER_HISTORY',requestDigest:row.ledger_request_digest,
        evidence:row.ledger_dispatch_token?'DISPATCH_RECORDED':'PREPARED'} as const:reconcile;
  } catch {
    return reconcile;
  }
}

function detailGrid(snapshot:PublicationBatchSnapshot,sheetId:number,legacyTitle:string) {
  const i=snapshot.specs.findIndex(spec=>spec.sheetId===sheetId);
  const grid=snapshot.specs[i],legacy=snapshot.metadata.filter(tab=>tab.title===legacyTitle);
  const combined=snapshot.specs.find(spec=>spec.sheetName==='V52_PURCHASE_DETAIL_ALL');
  if(!grid||legacy.length!==1||!combined)throw Error('C_DETAIL_LEDGER_GRID');
  return {rows:grid.rows,formula:snapshot.formula[i]!,effective:snapshot.effective[i]!,
    canAppend:combined.rows>=legacy[0]!.rowCount+grid.rows} satisfies ScopedLedgerGrid;
}

function reportSpecs(existing:readonly PublicationSnapshotSpec[],groups:readonly FormulaGroup[]) {
  const missing=groups.filter(g=>!existing.some(spec=>spec.sheetId===g.sheet.sheetId&&
    (spec.startRow??1)<=g.minRow&&(spec.endRow??spec.rows)>=g.maxRow&&
    (spec.startColumn??1)<=g.minColumn&&(spec.endColumn??spec.columns)>=g.maxColumn));
  return missing.map(g=>({sheetId:g.sheet.sheetId,sheetName:g.sheet.title,rows:g.sheet.rowCount,columns:g.sheet.columnCount,
    startRow:g.minRow,endRow:g.maxRow,startColumn:g.minColumn,endColumn:g.maxColumn}));
}

/** Only the invocation with a privately acknowledged spend may send the original request. */
export async function dispatchReleaseCDetailLedger(env:DetailEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_DETAIL_LEDGER_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.ISSUE348_ROUND_C_DETAIL_LEDGER_ENABLED==='true';
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,writer=await releaseCDetailLedgerWriterDigest(email);
    const pins=[book,version,writer,...physical,...key];
    const scope=await db.prepare(`SELECT a.c_source_revision,a.c_source_digest,a.c_epoch_id,a.ready_digest,a.raw_proof_digest,
      a.raw_ready_status,a.raw_ready_stamp,a.detail_pause_stamp,a.admitted_at,a.pacing_total_admissions,a.plan_json,a.incident_fingerprint
      ${authority} AND ${fresh}`).bind(...pins).first<Scope>();
    if(!scope||!stable())return reconcile;
    const pause=await db.prepare(`SELECT a.* FROM serial_pilot_release_c_detail_pause_attached a WHERE a.spreadsheet_id=? AND ${scopeKey}
      AND a.c_source_revision=? AND a.c_source_digest=? AND a.detail_pause_stamp=? AND a.admitted_at=? AND ${integrity}`)
      .bind(book,...key.slice(0,9),scope.c_source_revision,scope.c_source_digest,scope.detail_pause_stamp,scope.admitted_at)
      .first<ReleaseCDetailPauseEvidence>();
    if(!pause||!stable())return reconcile;
    const ready=await loadReleaseCDetailReady(db,book,{roundId:pause.round_id,cJobId:pause.c_job_id,readyDigest:pause.ready_digest,
      rawOperationToken:pause.raw_operation_token,rawLeaseToken:pause.raw_lease_token});
    if(!ready||!await verifyReleaseCDetailPauseEvidence(book,{...request,grantDigest:pause.detail_pause_observer_grant_digest,
      externalFenceDigest:pause.detail_pause_observer_fence},pause,ready)||!stable())return reconcile;
    const parent=await loadReleaseCRawProofPause(db,book,ready,true);
    const daily=await assertContinuousDailyActivated(sheets),raw=resolveCarrierLedgerTarget(sheets,'EXPENSE_RAW');
    const detail=resolveCarrierLedgerTarget(sheets,projection);
    if(!parent||daily?.sheetId!==ready.daily_sheet_id||daily.sheet!==ready.daily_sheet_name||ready.notice_sheet_name!=='รายวัน'||
      raw.sheetId!==ready.raw_sheet_id||raw.sheet!==ready.raw_sheet_name||detail.sheetId!==ready.detail_sheet_id||
      detail.sheet!==ready.detail_sheet_name||!stable())return reconcile;
    const args=[...pins,scope.incident_fingerprint,scope.c_epoch_id,scope.c_source_revision,scope.c_source_digest,scope.ready_digest,
      scope.raw_proof_digest,scope.detail_pause_stamp,scope.admitted_at,scope.pacing_total_admissions,scope.plan_json];
    const allow=async(predicate:string,values:string[])=>stable()&&
      (await db.prepare(`SELECT 1 AS ok ${authority} ${witness} AND ${predicate}`).bind(...args,...values).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseCDetailLedgerSource(sheets,job,request.operationToken,{...request,worker:version,writer});
    const source=await readSource();
    if(!source||source.revision!==scope.c_source_revision||source.digest!==scope.c_source_digest||!stable())return reconcile;
    const details=planStableExpenseProjections(source).details,ordered=details.map(item=>item.itemId),item=details[0];
    if(item?.itemId!==request.itemId||JSON.stringify(ordered)!==scope.plan_json)return reconcile;

    const budget=new ReviewRequestBudget(36,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const captured:{snapshot?:PublicationBatchSnapshot}={};
    const image=await proveReleaseCRawPhysical(sheets,job,ready,parent,source,daily,{budget,oauth,stable,readSource,
      authorize:()=>allow(fresh,[])},{status:paused,stamp:scope.detail_pause_stamp},ordered,snapshot=>{captured.snapshot=snapshot;});
    const before=captured.snapshot;
    if(!before||image!==ready.raw_preimage_digest||!stable())return reconcile;
    const legacyTitle=sheets.SHEET_PURCHASE_DETAILS||'รายละเอียดการซื้อ';
    const grid=detailGrid(before,detail.sheetId,legacyTitle);
    const base:CarrierLedgerRow={projection,expenseId:job.entityKey,itemId:item.itemId,confirmedVersion:1,status:'CONFIRMED',
      cancelVersion:null,cancelledAt:'',values:item.values};
    const nonce=crypto.randomUUID().replaceAll('-',''),plan=await planScopedLedgerConfirmation(grid,detail.sheetId,base,nonce);
    const reportGroups=await planInstalledReportFormulas(sheets,before.metadata);
    const specs=[...before.specs,...reportSpecs(before.specs,reportGroups)];
    const count=before.specs.length,beforeDigest=await hash([before.metadata,before.formula,before.effective]);
    if(!stable()||!budget.reserveMutation())return reconcile;
    try {
      const token=crypto.randomUUID(),p={...pause,detail_sheet_id:detail.sheetId};
      const requestDigest=await releaseCDetailLedgerRequestDigest(book,p,plan.requestBody);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      const saved=await db.prepare(`INSERT INTO serial_pilot_release_c_detail_ledger_preparations
        (operation_token,round_id,grant_digest,prepare_token,spreadsheet_id,c_expense_id,c_source_digest,detail_sheet_id,detail_sheet_name,
         lease_token,stage_index,item_id,nonce,reservation_marker,marker,target_row,before_rows,write_mode,
         before_digest,grid_digest,payload_digest,request_body,request_digest,prepared_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${now}) RETURNING prepare_token,request_body,grid_digest,target_row`)
        .bind(request.operationToken,request.roundId,request.grantDigest,token,book,ready.c_expense_id,scope.c_source_digest,detail.sheetId,
          detail.sheet,request.leaseToken,request.stageIndex,request.itemId,nonce,plan.reservationMarker,plan.marker,plan.coordinates.row,
          grid.rows,plan.coordinates.mode,plan.beforeDigest,plan.gridDigest,plan.payloadDigest,plan.requestBody,requestDigest)
        .first<{prepare_token:string;request_body:string;grid_digest:string;target_row:number}>();
      if(saved?.prepare_token!==token||saved.request_body!==plan.requestBody||saved.grid_digest!==plan.gridDigest||
        saved.target_row!==plan.coordinates.row||!stable())return reconcile;
      const oneUse=()=>allow(`${prepared} AND ${unspent}`,[token,requestDigest]);
      await batchUpdateSpreadsheetWithReply(sheets,[plan.request],async()=>{
        const targetIds=[ready.notice_sheet_id,ready.daily_sheet_id,ready.raw_sheet_id,ready.detail_sheet_id,...reportGroups.map(g=>g.sheet.sheetId)];
        const targets=before.metadata.filter(tab=>targetIds.includes(tab.sheetId)||tab.title===legacyTitle||
          tab.title==='V52_PURCHASE_DETAIL_ALL').map(tab=>({sheetId:tab.sheetId,title:tab.title,rows:tab.rowCount,columns:tab.columnCount,
            ledger:tab.sheetId===ready.raw_sheet_id||tab.sheetId===ready.detail_sheet_id}));
        if(await stableNoticeStyleFingerprint(sheets,ready.origin_notice_identity,paused,scope.detail_pause_stamp,budget,true,
          ready.notice_sheet_id,oneUse,oauth,targets)!==ready.notice_style_digest||!stable())throw Error('C_DETAIL_LEDGER_PAUSE_DRIFT');
        const last=await capturePublicationBatchSnapshot(sheets,specs,budget,oauth,oneUse);
        if(await hash([last.metadata,last.formula.slice(0,count),last.effective.slice(0,count)])!==beforeDigest||!stable())
          throw Error('C_DETAIL_LEDGER_GRID_DRIFT');
        await verifyInstalledReportFormulaSnapshot(reportGroups,last);
        const checked=await planScopedLedgerConfirmation(detailGrid(last,detail.sheetId,legacyTitle),detail.sheetId,base,nonce);
        if(checked.requestBody!==saved.request_body||checked.beforeDigest!==plan.beforeDigest||checked.gridDigest!==saved.grid_digest||
          await releaseCDetailLedgerRequestDigest(book,p,checked.requestBody)!==requestDigest||!stable())throw Error('C_DETAIL_LEDGER_REQUEST_DRIFT');
        oauth.tokenFor(sheets);
        const dispatch=crypto.randomUUID();
        const consumed=await db.prepare(`INSERT INTO serial_pilot_release_c_detail_ledger_spends
          (operation_token,prepare_token,dispatch_token,request_digest,started_at)
          VALUES (?,?,?,?,${now}) RETURNING dispatch_token`).bind(request.operationToken,token,dispatch,requestDigest).first<{dispatch_token:string}>();
        if(consumed?.dispatch_token!==dispatch||!stable()||
          !await allow(`${prepared} AND ${spent}`,[token,requestDigest,token,requestDigest,dispatch]))throw Error('C_DETAIL_LEDGER_SPEND');
        oauth.tokenFor(sheets);
      },budget,oauth);
      return reconcile;
    } finally {
      budget.releaseMutation();
    }
  } catch {
    return reconcile;
  }
}
