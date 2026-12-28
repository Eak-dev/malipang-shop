import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { insertContinuousDailyRowRequests } from './append-daily-template';
import { verifyCarrierLedgerSnapshot } from './atomic-expense-ledger-writer';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { verifyContinuousReportRows, type ReportExpectation } from './continuous-report-health';
import { proveDailyProviderPostimage } from './exact-daily-provider-proof';
import { createGoogleOAuthLease, type GoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { publicationSnapshotRange, type PublicationBatchSnapshot } from './publication-batch-snapshot';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { protectedBDailySpend } from './release-b-daily-proof';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { verifyReleaseCExecutionEvidence, type ReleaseCExecutionEvidence } from './release-c-execution-evidence';
import { releaseCDailyRequestDigest } from './release-c-daily-provider';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { stableExpensePreimageDigest } from './stable-expense-preimage';
import { readReleaseCDailyProofSource, type StableExpenseSource } from './stable-expense-source';

type ProofEnv=Env&{ ISSUE348_ROUND_C_DAILY_PROOF_ENABLED?:string };
export type ReleaseCDailyProofSelection={
  roundId:string;cJobId:string;adoptionDigest:string;leaseToken:string;dispatchToken:string;requestDigest:string;
  grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCDailyProofSelection;
type ProofScope=ReleaseCExecutionEvidence&{
  round_id:string;posting_month:string;c_expense_id:string;c_trace_id:string;notice_sheet_id:number;notice_sheet_name:string;
  daily_sheet_id:number;daily_sheet_name:string;raw_sheet_id:number;raw_sheet_name:string;detail_sheet_id:number;detail_sheet_name:string;
  marker:string;target_row:number;before_rows:number;before_columns:number;blank_tail:0|1;before_digest:string;payload_digest:string;
  request_body:string;request_digest:string;prepare_token:string;dispatch_token:string;daily_grant_digest:string;daily_fence:string;
  journal_rowid:number;journal_state:string;proof_grant_digest:string;proof_worker:string;proof_reader:string;proof_fence:string;
};
export type ReleaseCDailyProofEvidence=ProofScope&{preimage_digest:string;proof_digest:string;verified_at:string};

const reconcile={outcome:'RECONCILE'} as const;
const pause='พักแก้ไฟล์';
const digest=/^[a-f0-9]{64}$/;
const readerEmail=/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_integrity)';
const proofKey=`a.round_id=? AND a.c_job_id=? AND a.adoption_digest=? AND a.lease_token=? AND a.dispatch_token=?
  AND a.request_digest=? AND a.proof_grant_digest=? AND a.proof_fence=?`;
const live=`FROM serial_pilot_release_c_daily_proof_authority a WHERE a.spreadsheet_id=?
  AND a.proof_worker=? AND a.proof_reader=? AND a.c_expense_id=? AND a.c_trace_id=? AND a.notice_sheet_name=?
  AND a.daily_sheet_id=? AND a.daily_sheet_name=? AND a.raw_sheet_id=? AND a.raw_sheet_name=?
  AND a.detail_sheet_id=? AND a.detail_sheet_name=? AND ${proofKey} AND ${integrity}`;
const witness=`AND a.c_claim_token=? AND a.c_epoch_id=? AND a.c_source_revision=? AND a.c_source_digest=? AND a.pause_digest=?
  AND a.c_pause_stamp=? AND a.origin_notice_identity=? AND a.notice_style_digest=? AND a.journal_rowid=? AND a.prepare_token=?
  AND a.pacing_admitted_ms=? AND a.pacing_total_admissions=?`;
const protectedOrigin=`SELECT 1 AS ok FROM serial_pilot_release_c_after_b_adoptions adoption
  JOIN serial_pilot_release_c_after_b_adoption_grants origin ON origin.grant_digest=adoption.grant_digest
    AND origin.round_id=adoption.round_id AND origin.external_fence_digest=?
  JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=adoption.round_id AND d.adoption_digest=adoption.adoption_digest
    AND d.lease_token=adoption.lease_token AND d.c_claim_token=adoption.c_claim_token
  JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=d.round_id AND s.prepare_token=d.prepare_token
    AND s.request_digest=d.request_digest
  JOIN serial_pilot_release_c_daily_grants writer ON writer.grant_digest=d.grant_digest AND writer.round_id=d.round_id
    AND writer.adoption_digest=d.adoption_digest AND writer.lease_token=d.lease_token AND writer.external_fence_digest=?
  WHERE adoption.round_id=? AND adoption.c_job_id=? AND adoption.adoption_digest=? AND adoption.lease_token=?
    AND s.dispatch_token=? AND s.request_digest=?
    AND (adoption.park_bridge_digest IS NOT NULL OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches b
      WHERE b.round_id=adoption.round_id AND ${protectedBDailySpend}))`;
const writerInactive=`AND (writer.revoked_at<=${now} OR writer.expires_at<=${now})`;
const requireProtectedOrigin=`SELECT CASE WHEN EXISTS(${protectedOrigin} ${writerInactive})
  THEN 1 ELSE json_extract('invalid-json','$') END AS ok`;
function productionOriginArgs(request:Selection) {
  return [request.externalFenceDigest,request.externalFenceDigest,request.roundId,request.cJobId,request.adoptionDigest,request.leaseToken,
    request.dispatchToken,request.requestDigest];
}
function productionProof(env:Env) {
  return env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
}
type SheetMeta=PublicationBatchSnapshot['metadata'][number];
const hash=(data:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(data)).buffer);

function selectionKey(request:Selection) {
  const {roundId,cJobId,adoptionDigest,leaseToken,dispatchToken,requestDigest,grantDigest,externalFenceDigest}=request;
  if(![roundId,leaseToken,dispatchToken].every(value=>pilotUuid.test(value))||!isPilotJobId(cJobId,false)||
    ![adoptionDigest,requestDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,cJobId,adoptionDigest,leaseToken,dispatchToken,requestDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseCDailyProofReaderDigest(email:string) {
  return hash(['MP348_RELEASE_C_DAILY_READER_V1',email]);
}

function originalSend(p:ProofScope) {
  return {roundId:p.round_id,cJobId:p.c_job_id,adoptionDigest:p.adoption_digest,leaseToken:p.lease_token,
    grantDigest:p.daily_grant_digest,externalFenceDigest:p.daily_fence};
}

function positiveDigest(book:string,request:Selection,p:ProofScope,image:string) {
  return hash(['MP348_RELEASE_C_DAILY_PROOF_V1',book,...selectionKey(request)!,p.proof_worker,p.proof_reader,p.c_claim_token,p.c_epoch_id,
    p.c_source_revision,p.c_source_digest,p.pause_digest,p.c_pause_stamp,p.origin_notice_identity,p.notice_style_digest,
    p.pacing_admitted_ms,p.pacing_total_admissions,p.daily_sheet_id,p.marker,p.target_row,p.before_rows,p.before_columns,p.blank_tail,
    p.before_digest,p.payload_digest,p.prepare_token,image]);
}

/** Verify a sealed observation and the original provider request without a live writer. */
export async function verifyReleaseCDailyProofEvidence(book:string,request:Selection,p:ReleaseCDailyProofEvidence) {
  return !!selectionKey(request)&&p.spreadsheet_id===book&&p.round_id===request.roundId&&p.c_job_id===request.cJobId&&
    p.adoption_digest===request.adoptionDigest&&p.lease_token===request.leaseToken&&p.dispatch_token===request.dispatchToken&&
    p.request_digest===request.requestDigest&&p.proof_grant_digest===request.grantDigest&&p.proof_fence===request.externalFenceDigest&&
    p.journal_state==='VERIFIED'&&pilotUuid.test(p.proof_worker)&&digest.test(p.proof_reader)&&digest.test(p.preimage_digest)&&
    await releaseCDailyRequestDigest(book,originalSend(p),p,p.request_body)===p.request_digest&&
    await positiveDigest(book,request,p,p.preimage_digest)===p.proof_digest;
}

function receipt(p:ReleaseCDailyProofEvidence) {
  return {outcome:'C_DAILY_VERIFIED',successorJobId:p.c_job_id,proofDigest:p.proof_digest,verifiedAt:p.verified_at} as const;
}

function loadHistory(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>) {
  return db.prepare(`SELECT a.* FROM serial_pilot_release_c_daily_proof_positive a WHERE a.spreadsheet_id=? AND ${proofKey}
    AND ${integrity}`).bind(book,...key).first<ReleaseCDailyProofEvidence>();
}

/** An authenticated D1-only history lookup conveys no provider or lease authority. */
export async function readReleaseCDailyProof(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try {
    const p=await loadHistory(db,book,key);
    if(productionProof(env)&&!(await db.prepare(protectedOrigin)
      .bind(...productionOriginArgs(request)).first<{ok:number}>())?.ok)return reconcile;
    return p&&await verifyReleaseCDailyProofEvidence(book,request,p)&&stable()?receipt(p):reconcile;
  } catch {
    return reconcile;
  }
}

/** Positive-only provider reads under an independently reviewed writer exclusion. */
export async function observeReleaseCDailyProof(env:ProofEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!readerEmail.test(email)||job.kind!=='SHEETS_SYNC')return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_C_DAILY_PROOF_ENABLED!=='true')return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound)return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&
      env.ISSUE348_ROUND_C_DAILY_PROOF_ENABLED==='true';
    const [,worker,,...physical]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseCDailyProofReaderDigest(email);
    const pins=[book,worker,reader,...physical,...key];
    const p=await db.prepare(`SELECT a.* ${live}`).bind(...pins).first<ProofScope>();
    if(!p||!stable())return reconcile;
    const production=productionProof(env),originArgs=productionOriginArgs(request);
    const lineage=()=>db.prepare(protectedOrigin).bind(...originArgs).first<{ok:number}>();
    const grant=production?await db.prepare(`SELECT expires_at FROM serial_pilot_release_c_daily_proof_grants
      WHERE grant_digest=? AND round_id=? AND dispatch_token=? AND request_digest=? AND revoked_at IS NULL`)
      .bind(request.grantDigest,request.roundId,request.dispatchToken,request.requestDigest).first<{expires_at:string}>():null;
    const deadline=grant?Date.parse(grant.expires_at):NaN;
    // A settled 0100 spend can be observed after the original C lease clock ends.
    const active=()=>{
      const clock=Date.now();
      return stable()&&(!production||(clock<deadline&&new Date(clock+7*60*60*1000).toISOString().slice(0,7)===p.posting_month));
    };
    if(!active()||(production&&!(await db.prepare(`${protectedOrigin} ${writerInactive}`)
      .bind(...originArgs).first<{ok:number}>())?.ok)||!active())return reconcile;
    const target=await assertContinuousDailyActivated(sheets);
    if(target?.sheetId!==p.daily_sheet_id||target.sheet!==p.daily_sheet_name||p.notice_sheet_name!=='รายวัน'||!active())return reconcile;

    if(!await verifyReleaseCExecutionEvidence(db,book,p)||!active())return reconcile;
    const readSource=()=>readReleaseCDailyProofSource(sheets,job,p.c_claim_token,{...request,worker:version,reader});
    const source=await readSource();
    if(!source||source.revision!==p.c_source_revision||source.digest!==p.c_source_digest||!active())return reconcile;

    const args=[...pins,p.c_claim_token,p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.pause_digest,p.c_pause_stamp,
      p.origin_notice_identity,p.notice_style_digest,p.journal_rowid,p.prepare_token,p.pacing_admitted_ms,p.pacing_total_admissions];
    const authorize=async()=>active()&&(await db.prepare(`SELECT 1 AS ok ${live} ${witness}`)
      .bind(...args).first<{ok:number}>())?.ok===1&&active();
    const budget=new ReviewRequestBudget(32,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const image=await proveReleaseCDailyPhysical(sheets,job,p,source,target,{budget,oauth,authorize,stable:active,readSource},
      {status:pause,stamp:p.c_pause_stamp});
    if(!image||!active())return reconcile;
    const seal=await positiveDigest(book,request,p,image);
    oauth.tokenFor(sheets);
    if(!active())return reconcile;

    try {
      const insert=db.prepare(`INSERT INTO serial_pilot_release_c_daily_proofs
        (round_id,grant_digest,dispatch_token,request_digest,journal_rowid,preimage_digest,proof_digest,verified_at)
        VALUES (?,?,?,?,?,?,?,${now}) RETURNING proof_digest`)
        .bind(p.round_id,request.grantDigest,p.dispatch_token,p.request_digest,p.journal_rowid,image,seal);
      if(production){
        const exact=db.prepare(`WITH live_witness AS MATERIALIZED (SELECT 1 ${live} ${witness})
          SELECT CASE WHEN EXISTS(SELECT 1 FROM live_witness) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...args);
        await db.batch([db.prepare(requireProtectedOrigin).bind(...originArgs),exact,insert]);
      }else await insert.first();
    } catch { /* Only the exact applied receipt resolves a lost acknowledgement. */ }
    const applied=await loadHistory(db,book,key);
    if(production&&!(await lineage())?.ok)return reconcile;
    return applied?.proof_digest===seal&&await verifyReleaseCDailyProofEvidence(book,request,applied)&&stable()?receipt(applied):reconcile;
  } catch {
    return reconcile;
  }
}

type PhysicalAuthority={
  budget:ReviewRequestBudget;oauth:GoogleOAuthLease;authorize:()=>Promise<boolean>;stable:()=>boolean;
  readSource:()=>Promise<StableExpenseSource|null>;
};

/** Re-prove the original DAILY business mutation under the caller's current notice authority. */
export async function proveReleaseCDailyPhysical(sheets:Env,job:SheetsSyncJob,p:ProofScope,source:StableExpenseSource,
  target:{sheet:string;sheetId:number},authority:PhysicalAuthority,
  notice:{status:string;stamp:string;verifyNoticeBeforeFinalPostimage?:true;verifyRawAbsence?:true;
    retainRawSnapshot?:(snapshot:PublicationBatchSnapshot)=>void;verifyGroupedReports?:true;
    verifyRawPostimage?:{report:ReportExpectation;verifySnapshot:(snapshot:PublicationBatchSnapshot)=>boolean;captureDetailLedger?:true}}) {
  const {budget,oauth,authorize,stable,readSource}=authority,book=sheets.GOOGLE_SPREADSHEET_ID;
  const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:authorize,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
  const tabPins=[[p.notice_sheet_id,p.notice_sheet_name],[p.daily_sheet_id,p.daily_sheet_name],
    [p.raw_sheet_id,p.raw_sheet_name],[p.detail_sheet_id,p.detail_sheet_name]] as const;
  let originalTabs:SheetMeta[]|undefined;
  const verifyMetadata=(all:SheetMeta[])=>{
    const same=tabPins.map(([id,title])=>all.filter(tab=>tab.sheetId===id||tab.title===title));
    if(same.some((tabs,i)=>tabs.length!==1||tabs[0]?.sheetId!==tabPins[i]![0]||tabs[0]?.title!==tabPins[i]![1]))return false;
    const tabs=same.map(rows=>rows[0]!);
    if(tabs.slice(2).some(tab=>tab.rowCount<2||tab.rowCount>5000||tab.columnCount!==26))return false;
    if(originalTabs)return JSON.stringify(tabs)===JSON.stringify(originalTabs);
    originalTabs=tabs;
    return true;
  };
  const verifyNotice=async()=>{
    if(!originalTabs)return false;
    return await stableNoticeStyleFingerprint(sheets,p.origin_notice_identity,notice.status,notice.stamp,budget,true,p.notice_sheet_id,
      authorize,oauth,originalTabs.map(tab=>({sheetId:tab.sheetId,title:tab.title,rows:tab.rowCount,columns:tab.columnCount,
        ledger:tab.sheetId===p.raw_sheet_id||tab.sheetId===p.detail_sheet_id})))===p.notice_style_digest&&stable();
  };
  const rawReport=notice.verifyRawPostimage;
  const rawView='V52_EXPENSE_RAW_ALL',detailView='V52_PURCHASE_DETAIL_ALL',cleanView='97_EXPENSE_CLEAN';
  const reportColumns=new Map([[rawView,1],...(rawReport?[[detailView,2],[cleanView,8]] as const:[])]);
  const rawViewMatches=(snapshot:PublicationBatchSnapshot)=>{
    const displayed=(name:string)=>{
      const i=snapshot.specs.findIndex(spec=>spec.sheetName===name),sheet=snapshot.specs[i];
      if(!sheet||snapshot.metadata.filter(tab=>tab.title===name||tab.sheetId===sheet.sheetId).length!==1)return undefined;
      return snapshot.effective[i];
    };
    const rawIds=displayed(rawView),hits=rawIds?.slice(1).filter(row=>typeof row[0]==='string'&&row[0].trim()===job.entityKey)??[];
    if(rawIds?.[0]?.[0]!=='Expense_ID')return false;
    if(!rawReport)return hits.length===0;
    const detailIds=displayed(detailView),clean=displayed(cleanView);
    return hits.length===1&&hits[0]?.[0]===job.entityKey&&!!clean&&detailIds?.[0]?.[0]==='Purchase_Item_ID'&&
      (!notice.verifyGroupedReports||detailIds[0]?.[1]==='Expense_ID')&&
      verifyContinuousReportRows({rawIds,detailIds,clean},rawReport.report)==='OK'&&rawReport.verifySnapshot(snapshot);
  };
  const captureCombinedRaw=!!(notice.retainRawSnapshot||rawReport);
  const verifySnapshot=(snapshot:PublicationBatchSnapshot)=>verifyMetadata(snapshot.metadata)&&
    (['FORMULA','EFFECTIVE'] as const).every(render=>{
      const [pair]=publicationSnapshotRange(snapshot,p.notice_sheet_id,1,1,2,3,render);
      return pair?.[0]===notice.status&&pair[1]===notice.stamp;
    })&&(!rawAbsence||rawAbsence(snapshot))&&(!captureCombinedRaw||rawViewMatches(snapshot));
  const rawAbsence=notice.verifyRawAbsence?(snapshot:PublicationBatchSnapshot)=>{
    const index=snapshot.specs.findIndex(spec=>spec.sheetId===p.raw_sheet_id);
    const spec=snapshot.specs[index];
    if(!spec)return false;
    return verifyCarrierLedgerSnapshot({formula:snapshot.formula[index]!,effective:snapshot.effective[index]!},spec.rows,spec.columns,
      'EXPENSE_RAW',{projection:'EXPENSE_RAW',expenseId:job.entityKey,itemId:'',confirmedVersion:job.entityVersion,status:'CONFIRMED',
        cancelVersion:null,cancelledAt:'',values:planStableExpenseProjections(source).raw})===0;
  }:undefined;
  const verifyRequest=async(payload:string,growth:number)=>{
    if(growth!==1&&!(growth===2&&p.blank_tail===1))return false;
    const body=JSON.stringify({requests:insertContinuousDailyRowRequests(p.daily_sheet_id,p.target_row,p.before_rows,payload,undefined,p.blank_tail===1)});
    return body===p.request_body&&await releaseCDailyRequestDigest(book,originalSend(p),p,body)===p.request_digest;
  };
  const evidence={...p,sheet_id:p.daily_sheet_id,sheet_name:p.daily_sheet_name,source_version:1,source_digest:p.c_source_digest,
    operation_token:p.c_claim_token,notice_stamp:p.c_pause_stamp,notice_identity:p.origin_notice_identity,projection_state:p.journal_state};
  const proof=await proveDailyProviderPostimage(sheets,job,p.c_claim_token,evidence,source,target,policy,stable,readSource,
    verifyNotice,'either',()=>{},false,undefined,{legacySheetId:p.notice_sheet_id,verifyRequest,verifyMetadata,verifySnapshot,
      ...(notice.verifyGroupedReports?{verifyGroupedReports:true}:{}),recheckPostimageAfterReports:true,...(notice.verifyNoticeBeforeFinalPostimage?{verifyNoticeBeforeFinalPostimage:true}:{}),
      ...(rawAbsence||rawReport?{
        extraSnapshotSpecs:tabs=>tabs.filter(tab=>tab.sheetId===p.raw_sheet_id||
          rawReport?.captureDetailLedger&&tab.sheetId===p.detail_sheet_id||captureCombinedRaw&&reportColumns.has(tab.title))
          .map(tab=>{
            const endColumn=reportColumns.get(tab.title);
            return {sheetId:tab.sheetId,sheetName:tab.title,rows:tab.rowCount,columns:tab.columnCount,
              ...(endColumn===undefined?{}:{endColumn})};
          }),
        reportExpectation:rawReport?.report??{expenseId:job.entityKey,absentFromRaw:true},
      }:{}),...(notice.retainRawSnapshot?{retainFinalSnapshot:notice.retainRawSnapshot}:{})});
  const row=proof?.snapshot.formula[p.target_row-1];
  return row&&stable()?stableExpensePreimageDigest(row,p.before_columns):null;
}
