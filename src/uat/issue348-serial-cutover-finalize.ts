import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {releaseContinuousCutoverNotice} from '../admin/continuous-cutover-notice';
import {verifyInstalledReports} from '../admin/continuous-cutover-operator';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {continuousDailyCutoverIntegrity,continuousDailyCutoverStatements,continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {cutoverStartIntegrity,parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';
import {readUatReportStageReceipt,uatApprovedReportAdmission,uatReportStageIntegrity} from './issue348-serial-report-stages';
import {readVerifiedUatViews,uatViewReceiptIntegrity,verifiedUatViewArgs,verifiedUatViewReceiptSql} from './issue348-serial-views';

export interface UatFinalizeEnv extends UatCutoverEnv {
  ISSUE348_UAT_FINALIZE_ENABLED?:string;
}

type Stage='ACTIVATE'|'RELEASE';
type Action='apply'|'read';
type State='ACTIVE'|'RELEASED'|'IN_FLIGHT';
type Pause={stamp:string;identity:string;revision:number};
type FinalApproval={expires_at:string;isolation_evidence_sha256:string};
const path=/^\/workbook-cutover\/finalize\/(ACTIVATE|RELEASE)\/(apply|read)$/;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const finalGuard=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND
 ((tbl_name='issue348_uat_cutover_final_approvals' AND name IN ('issue348_uat_cutover_final_grant_insert',
  'issue348_uat_cutover_final_grant_revoke','issue348_uat_cutover_final_grant_no_delete')) OR
  (tbl_name='issue348_uat_cutover_finalizations' AND name IN ('issue348_uat_cutover_finalization_insert',
  'issue348_uat_cutover_finalization_no_update','issue348_uat_cutover_finalization_no_delete')) OR
  (tbl_name='continuous_cutover_operator' AND name IN ('continuous_operator_insert','continuous_operator_update',
  'continuous_operator_no_delete','continuous_operator_no_replace')) OR
  (tbl_name='continuous_cutover_notice_release' AND name IN ('continuous_notice_insert','continuous_notice_transition',
  'continuous_notice_no_delete','continuous_notice_no_replace'))))=14
  AND ${cutoverStartIntegrity} AND ${uatViewReceiptIntegrity} AND ${uatReportStageIntegrity}
  AND ${continuousReportCutoverIntegrity} AND ${continuousDailyCutoverIntegrity}`;
const finalAdmission=`JOIN issue348_uat_cutover_final_approvals g ON g.worker_version=f.worker_version
  AND g.claim_token=f.claim_token AND g.action=f.action AND g.isolation_evidence_sha256=f.isolation_evidence_sha256`;
const retainedPause=`JOIN issue348_uat_cutover_starts s ON s.operation_token=o.operation_token AND s.held_at IS NOT NULL
  JOIN issue348_uat_cutover_start_approvals p ON p.operation_token=s.operation_token AND p.worker_version=s.worker_version
    AND p.isolation_evidence_sha256=s.isolation_evidence_sha256
  JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=p.binding_sha256`;

export function parseUatFinalizePath(requestPath:string){
  const match=path.exec(requestPath);
  return match?{stage:match[1] as Stage,action:match[2] as Action}:null;
}

export const uatCutoverFinalReceiptSql=`SELECT CASE WHEN f.action='ACTIVATE' THEN 'ACTIVE'
      WHEN n.state='VERIFIED' AND o.state='COMPLETE' AND c.spreadsheet_id IS NULL THEN 'RELEASED'
      WHEN n.state='IN_FLIGHT' AND o.state='RELEASING' AND c.operation_token=f.claim_token AND c.state='HELD'
        AND c.notice_stamp=s.notice_stamp AND c.notice_identity=s.notice_identity THEN 'IN_FLIGHT' END AS state
    FROM issue348_uat_cutover_finalizations f ${finalAdmission}
    JOIN continuous_cutover_operator o ON o.operation_token=f.claim_token AND o.origin='NEW'
    ${retainedPause}
    JOIN continuous_daily_cutovers d ON d.spreadsheet_id=o.spreadsheet_id AND d.claim_token=o.operation_token
      AND d.state='ACTIVE' AND d.legacy_sheet_id=p.notice_sheet_id
    LEFT JOIN continuous_cutover_notice_release n ON n.spreadsheet_id=o.spreadsheet_id AND n.operation_token=o.operation_token
      AND n.sheet_id=d.legacy_sheet_id AND n.paused_stamp=s.notice_stamp
    LEFT JOIN stable_workbook_claims c ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=o.operation_token
    WHERE b.binding_sha256=? AND b.binding_sha256=g.binding_sha256 AND o.spreadsheet_id=? AND f.claim_token=?
      AND f.action=? AND g.report_proof_sha256=? AND ${finalGuard}`;

async function readState(context:{db:D1Database;book:string;claim:string;binding:string;stage:Stage;proof:string}):Promise<State|null>{
  const {db,book,claim,binding,stage,proof}=context;
  const row=await db.prepare(uatCutoverFinalReceiptSql)
    .bind(binding,book,claim,stage,proof).first<{state:State|null}>();
  return row?.state??null;
}

export async function controlUatFinalize({stage,action}:{stage:Stage;action:Action},env:UatFinalizeEnv,request:Request,binding:string){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,database=env.ISSUE348_UAT_D1_ID;
  const claim=request.headers.get('x-uat-cutover-operation')??'',proof=request.headers.get('x-uat-cutover-proof-sha256')??'';
  const version=env.CF_VERSION_METADATA?.id;
  const conflict=(error:string)=>({status:409,body:{error}});
  const result=(state:State)=>({status:200,body:{stage,state,proofSha256:proof,workerVersion:version}});
  if(!pilotUuid.test(claim)||!/^[a-f0-9]{64}$/.test(proof))return {status:400,body:{error:'CUTOVER_FINAL_INPUT_INVALID'}};
  if(!version||!pilotUuid.test(version)||request.headers.get('x-uat-worker-version')!==version)return conflict('WORKER_VERSION_MISMATCH');
  if(!book||!/^[A-Za-z0-9_-]{20,128}$/.test(book)||!database||!pilotUuid.test(database)||
    await serialUatDigest([serialUatNamespace,database,book])!==binding)return conflict('BINDING_CONFLICT');
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===database&&
    env.CF_VERSION_METADATA?.id===version;
  const context={db,book,binding,claim,stage,proof};
  if(action==='read'){
    const state=await readState(context);
    return state&&stable()?result(state):conflict('CUTOVER_FINAL_UNVERIFIED');
  }

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  const scope=()=>stable()&&env.ISSUE348_UAT_FINALIZE_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  const notReady=()=>conflict('CUTOVER_FINAL_NOT_READY');
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!scope())return notReady();
  const writerDigest=await serialUatDigest([serialUatNamespace,'cutover-final-writer',writer]);
  const live=`SELECT expires_at,isolation_evidence_sha256 FROM issue348_uat_cutover_final_approvals
    WHERE worker_version=? AND claim_token=? AND action=? AND binding_sha256=? AND writer_sha256=? AND report_proof_sha256=?
      AND revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<expires_at`;
  const grantArgs=[version,claim,stage,binding,writerDigest,proof];
  const grants=await db.prepare(live).bind(...grantArgs).all<FinalApproval>();
  const grant=grants.success&&grants.results?.length===1?grants.results[0]:null;
  if(!grant||!scope())return notReady();
  const [views,daily,reports]=await Promise.all([
    readVerifiedUatViews(db,binding,book,claim),readUatReportStageReceipt({...context,stage:'DAILY_J'}),
    readUatReportStageReceipt({...context,stage:'REPORTS'}),
  ]);
  if(!views||daily?.state!=='VERIFIED'||reports?.state!=='VERIFIED'||!scope()||
    await serialUatDigest([serialUatNamespace,'cutover-final-report-proof',views.digest,daily.digest,reports.digest])!==proof)return notReady();

  const activeCutover=`EXISTS(SELECT 1 FROM continuous_daily_cutovers d
    JOIN issue348_uat_cutover_finalizations f ON f.claim_token=d.claim_token AND f.action='ACTIVATE' ${finalAdmission}
    WHERE d.spreadsheet_id=o.spreadsheet_id AND d.claim_token=o.operation_token AND d.state='ACTIVE'
      AND d.legacy_sheet_id=? AND d.continuous_sheet_id=? AND d.raw_sheet_id=? AND d.detail_sheet_id=?
      AND g.binding_sha256=b.binding_sha256 AND g.writer_sha256=? AND g.report_proof_sha256=?)`;
  const base=`SELECT c.notice_stamp AS stamp,c.notice_identity AS identity,r.revision FROM continuous_cutover_operator o
    ${retainedPause}
    JOIN stable_workbook_claims c ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=o.operation_token
      AND c.state='HELD' AND c.notice_stamp=s.notice_stamp AND c.notice_identity=s.notice_identity
    JOIN stable_source_revision r ON r.singleton=1
    WHERE b.binding_sha256=? AND o.spreadsheet_id=? AND o.operation_token=? AND o.origin='NEW' AND p.notice_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
      AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
      AND NOT EXISTS(SELECT 1 FROM expense_events)
      AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.spreadsheet_id=o.spreadsheet_id AND q.state<>'VERIFIED')
      AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.spreadsheet_id=o.spreadsheet_id AND q.state<>'VERIFIED')
      AND EXISTS(SELECT 1 FROM (${verifiedUatViewReceiptSql}) WHERE digest=? AND manifest=?)
      AND (SELECT count(*) FROM issue348_uat_report_stages u ${uatApprovedReportAdmission}
        JOIN continuous_report_cutover_attempts a ON a.spreadsheet_id=o.spreadsheet_id AND a.stage=u.stage
          AND a.operation_token=u.claim_token AND a.manifest_digest=g.expected_manifest_sha256
        WHERE u.claim_token=o.operation_token AND g.binding_sha256=b.binding_sha256 AND a.state='VERIFIED'
          AND ((a.stage='DAILY_J' AND a.manifest_digest=?) OR (a.stage='REPORTS' AND a.manifest_digest=?)))=2
      AND ${finalGuard} AND ${stage==='ACTIVATE'?
        'NOT EXISTS(SELECT 1 FROM continuous_daily_cutovers d WHERE d.spreadsheet_id=o.spreadsheet_id)':activeCutover}`;
  const baseArgs=[binding,book,claim,ids.legacyDailyId,...verifiedUatViewArgs(binding,book,claim),views.digest,views.manifest,
    daily.digest,reports.digest,...(stage==='RELEASE'?[ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,writerDigest,proof]:[])];
  const idle=`${base} AND o.state='HELD'
    AND NOT EXISTS(SELECT 1 FROM issue348_uat_cutover_finalizations f WHERE f.claim_token=o.operation_token AND f.action=?)
    AND NOT EXISTS(SELECT 1 FROM continuous_cutover_notice_release n WHERE n.spreadsheet_id=o.spreadsheet_id)`;
  const idleArgs=[...baseArgs,stage];
  const pause=await db.prepare(idle).bind(...idleArgs).first<Pause>();
  if(!pause||!Number.isSafeInteger(pause.revision)||pause.revision<0||!scope())return notReady();

  const allow=`EXISTS(WITH active AS (${live}) SELECT 1 FROM active
    WHERE (SELECT count(*) FROM active)=1 AND expires_at=? AND isolation_evidence_sha256=?)`;
  const approvedArgs=[...grantArgs,grant.expires_at,grant.isolation_evidence_sha256];
  const pinned=(sql:string)=>`EXISTS(SELECT 1 FROM (${sql}) WHERE stamp=? AND identity=? AND revision=?)`;
  const pinnedArgs=[pause.stamp,pause.identity,pause.revision];
  const pending=`${base} AND o.state='RELEASING' AND EXISTS(SELECT 1 FROM issue348_uat_cutover_finalizations f
    JOIN continuous_cutover_notice_release n ON n.spreadsheet_id=o.spreadsheet_id AND n.operation_token=f.claim_token
      AND n.state='IN_FLIGHT' AND n.sheet_id=p.notice_sheet_id AND n.paused_stamp=c.notice_stamp
    WHERE f.claim_token=o.operation_token AND f.action='RELEASE' AND f.worker_version=? AND f.isolation_evidence_sha256=?)`;
  const pendingArgs=[...baseArgs,version,grant.isolation_evidence_sha256,...pinnedArgs];
  const authorize=async()=>scope()&&(await db.prepare(`SELECT 1 AS ok WHERE ${allow} AND
    (${pinned(idle)}${stage==='RELEASE'?` OR ${pinned(pending)}`:''})`)
    .bind(...approvedArgs,...idleArgs,...pinnedArgs,...(stage==='RELEASE'?pendingArgs:[])).first<{ok:number}>())?.ok===1&&scope();
  const check=(sql:string,args:(string|number)[])=>db.prepare(`SELECT CASE WHEN ${allow} AND ${pinned(sql)}
    THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...approvedArgs,...args);
  const step=(from:string,to:string)=>db.prepare(`UPDATE continuous_cutover_operator SET state=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE spreadsheet_id=? AND operation_token=? AND state=?`).bind(to,book,claim,from);
  const record=db.prepare(`INSERT INTO issue348_uat_cutover_finalizations(claim_token,action,worker_version,isolation_evidence_sha256,created_at)
    VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(claim,stage,version,grant.isolation_evidence_sha256);

  const sheets=uatWorkbookCutoverEnv(db,book,writer,key,ids);
  const budget=new ReviewRequestBudget(36,'invocation');
  const policy={kind:'continuous-expense' as const,budget,authorizeRead:authorize};
  const notice=()=>stableNoticeStyleFingerprint(sheets,pause.identity,'พักแก้ไฟล์',pause.stamp,budget,true,ids.legacyDailyId,authorize);
  const style=await notice();
  if(!style||!scope())return notReady();
  const metadata=await verifyInstalledReports(sheets,policy);
  const targets=[{name:'รายวัน',id:ids.legacyDailyId},{name:'รายวันต่อเนื่อง_แบบร่าง',id:ids.dailyId},
    {name:'RAW',id:ids.rawId},{name:'DETAIL',id:ids.detailId}];
  if(targets.some(target=>!metadata.some(sheet=>sheet.title===target.name&&sheet.sheetId===target.id))||
    await notice()!==style||!scope())return notReady();

  const idleGuard=check(idle,[...idleArgs,...pinnedArgs]);
  if(stage==='ACTIVATE'){
    const activate=continuousDailyCutoverStatements(sheets,{book,legacySheetId:ids.legacyDailyId,legacySheetName:targets[0]!.name,
      continuousSheetId:ids.dailyId,continuousSheetName:targets[1]!.name,rawSheetId:ids.rawId,rawSheetName:targets[2]!.name,
      detailSheetId:ids.detailId,detailSheetName:targets[3]!.name,claim,revision:pause.revision,
      mustBeCancelledOrAbsentExpenseIds:[`exp_uat_activate_${claim}_a`,`exp_uat_activate_${claim}_b`]});
    const statements=[idleGuard,step('HELD','ACTIVATING'),db.prepare(requireChange),record,
      ...activate,step('ACTIVATING','HELD'),db.prepare(requireChange)];
    const outcomes=await db.batch(statements);
    if(outcomes.length!==statements.length||outcomes.some(row=>!row.success))throw Error('CUTOVER_FINAL_UNVERIFIED');
  }else{
    const removeClaim=db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='HELD'
      AND notice_stamp=? AND notice_identity=? AND EXISTS(SELECT 1 FROM continuous_cutover_operator o
        JOIN continuous_cutover_notice_release n ON n.spreadsheet_id=o.spreadsheet_id AND n.operation_token=o.operation_token
        WHERE o.spreadsheet_id=stable_workbook_claims.spreadsheet_id AND o.operation_token=stable_workbook_claims.operation_token
          AND o.state='COMPLETE' AND n.state='VERIFIED')`).bind(book,claim,pause.stamp,pause.identity);
    await releaseContinuousCutoverNotice(sheets,claim,{sheetId:ids.legacyDailyId,policy,intentGuard:idleGuard,
      beforeIntent:[step('HELD','RELEASING'),db.prepare(requireChange),record],verifiedGuard:check(pending,pendingArgs),
      afterVerification:[step('RELEASING','COMPLETE'),db.prepare(requireChange),removeClaim,db.prepare(requireChange)]});
  }
  const state=await readState(context);
  return stable()&&state===(stage==='ACTIVATE'?'ACTIVE':'RELEASED')?
    result(state):{status:503,body:{error:'CUTOVER_FINAL_UNVERIFIED'}};
}
