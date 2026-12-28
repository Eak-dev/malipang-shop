import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { authenticateCarrierLedgerSnapshot, type PreparedAbsentDetailCarrier } from './atomic-expense-ledger-auth';
import { decodeLedgerCarrier } from './atomic-expense-ledger-template';
import { indexCarrierLedgerSnapshot, resolveCarrierLedgerTarget } from './atomic-expense-ledger-writer';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import type { PublicationBatchSnapshot } from './publication-batch-snapshot';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { protectedBDailySpend } from './release-b-daily-proof';
import { releaseCRawAdmissionEvidenceColumns } from './release-c-raw-admission';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { releaseRawLedgerPostimagePlan, verifyRawLedgerPostimage, type ReleaseBRawProviderScope } from './release-b-raw-postimage';
import { proveReleaseCDailyPhysical } from './release-c-daily-proof';
import { releaseCRawLedgerRequestDigest } from './release-c-raw-ledger';
import { verifyReleaseCRawPauseEvidence, type ReleaseCRawPauseEvidence } from './release-c-raw-pause';
import { ReviewRequestBudget } from './review-request-budget';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCRawProofSource } from './stable-expense-source';

type ProofEnv=Env&{ISSUE348_ROUND_C_RAW_PROOF_ENABLED?:string};
export type ReleaseCRawProofSelection={
  roundId:string;cJobId:string;pauseDigest:string;operationToken:string;leaseToken:string;prepareToken:string;
  dispatchToken:string;requestDigest:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCRawProofSelection;
type Scope=Omit<ReleaseBRawProviderScope,'expense_id'|'source_revision'|'source_digest'|'pause_stamp'>&{
  round_id:string;spreadsheet_id:string;c_job_id:string;c_expense_id:string;c_epoch_id:string;
  c_source_revision:number;c_source_digest:string;proof_digest:string;preimage_digest:string;c_ready_digest:string;
  raw_receipt_digest:string;raw_pause_digest:string;raw_operation_token:string;raw_lease_token:string;raw_pause_stamp:string;
  raw_pacing_admitted_ms:number;raw_pacing_total_admissions:number;ledger_journal_rowid:number;
  ledger_prepare_token:string;ledger_dispatch_token:string;ledger_request_digest:string;
  raw_proof_grant_digest:string;raw_proof_worker:string;raw_proof_reader:string;raw_proof_fence:string;
};
export type ReleaseCRawProofEvidence=Scope&{
  raw_proof_digest:string;raw_preimage_digest:string;raw_proof_verified_at:string;ledger_state:'VERIFIED';
};

const paused='พักแก้ไฟล์';
const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_integrity)';
const hash=(values:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);
const scopeKey=`a.round_id=? AND a.c_job_id=? AND a.raw_pause_digest=? AND a.raw_operation_token=? AND a.raw_lease_token=?
  AND a.ledger_prepare_token=? AND a.ledger_dispatch_token=? AND a.ledger_request_digest=? AND a.raw_proof_grant_digest=? AND a.raw_proof_fence=?`;
const authority=`FROM serial_pilot_release_c_raw_proof_authority a WHERE a.spreadsheet_id=? AND a.raw_proof_worker=? AND a.raw_proof_reader=?
  AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=? AND a.daily_sheet_id=? AND a.daily_sheet_name=?
  AND a.raw_sheet_id=? AND a.raw_sheet_name=? AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND ${scopeKey} AND ${integrity}`;
const witness=`AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.c_ready_digest=? AND a.raw_receipt_digest=?
  AND a.raw_pause_stamp=? AND a.proof_digest=? AND a.preimage_digest=? AND a.raw_pacing_admitted_ms=? AND a.raw_pacing_total_admissions=?
  AND a.ledger_journal_rowid=? AND a.grid_digest=? AND a.ledger_before_digest=? AND a.ledger_payload_digest=?`;

// Build a shallow authority from sealed identities. The 0106 trigger itself
// checks the physical source and journal: embedding the live view here exceeds
// D1's expression-depth limit when the proof is recorded.
export const protectedCRawProofLineage=`SELECT 1 AS ok FROM serial_pilot_release_c_after_b_adoptions adoption
  JOIN serial_pilot_release_c_daily_ready_results cursor ON cursor.round_id=adoption.round_id AND cursor.next_stage='EXPENSE_RAW'
  JOIN serial_pilot_release_c_daily_ready_grants observed ON observed.grant_digest=cursor.observation_grant_digest
    AND observed.round_id=adoption.round_id AND observed.adoption_digest=adoption.adoption_digest
    AND observed.lease_token=adoption.lease_token AND observed.mode='OBSERVE'
  JOIN serial_pilot_release_c_raw_admissions admission ON admission.round_id=adoption.round_id
  JOIN serial_pilot_release_c_raw_grants admitted ON admitted.grant_digest=admission.grant_digest AND admitted.round_id=admission.round_id
    AND admitted.ready_digest=cursor.ready_digest AND admitted.c_job_id=adoption.c_job_id
  JOIN serial_pilot_release_c_raw_pause_results pause ON pause.round_id=admission.round_id
  JOIN serial_pilot_release_c_raw_pause_attempts intent ON intent.round_id=pause.round_id AND intent.attempt_token=pause.attempt_token
  JOIN serial_pilot_release_c_raw_pause_grants sender ON sender.grant_digest=intent.grant_digest AND sender.round_id=admission.round_id
    AND sender.mode='DISPATCH' AND sender.raw_operation_token=admission.operation_token AND sender.raw_lease_token=admission.lease_token
    AND sender.raw_receipt_digest=admission.receipt_digest
  JOIN serial_pilot_release_c_raw_pause_grants observer ON observer.grant_digest=pause.observation_grant_digest
    AND observer.round_id=admission.round_id AND observer.mode='OBSERVE' AND observer.observer_attempt_token=intent.attempt_token
    AND observer.raw_operation_token=admission.operation_token AND observer.raw_lease_token=admission.lease_token
    AND observer.raw_receipt_digest=admission.receipt_digest
  JOIN serial_pilot_release_c_raw_ledger_preparations raw ON raw.round_id=admission.round_id
    AND raw.raw_operation_token=admission.operation_token AND raw.raw_lease_token=admission.lease_token
  JOIN serial_pilot_release_c_raw_ledger_grants writer ON writer.grant_digest=raw.grant_digest AND writer.round_id=raw.round_id
    AND writer.operation_token=raw.raw_operation_token AND writer.lease_token=raw.raw_lease_token
    AND writer.raw_receipt_digest=admission.receipt_digest AND writer.pause_digest=pause.pause_digest
  JOIN serial_pilot_release_c_raw_ledger_spends spent ON spent.round_id=raw.round_id AND spent.prepare_token=raw.prepare_token
    AND spent.request_digest=raw.request_digest AND raw.prepared_at<=spent.started_at AND spent.started_at<writer.expires_at
    AND (writer.revoked_at IS NULL OR spent.started_at<=writer.revoked_at)
  WHERE adoption.round_id=? AND adoption.c_job_id=? AND pause.pause_digest=? AND admission.operation_token=? AND admission.lease_token=?
    AND raw.prepare_token=? AND spent.dispatch_token=? AND spent.request_digest=? AND writer.external_fence_digest=?
    AND writer.external_fence_digest=observer.external_fence_digest AND writer.external_fence_digest=sender.external_fence_digest
    AND writer.external_fence_digest=admitted.external_fence_digest AND writer.external_fence_digest=observed.external_fence_digest
    AND (adoption.park_bridge_digest IS NOT NULL OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
      WHERE b.round_id=adoption.round_id AND ${protectedBDailySpend}))`;
export const protectedCRawProofRetired=`AND (writer.revoked_at<=${now} OR writer.expires_at<=${now})`;
const productionScope=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
const postingMonth="strftime('%Y-%m','now','+7 hours')";

// Keep the digest inputs and all four physical sheet pins for the late DAILY and RAW checks.
const pauseColumns=releaseCRawAdmissionEvidenceColumns('a').split(',')
  .filter(column=>column!=='a.raw_grant_expires_at'&&column!=='a.raw_grant_revoked_at').concat([
    'a.notice_sheet_name','a.daily_sheet_name','a.raw_sheet_id','a.raw_sheet_name','a.detail_sheet_id','a.detail_sheet_name',
    'a.raw_pause_attempt_token','a.raw_pause_dispatch_token','a.raw_pause_stamp','a.raw_pause_request_body','a.raw_pause_request_digest',
    'a.raw_pause_dispatch_grant_digest','a.raw_pause_dispatch_fence','a.raw_pause_observer_grant_digest','a.raw_pause_observer_fence',
    'a.raw_pause_digest','a.raw_pause_verified_at',
  ]).join(',');

function selectionKey(request:Selection) {
  const {roundId,cJobId,pauseDigest,operationToken,leaseToken,prepareToken,dispatchToken,requestDigest,grantDigest,externalFenceDigest}=request;
  if(![roundId,operationToken,leaseToken,prepareToken,dispatchToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![pauseDigest,requestDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value)))return null;
  return [roundId,cJobId,pauseDigest,operationToken,leaseToken,prepareToken,dispatchToken,requestDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseCRawProofReaderDigest(email:string) {
  return hash(['MP348_RELEASE_C_RAW_PROOF_READER_V1',email]);
}

function positiveDigest(book:string,request:Selection,p:Scope,preimage:string) {
  return hash(['MP348_RELEASE_C_RAW_PROOF_V1',book,...selectionKey(request)!,p.raw_proof_worker,p.raw_proof_reader,p.raw_receipt_digest,
    p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.c_ready_digest,p.proof_digest,p.preimage_digest,p.raw_pause_stamp,
    p.origin_notice_identity,p.notice_style_digest,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,
    p.raw_sheet_id,p.ledger_target_row,p.ledger_before_rows,p.ledger_write_mode,p.ledger_marker,p.ledger_reservation_marker,
    p.grid_digest,p.ledger_before_digest,p.ledger_payload_digest,preimage]);
}

/** Authenticate the immutable proof and the original 0105 request bytes. */
export async function verifyReleaseCRawProofEvidence(book:string,request:Selection,p:ReleaseCRawProofEvidence) {
  return !!selectionKey(request)&&book===p.spreadsheet_id&&p.round_id===request.roundId&&p.c_job_id===request.cJobId&&
    p.raw_pause_digest===request.pauseDigest&&p.raw_operation_token===request.operationToken&&p.raw_lease_token===request.leaseToken&&
    p.ledger_prepare_token===request.prepareToken&&p.ledger_dispatch_token===request.dispatchToken&&p.ledger_request_digest===request.requestDigest&&
    p.raw_proof_grant_digest===request.grantDigest&&p.raw_proof_fence===request.externalFenceDigest&&p.ledger_state==='VERIFIED'&&
    pilotUuid.test(p.raw_proof_worker)&&digest.test(p.raw_proof_reader)&&digest.test(p.raw_preimage_digest)&&
    await releaseCRawLedgerRequestDigest(book,p,p.request_body)===request.requestDigest&&
    await positiveDigest(book,request,p,p.raw_preimage_digest)===p.raw_proof_digest;
}

export function verifyStoredReleaseCRawProof(book:string,p:ReleaseCRawProofEvidence) {
  return verifyReleaseCRawProofEvidence(book,{roundId:p.round_id,cJobId:p.c_job_id,operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,
    pauseDigest:p.raw_pause_digest,prepareToken:p.ledger_prepare_token,dispatchToken:p.ledger_dispatch_token,
    requestDigest:p.ledger_request_digest,grantDigest:p.raw_proof_grant_digest,externalFenceDigest:p.raw_proof_fence},p);
}

export async function loadReleaseCRawProofPause(db:D1Database,book:string,p:Scope,historical=false) {
  const relation=historical?'serial_pilot_release_c_raw_pause_positive':'serial_pilot_release_c_raw_pause_attached';
  const parent=await db.prepare(`SELECT ${pauseColumns} FROM ${relation} a WHERE a.spreadsheet_id=? AND a.round_id=?
    AND a.c_job_id=? AND a.raw_pause_digest=? AND a.raw_operation_token=? AND a.raw_lease_token=?
    AND a.raw_receipt_digest=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.raw_pause_stamp=? AND a.preimage_digest=?
    AND ${integrity}`).bind(book,p.round_id,p.c_job_id,p.raw_pause_digest,p.raw_operation_token,p.raw_lease_token,
      p.raw_receipt_digest,p.c_source_revision,p.c_source_digest,p.raw_pause_stamp,p.preimage_digest).first<ReleaseCRawPauseEvidence>();
  return parent&&await verifyReleaseCRawPauseEvidence(book,{roundId:p.round_id,cJobId:p.c_job_id,rawReceiptDigest:p.raw_receipt_digest,
    operationToken:p.raw_operation_token,leaseToken:p.raw_lease_token,grantDigest:parent.raw_pause_observer_grant_digest,
    externalFenceDigest:parent.raw_pause_observer_fence},parent)?parent:null;
}

type DetailPostimageExpectation={completedPrefix:number;pendingItemId?:string;preparedAbsent?:PreparedAbsentDetailCarrier};

/** Prove the same C DAILY and RAW request against one late grouped read under the caller's physical notice authority. */
export async function proveReleaseCRawPhysical(sheets:Env,job:SheetsSyncJob,p:Scope,parent:ReleaseCRawPauseEvidence,
  source:Parameters<typeof proveReleaseCDailyPhysical>[3],target:Parameters<typeof proveReleaseCDailyPhysical>[4],
  provider:Parameters<typeof proveReleaseCDailyPhysical>[5],notice:{status:string;stamp:string},detailItemIds?:readonly string[],
  retainVerifiedSnapshot?:(snapshot:PublicationBatchSnapshot)=>void,detailPostimage?:DetailPostimageExpectation) {
  const {GOOGLE_SPREADSHEET_ID:book}=sheets,{stable}=provider;
  const scope={...p,expense_id:p.c_expense_id,source_revision:p.c_source_revision,source_digest:p.c_source_digest,pause_stamp:p.raw_pause_stamp};
  const plan=releaseRawLedgerPostimagePlan(scope,source);
  if(plan.body!==p.request_body||await releaseCRawLedgerRequestDigest(book,p,plan.body)!==p.ledger_request_digest)return null;
  const captured:{snapshot?:PublicationBatchSnapshot}={};
  let observedRaw:string|undefined;
  const planned=planStableExpenseProjections(source),record=planned.record;
  const candidateItems=detailItemIds&&new Set(detailItemIds);
  const completed=detailPostimage?.completedPrefix??0,pending=detailPostimage?.pendingItemId;
  const preparedAbsent=detailPostimage?.preparedAbsent;
  if(preparedAbsent&&(pending||!detailItemIds?.[completed]||
    preparedAbsent.entityId!==`${job.entityKey}|${detailItemIds[completed]}`))return null;
  if(!Number.isInteger(completed)||completed<0||(completed>0||pending)&&
    (!detailItemIds||completed>detailItemIds.length||pending&&detailItemIds[completed]!==pending||
      JSON.stringify(planned.details.map(item=>item.itemId))!==JSON.stringify(detailItemIds)))return null;
  const positive=detailItemIds?.slice(0,completed+(pending?1:0))??[];
  const positiveIds=new Set(positive);
  const byItem=new Map(planned.details.map(item=>[item.itemId,item.values]));
  const image=await proveReleaseCDailyPhysical(sheets,job,parent,source,target,provider,
    {...notice,verifyNoticeBeforeFinalPostimage:true,...(positive.length?{verifyGroupedReports:true}:{}),retainRawSnapshot:snapshot=>{captured.snapshot=snapshot;},
      verifyRawPostimage:{
        ...(candidateItems?{captureDetailLedger:true as const}:{}),
        report:{expenseId:job.entityKey,transactionDate:record.transactionDate,amountSatang:Number(source.expense.amount_satang),
          wallet:record.sourceWallet,category:record.category,canonicalRawDescription:record.description.trim(),
          itemIds:positive,
          ...(positive.length?{requireUniqueItemIdsAcrossView:true as const}:{}),
          ...(detailItemIds?{absentItemIds:detailItemIds.filter(item=>!positiveIds.has(item))}:{})},
        verifySnapshot:snapshot=>{
          const index=snapshot.specs.findIndex(spec=>spec.sheetId===p.raw_sheet_id),spec=snapshot.specs[index];
          const view=snapshot.specs.findIndex(spec=>spec.sheetName==='V52_EXPENSE_RAW_ALL');
          if(spec?.rows!==plan.rowCount||spec.columns!==26||view<0||
            snapshot.formula[index]?.[plan.coordinates.row-1]?.[25]!==plan.payload||
            snapshot.effective[index]?.[plan.coordinates.row-1]?.[25]!==plan.payload)return false;
          const readings=[snapshot.formula[index],snapshot.effective[index],snapshot.formula[view],snapshot.effective[view]];
          if(candidateItems){
            const detail=snapshot.specs.findIndex(tab=>tab.sheetId===p.detail_sheet_id),grid=snapshot.specs[detail];
            if(!grid)return false;
            const formula=snapshot.formula[detail]!,effective=snapshot.effective[detail]!;
            const indexed=indexCarrierLedgerSnapshot({formula,effective},grid.rows,grid.columns,'DETAIL');
            if(positive.some(itemId=>!indexed.find({projection:'DETAIL',expenseId:job.entityKey,itemId,confirmedVersion:1,
              status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values:byItem.get(itemId)!})))return false;
            if(formula.slice(1).some(row=>{
              const carrier=decodeLedgerCarrier(row[25]);
              return !!carrier&&(carrier.expenseId===job.entityKey||candidateItems.has(carrier.itemId))&&
                !(carrier.expenseId===job.entityKey&&positiveIds.has(carrier.itemId));
            }))return false;
            readings.push(formula,effective);
          }
          const observed=JSON.stringify(readings);
          if(observedRaw===undefined)observedRaw=observed;
          return observed===observedRaw;
        },
      }});
  const snapshot=captured.snapshot;
  if(!snapshot||image!==p.preimage_digest||!stable())return null;
  const index=snapshot.specs.findIndex(spec=>spec.sheetId===p.raw_sheet_id);
  const preimage=await verifyRawLedgerPostimage(sheets,scope,p.raw_operation_token,
    {formula:snapshot.formula[index]!,effective:snapshot.effective[index]!},plan);
  if(!preimage||!stable())return null;
  if(candidateItems&&!pending){
    const index=snapshot.specs.findIndex(tab=>tab.sheetId===p.detail_sheet_id);
    await authenticateCarrierLedgerSnapshot(sheets,{formula:snapshot.formula[index]!,effective:snapshot.effective[index]!},
      snapshot.specs[index]!.rows,'DETAIL',p.detail_sheet_name,p.detail_sheet_id,preparedAbsent);
  }
  if(!stable())return null;
  retainVerifiedSnapshot?.(snapshot);
  return preimage;
}

function receipt(p:ReleaseCRawProofEvidence) {
  return {successorJobId:p.c_job_id,proofDigest:p.raw_proof_digest,verifiedAt:p.raw_proof_verified_at};
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>) {
  return db.prepare(`SELECT a.* FROM serial_pilot_release_c_raw_proof_positive a WHERE a.spreadsheet_id=? AND ${scopeKey}
    AND ${integrity}`).bind(book,...key).first<ReleaseCRawProofEvidence>();
}

/** D1-only lookup remains readable after the observer or Worker changes. */
export async function readReleaseCRawProof(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env,production=productionScope(env);
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true'&&productionScope(env)===production;
  if(!book||!key||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key);
    if(production&&(!p||!(await db.prepare(protectedCRawProofLineage).bind(...key.slice(0,-2),request.externalFenceDigest)
      .first<{ok:number}>())?.ok||!await loadReleaseCRawProofPause(db,book,p,true)))return reconcile;
    return p&&await verifyReleaseCRawProofEvidence(book,request,p)&&stable()?
      {outcome:'C_RAW_PROOF_HISTORY',...receipt(p)} as const:reconcile;
  } catch {
    return reconcile;
  }
}

/** The independent grant requires physical writer exclusion for the full readback. */
export async function observeReleaseCRawProof(env:ProofEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email))return reconcile;
    const production=productionScope(env),profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_RAW_PROOF_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const captured=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&
      env.ISSUE348_ROUND_C_RAW_PROOF_ENABLED==='true'&&productionScope(env)===production;
    const [,,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCRawProofReaderDigest(email);
    const pins=[book,version,reader,...physical,...key];
    const originArgs=[...key.slice(0,-2),request.externalFenceDigest];
    const lineage=protectedCRawProofLineage+' '+protectedCRawProofRetired;
    if(production&&!(await db.prepare(lineage).bind(...originArgs).first<{ok:number}>())?.ok)return reconcile;
    const p=await db.prepare(`SELECT a.*,(SELECT expires_at FROM serial_pilot_release_c_raw_proof_grants
      WHERE grant_digest=a.raw_proof_grant_digest) AS grant_expires_at ${authority}`).bind(...pins)
      .first<Scope&{posting_month:string;grant_expires_at:string}>();
    if(!p||!captured())return reconcile;
    const deadline=Date.parse(p.grant_expires_at);
    const stable=()=>{
      const at=Date.now();
      return captured()&&(!production||at<deadline&&new Date(at+7*3600000).toISOString().slice(0,7)===p.posting_month);
    };
    if(!stable()||await releaseCRawLedgerRequestDigest(book,p,p.request_body)!==request.requestDigest)return reconcile;
    const parent=await loadReleaseCRawProofPause(db,book,p);
    if(!parent||production&&[parent.raw_fence,parent.raw_pause_dispatch_fence,parent.raw_pause_observer_fence,
      parent.c_ready_dispatch_fence,parent.c_ready_observer_fence].some(value=>value!==request.externalFenceDigest)||!stable())return reconcile;
    const target=await assertContinuousDailyActivated(sheets),raw=resolveCarrierLedgerTarget(sheets,'EXPENSE_RAW');
    if(target?.sheetId!==p.daily_sheet_id||target.sheet!==p.daily_sheet_name||p.notice_sheet_name!=='รายวัน'||
      raw.sheetId!==p.raw_sheet_id||raw.sheet!==p.raw_sheet_name||!stable())return reconcile;
    const args=[...pins,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.c_ready_digest,p.raw_receipt_digest,p.raw_pause_stamp,
      p.proof_digest,p.preimage_digest,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,p.ledger_journal_rowid,p.grid_digest,
      p.ledger_before_digest,p.ledger_payload_digest];
    const authorize=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${authority} ${witness}`).bind(...args).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseCRawProofSource(sheets,job,p.raw_operation_token,{...request,worker:version,reader});
    const source=await readSource();
    if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!stable())return reconcile;
    const budget=new ReviewRequestBudget(34,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const preimage=await proveReleaseCRawPhysical(sheets,job,p,parent,source,target,{budget,oauth,stable,readSource,authorize},
      {status:paused,stamp:p.raw_pause_stamp});
    if(!preimage)return reconcile;
    const expected=await positiveDigest(book,request,p,preimage);
    oauth.tokenFor(sheets);
    if(!stable())return reconcile;
    try {
      const insert=db.prepare(`INSERT INTO serial_pilot_release_c_raw_proofs
        (round_id,grant_digest,prepare_token,dispatch_token,request_digest,journal_rowid,preimage_digest,proof_digest,verified_at)
        VALUES (?,?,?,?,?,?,?,?,${now}) RETURNING proof_digest`)
        .bind(request.roundId,request.grantDigest,request.prepareToken,request.dispatchToken,request.requestDigest,
          p.ledger_journal_rowid,preimage,expected);
      if(production){
        const prior=db.prepare(`SELECT CASE WHEN EXISTS(${lineage}) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`)
          .bind(...originArgs);
        const current=db.prepare(`WITH scope AS MATERIALIZED (SELECT 1 ${authority} ${witness} AND a.posting_month=${postingMonth})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM scope) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...args);
        if(!stable())return reconcile;
        await db.batch([prior,current,insert]);
      }else await insert.first();
    } catch { /* Only the same verified receipt can resolve an uncertain D1 reply. */ }
    const stored=await loadHistory(db,book,key);
    return stored?.raw_proof_digest===expected&&await verifyReleaseCRawProofEvidence(book,request,stored)&&captured()?
      {outcome:'C_RAW_VERIFIED',stage:'EXPENSE_RAW',...receipt(stored)} as const:reconcile;
  } catch {
    return reconcile;
  }
}
