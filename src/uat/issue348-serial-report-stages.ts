import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {captureContinuousReportInputs} from '../sheets/report-cutover-controller';
import {executeContinuousReportCutover,planReportCutover,type ReportInput} from '../sheets/report-cutover-executor';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {cutoverStartIntegrity,parseUatCutoverTabs,type UatCutoverEnv} from './issue348-serial-cutover-config';
import {readVerifiedUatViews,uatViewReceiptIntegrity,verifiedUatViewArgs,verifiedUatViewReceiptSql} from './issue348-serial-views';

export interface UatReportStagesEnv extends UatCutoverEnv {
  ISSUE348_UAT_REPORT_STAGES_ENABLED?:string;
}

type Stage=ReportInput['stage'];
type Action='probe'|'apply'|'read';
type ReportApproval={expires_at:string;isolation_evidence_sha256:string;expected_manifest_sha256:string};
type Pause={stamp:string;identity:string};
const reportPath=/^\/workbook-cutover\/report\/(DAILY_J|REPORTS)\/(probe|apply|read)$/;
const sha=/^[a-f0-9]{64}$/;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const stageIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND
 ((tbl_name='issue348_uat_report_stage_approvals' AND name IN ('issue348_uat_report_stage_approval_insert',
   'issue348_uat_report_stage_approval_revoke','issue348_uat_report_stage_approval_no_delete')) OR
  (tbl_name='issue348_uat_report_stages' AND name IN ('issue348_uat_report_stage_insert',
   'issue348_uat_report_stage_no_update','issue348_uat_report_stage_no_delete'))))=6`;
const approvedAdmission=`JOIN issue348_uat_report_stage_approvals g ON g.worker_version=u.worker_version
 AND g.claim_token=u.claim_token AND g.stage=u.stage AND g.isolation_evidence_sha256=u.isolation_evidence_sha256`;

export function parseUatReportStagePath(path:string){
  const parts=reportPath.exec(path);
  return parts?{stage:parts[1] as Stage,action:parts[2] as Action}:null;
}

async function attemptSnapshot(context:{db:D1Database;book:string;binding:string;claim:string;stage:Stage},expected?:string){
  const {db,book,binding,claim,stage}=context;
  const row=await db.prepare(`SELECT a.state,a.cell_count AS verifiedCells,a.manifest_json AS manifest,a.manifest_digest AS digest
   FROM issue348_uat_report_stages u ${approvedAdmission}
   JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=g.binding_sha256
   JOIN continuous_report_cutover_attempts a ON a.spreadsheet_id=? AND a.stage=u.stage AND a.operation_token=u.claim_token
     AND a.manifest_digest=g.expected_manifest_sha256 AND a.state IN ('IN_FLIGHT','VERIFIED')
   WHERE b.binding_sha256=? AND u.claim_token=? AND u.stage=? AND a.manifest_digest=COALESCE(?,a.manifest_digest)
     AND ${stageIntegrity} AND ${uatViewReceiptIntegrity}`)
    .bind(book,binding,claim,stage,expected??null).first<{state:'IN_FLIGHT'|'VERIFIED';verifiedCells:number;manifest:string;digest:string}>();
  if(!row||!Number.isSafeInteger(row.verifiedCells)||row.verifiedCells<1||row.verifiedCells>1000)return null;
  const exact=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(row.manifest))),
    part=>part.toString(16).padStart(2,'0')).join('');
  return exact===row.digest?{state:row.state,cellCount:row.verifiedCells,digest:row.digest}:null;
}

export async function controlUatReportStage({stage,action}:{stage:Stage;action:Action},env:UatReportStagesEnv,request:Request,binding:string){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,database=env.ISSUE348_UAT_D1_ID;
  const claim=request.headers.get('x-uat-cutover-operation')??'',expected=request.headers.get('x-uat-manifest-sha256')??'';
  const version=env.CF_VERSION_METADATA?.id;
  const conflict=(error:string)=>({status:409,body:{error}});
  const result=(state:'MATCHED'|'VERIFIED'|'IN_FLIGHT',manifestSha256:string,cellCount:number)=>({status:200,
    body:{stage,state,manifestSha256,cellCount,workerVersion:version}});
  if(!pilotUuid.test(claim)||((action!=='probe'||expected)&&!sha.test(expected)))return {status:400,body:{error:'REPORT_STAGE_INPUT_INVALID'}};
  if(!version||!pilotUuid.test(version)||request.headers.get('x-uat-worker-version')!==version)return conflict('WORKER_VERSION_MISMATCH');
  if(!book||!/^[A-Za-z0-9_-]{20,128}$/.test(book)||!database||!pilotUuid.test(database)||
    await serialUatDigest([serialUatNamespace,database,book])!==binding)return conflict('BINDING_CONFLICT');
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===database&&
    env.CF_VERSION_METADATA?.id===version;
  const context={db,book,binding,claim,stage};
  if(action==='read'){
    const snapshot=await attemptSnapshot(context,expected);
    return snapshot&&stable()?result(snapshot.state,expected,snapshot.cellCount):conflict('REPORT_STAGE_UNVERIFIED');
  }

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  const scope=()=>stable()&&env.ISSUE348_UAT_REPORT_STAGES_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!scope())return conflict('REPORT_STAGE_NOT_READY');
  const views=await readVerifiedUatViews(db,binding,book,claim);
  if(!views||!scope())return conflict('REPORT_STAGE_NOT_READY');
  const daily=stage==='REPORTS'?await attemptSnapshot({...context,stage:'DAILY_J'}):null;
  if(stage==='REPORTS'&&daily?.state!=='VERIFIED')return conflict('REPORT_STAGE_NOT_READY');
  const requireDaily=daily?`AND EXISTS(SELECT 1 FROM issue348_uat_report_stages u ${approvedAdmission}
   JOIN continuous_report_cutover_attempts a ON a.stage=u.stage AND a.spreadsheet_id=o.spreadsheet_id
     AND a.operation_token=u.claim_token AND a.manifest_digest=g.expected_manifest_sha256
   WHERE u.stage='DAILY_J' AND u.claim_token=o.operation_token AND g.binding_sha256=b.binding_sha256
     AND a.state='VERIFIED' AND a.manifest_digest=?)`:'';
  const base=`SELECT c.notice_stamp AS stamp,c.notice_identity AS identity FROM continuous_cutover_operator o
   JOIN stable_workbook_claims c ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=o.operation_token AND c.state='HELD'
   JOIN issue348_uat_cutover_starts s ON s.operation_token=o.operation_token AND s.held_at IS NOT NULL
    AND s.notice_stamp=c.notice_stamp AND s.notice_identity=c.notice_identity
   JOIN issue348_uat_cutover_start_approvals p ON p.operation_token=s.operation_token AND p.worker_version=s.worker_version
    AND p.isolation_evidence_sha256=s.isolation_evidence_sha256
   JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=p.binding_sha256
   WHERE b.binding_sha256=? AND o.spreadsheet_id=? AND o.operation_token=? AND o.origin='NEW' AND p.notice_sheet_id=?
    AND NOT EXISTS(SELECT 1 FROM continuous_daily_cutovers d WHERE d.spreadsheet_id=o.spreadsheet_id)
    AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
    AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
    AND EXISTS(SELECT 1 FROM (${verifiedUatViewReceiptSql}) WHERE digest=? AND manifest=?)
    AND ${cutoverStartIntegrity} AND ${stageIntegrity} AND ${uatViewReceiptIntegrity} ${requireDaily}`;
  const idle=`${base} AND o.state='HELD' AND NOT EXISTS(SELECT 1 FROM continuous_report_cutover_attempts a
    WHERE a.spreadsheet_id=o.spreadsheet_id AND a.stage=?)`;
  const readyArgs=[binding,book,claim,ids.legacyDailyId,...verifiedUatViewArgs(binding,book,claim),views.digest,views.manifest,
    ...(daily?[daily.digest]:[]),stage];
  const pause=await db.prepare(idle).bind(...readyArgs).first<Pause>();
  if(!pause||!scope())return conflict('REPORT_STAGE_NOT_READY');

  const writerDigest=await serialUatDigest([serialUatNamespace,'report-stage-writer',writer]);
  const active=`SELECT expires_at,isolation_evidence_sha256,expected_manifest_sha256 FROM issue348_uat_report_stage_approvals
   WHERE worker_version=? AND claim_token=? AND stage=? AND binding_sha256=? AND writer_sha256=?
    AND revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<expires_at`;
  const grantKey=[version,claim,stage,binding,writerDigest];
  const choices=await db.prepare(active).bind(...grantKey).all<ReportApproval>();
  const approval=choices.success&&choices.results?.length===1?choices.results[0]:null;
  if(!approval||!scope()||(expected&&approval.expected_manifest_sha256!==expected))return conflict('REPORT_STAGE_NOT_READY');
  const approved=`WITH active AS (${active}) SELECT 1 FROM active WHERE (SELECT count(*) FROM active)=1
    AND isolation_evidence_sha256=? AND expected_manifest_sha256=? AND expires_at=?`;
  const approvedArgs=[...grantKey,approval.isolation_evidence_sha256,approval.expected_manifest_sha256,approval.expires_at];
  const idleGuard=`EXISTS(SELECT 1 FROM (${idle}) WHERE stamp=? AND identity=?)`;
  const qualifiedArgs=[...readyArgs,pause.stamp,pause.identity];
  const pending=`${base} AND o.state=? AND EXISTS(SELECT 1 FROM issue348_uat_report_stages u
   JOIN continuous_report_cutover_attempts a ON a.spreadsheet_id=o.spreadsheet_id AND a.operation_token=u.claim_token
     AND a.stage=u.stage AND a.manifest_digest=? AND a.state='IN_FLIGHT'
   WHERE u.stage=o.state AND u.claim_token=o.operation_token AND u.worker_version=? AND u.isolation_evidence_sha256=?)`;
  const pendingGuard=`EXISTS(SELECT 1 FROM (${pending}) WHERE stamp=? AND identity=?)`;
  const pendingArgs=[...readyArgs,approval.expected_manifest_sha256,version,approval.isolation_evidence_sha256,pause.stamp,pause.identity];
  const allow=`EXISTS(${approved})`;
  const authorize=async()=>scope()&&(await db.prepare(`SELECT 1 AS ok WHERE ${allow} AND (${idleGuard} OR ${pendingGuard})`)
    .bind(...approvedArgs,...qualifiedArgs,...pendingArgs).first<{ok:number}>())?.ok===1&&scope();
  if(!await authorize())return conflict('REPORT_STAGE_NOT_READY');

  const sheets={DB:db,GOOGLE_SPREADSHEET_ID:book,GOOGLE_SERVICE_ACCOUNT_EMAIL:writer,GOOGLE_PRIVATE_KEY_BASE64:key,
    APP_ENV:'uat',RUNTIME_MODE:'shadow',STABLE_PHASE1_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'true',
    STABLE_SHEETS_PACING_ENABLED:'true',CONTINUOUS_REPORT_CUTOVER_ENABLED:'true',SHEET_EXPENSE_DAILY:'รายวัน',
    SHEET_EXPENSE_RAW:'V52_EXPENSE_RAW',SHEET_PURCHASE_DETAILS:'รายละเอียดการซื้อ',CONTINUOUS_DAILY_SHEET:'รายวันต่อเนื่อง_แบบร่าง',
    CONTINUOUS_DAILY_SHEET_ID:String(ids.dailyId),CONTINUOUS_RAW_SHEET:'RAW',CONTINUOUS_RAW_SHEET_ID:String(ids.rawId),
    CONTINUOUS_DETAIL_SHEET:'DETAIL',CONTINUOUS_DETAIL_SHEET_ID:String(ids.detailId),
    CONTINUOUS_RAW_VIEW_ID:String(ids.rawViewId),CONTINUOUS_DETAIL_VIEW_ID:String(ids.detailViewId)} as Parameters<typeof captureContinuousReportInputs>[0];
  const budget=new ReviewRequestBudget(36,'invocation');
  const policy={kind:'continuous-expense' as const,budget,authorizeRead:authorize};
  const notice=()=>stableNoticeStyleFingerprint(sheets,pause.identity,'พักแก้ไฟล์',pause.stamp,budget,true,ids.legacyDailyId,authorize);
  const initial=await notice();
  if(!initial||!await authorize())return conflict('REPORT_STAGE_NOT_READY');
  const verifyPause=async()=>await notice()===initial&&await authorize();
  const input=await captureContinuousReportInputs(sheets,stage,policy);
  const plan=await planReportCutover(input);
  if(plan.digest!==approval.expected_manifest_sha256||!await verifyPause())return conflict('REPORT_STAGE_MANIFEST_UNVERIFIED');
  if(action==='probe')return result('MATCHED',plan.digest,plan.changes.length);

  const check=(predicate:string,args:(string|number)[])=>db.prepare(`SELECT CASE WHEN ${allow} AND ${predicate}
    THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...approvedArgs,...args);
  const step=(from:string,to:string)=>db.prepare(`UPDATE continuous_cutover_operator SET state=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE spreadsheet_id=? AND operation_token=? AND state=?`).bind(to,book,claim,from);
  const record=db.prepare(`INSERT INTO issue348_uat_report_stages(claim_token,stage,worker_version,isolation_evidence_sha256,created_at)
    VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(claim,stage,version,approval.isolation_evidence_sha256);
  const finished=await executeContinuousReportCutover(sheets,claim,input,{expectedManifestSha256:plan.digest,policy,verifyPause,
    intentGuard:check(idleGuard,qualifiedArgs),beforeIntent:[step('HELD',stage),db.prepare(requireChange),record],
    verifiedGuard:check(pendingGuard,pendingArgs),afterVerification:[step(stage,'HELD'),db.prepare(requireChange)]});
  const observed=await attemptSnapshot(context,plan.digest);
  return stable()&&observed?.state==='VERIFIED'&&observed.cellCount===finished.verifiedCells?
    result('VERIFIED',plan.digest,observed.cellCount):{status:503,body:{error:'REPORT_STAGE_UNVERIFIED'}};
}
