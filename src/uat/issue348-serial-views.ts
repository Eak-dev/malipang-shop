import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {readPreparedReportViewManifest} from '../sheets/report-view-bootstrap';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import type {Env} from '../types';
import {cutoverStartIntegrity,parseUatCutoverTabs,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatViewsEnv extends UatCutoverEnv {
  ISSUE348_UAT_VIEWS_ENABLED?:string;
}

type ViewsAction='probe'|'adopt'|'read';
export const viewsActions=new Map<string,ViewsAction>([
  ['/workbook-cutover/views/probe','probe'], ['/workbook-cutover/views/adopt','adopt'], ['/workbook-cutover/views/read','read'],
] as const);
type CutoverClaim={operatorUpdated:string;claimUpdated:string;stamp:string;identity:string};
type Approval={expires_at:string;isolation_evidence_sha256:string;expected_manifest_sha256:string};
const digest=/^[a-f0-9]{64}$/;
const auditAction='ISSUE348_UAT_ADOPT_VIEWS';
const hash=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),
  part=>part.toString(16).padStart(2,'0')).join('');
const requireMatch="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const viewsIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='continuous_report_cutover_attempts'
  AND name IN ('continuous_report_attempt_insert','continuous_report_attempt_transition','continuous_report_attempt_no_delete','continuous_report_attempt_no_replace'))=4`;
const operatorIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='continuous_cutover_operator'
  AND name IN ('continuous_operator_insert','continuous_operator_update','continuous_operator_no_delete','continuous_operator_no_replace'))=4`;
const approvalIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='issue348_uat_view_approvals'
  AND name IN ('issue348_uat_view_approval_insert','issue348_uat_view_approval_revoke','issue348_uat_view_approval_no_delete'))=3`;
const auditIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='admin_audit'
  AND name IN ('issue348_uat_views_audit_insert','issue348_uat_views_audit_no_update','issue348_uat_views_audit_no_delete'))=3`;
export const uatViewReceiptIntegrity=`(${viewsIntegrity} AND ${approvalIntegrity} AND ${auditIntegrity})`;
const heldCutover=`SELECT o.updated_at AS operatorUpdated,c.updated_at AS claimUpdated,c.notice_stamp AS stamp,c.notice_identity AS identity
  FROM continuous_cutover_operator o JOIN stable_workbook_claims c
   ON c.spreadsheet_id=o.spreadsheet_id AND c.operation_token=o.operation_token
  JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=?
  JOIN issue348_uat_cutover_starts s ON s.operation_token=o.operation_token AND s.held_at IS NOT NULL
   AND s.notice_stamp=c.notice_stamp AND s.notice_identity=c.notice_identity
  JOIN issue348_uat_cutover_start_approvals p ON p.operation_token=s.operation_token AND p.worker_version=s.worker_version
   AND p.isolation_evidence_sha256=s.isolation_evidence_sha256 AND p.binding_sha256=b.binding_sha256
  WHERE o.spreadsheet_id=? AND o.operation_token=? AND o.state='HELD' AND o.origin='NEW' AND c.state='HELD'
   AND p.notice_sheet_id=?
   AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL AND ${viewsIntegrity} AND ${operatorIntegrity} AND ${auditIntegrity}
   AND ${cutoverStartIntegrity}
   AND NOT EXISTS(SELECT 1 FROM continuous_report_cutover_attempts a WHERE a.spreadsheet_id=o.spreadsheet_id)
   AND NOT EXISTS(SELECT 1 FROM continuous_daily_cutovers a WHERE a.spreadsheet_id=o.spreadsheet_id)
   AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
   AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')`;

export const verifiedUatViewReceiptSql=`SELECT a.manifest_json AS manifest,a.manifest_digest AS digest FROM continuous_report_cutover_attempts a
    JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=?
    JOIN admin_audit j ON j.action=? AND j.entity_key=a.operation_token AND json_valid(j.after_json)
      AND json_extract(j.after_json,'$.bindingSha256')=b.binding_sha256
      AND json_extract(j.after_json,'$.manifestSha256')=a.manifest_digest
    JOIN issue348_uat_view_approvals p ON p.claim_token=a.operation_token AND p.binding_sha256=b.binding_sha256
      AND p.expected_manifest_sha256=a.manifest_digest AND p.worker_version=json_extract(j.after_json,'$.workerVersion')
      AND p.writer_sha256=json_extract(j.after_json,'$.writerSha256')
      AND p.isolation_evidence_sha256=json_extract(j.after_json,'$.isolationEvidenceSha256')
    WHERE a.spreadsheet_id=? AND a.operation_token=? AND a.stage='VIEWS' AND a.state='VERIFIED'
      AND a.cell_count=4 AND ${uatViewReceiptIntegrity}`;

export const verifiedUatViewArgs=(binding:string,book:string,claim:string)=>[binding,auditAction,book,claim];

export async function readVerifiedUatViews(db:D1Database,binding:string,workbook:string,claim:string){
  const rows=await db.prepare(verifiedUatViewReceiptSql).bind(...verifiedUatViewArgs(binding,workbook,claim))
    .all<{manifest:string;digest:string}>();
  const row=rows.success===true&&rows.results?.length===1?rows.results[0]:null;
  return row&&await hash(row.manifest)===row.digest?row:null;
}

export async function controlUatViews(action:ViewsAction,env:UatViewsEnv,request:Request,binding:string){
  const db=env.UAT_DB,workbook=env.ISSUE348_UAT_SPREADSHEET_ID,database=env.ISSUE348_UAT_D1_ID;
  const version=env.CF_VERSION_METADATA?.id,claim=request.headers.get('x-uat-cutover-operation')??'';
  const expected=request.headers.get('x-uat-manifest-sha256')??'';
  const conflict=(error:string)=>({status:409,body:{error}});
  const result=(state:'MATCHED'|'VERIFIED',manifestSha256:string)=>({status:200,body:{state,manifestSha256,workerVersion:version}});
  if(!version||!pilotUuid.test(version)||request.headers.get('x-uat-worker-version')!==version)return conflict('WORKER_VERSION_MISMATCH');
  if(!workbook||!/^[A-Za-z0-9_-]{20,128}$/.test(workbook)||!database||!pilotUuid.test(database)||
   await serialUatDigest([serialUatNamespace,database,workbook])!==binding)return conflict('BINDING_CONFLICT');
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===workbook&&env.ISSUE348_UAT_D1_ID===database&&
    env.CF_VERSION_METADATA?.id===version;
  if(!pilotUuid.test(claim)||((action!=='probe'||expected)&&!digest.test(expected)))return {status:400,body:{error:'VIEWS_INPUT_INVALID'}};
  if(action==='read')return stable()&&(await readVerifiedUatViews(db,binding,workbook,claim))?.digest===expected&&stable()?
    result('VERIFIED',expected):conflict('VIEWS_RECEIPT_UNVERIFIED');

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  const scope=()=>stable()&&env.ISSUE348_UAT_VIEWS_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!scope())return conflict('VIEWS_NOT_READY');
  const claimArgs=[binding,workbook,claim,ids.legacyDailyId];
  const held=await db.prepare(heldCutover).bind(...claimArgs).first<CutoverClaim>();
  if(!held||!held.stamp||!held.identity||!scope())return conflict('VIEWS_NOT_READY');
  const sameClaim=`SELECT 1 FROM (${heldCutover}) WHERE operatorUpdated=? AND claimUpdated=? AND stamp=? AND identity=?`;
  const heldArgs=[...claimArgs,held.operatorUpdated,held.claimUpdated,held.stamp,held.identity];

  const writerDigest=await serialUatDigest([serialUatNamespace,'views-writer',writer]);
  const unexpired=`SELECT expires_at,isolation_evidence_sha256,expected_manifest_sha256 FROM issue348_uat_view_approvals
    WHERE worker_version=? AND claim_token=? AND binding_sha256=? AND writer_sha256=? AND revoked_at IS NULL
     AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<expires_at
     AND ${approvalIntegrity}`;
  const approvalKey=[version,claim,binding,writerDigest];
  const approvals=await db.prepare(unexpired).bind(...approvalKey).all<Approval>();
  const approval=approvals.success&&approvals.results?.length===1?approvals.results[0]:null;
  if(!approval||!digest.test(approval.isolation_evidence_sha256)||!digest.test(approval.expected_manifest_sha256)||
    (expected&&expected!==approval.expected_manifest_sha256))return conflict('VIEWS_NOT_READY');
  const guardSql=`WITH selected AS (${unexpired}) SELECT 1 AS ok FROM selected WHERE (SELECT count(*) FROM selected)=1
    AND isolation_evidence_sha256=? AND expected_manifest_sha256=? AND expires_at=? AND EXISTS(${sameClaim})`;
  const guardArgs=[...approvalKey,approval.isolation_evidence_sha256,approval.expected_manifest_sha256,approval.expires_at,...heldArgs];
  const authorize=async()=>scope()&&(await db.prepare(guardSql).bind(...guardArgs).first<{ok:number}>())?.ok===1&&scope();
  if(!await authorize())return conflict('VIEWS_NOT_READY');
  const sheets={DB:db,GOOGLE_SPREADSHEET_ID:workbook,GOOGLE_SERVICE_ACCOUNT_EMAIL:writer,GOOGLE_PRIVATE_KEY_BASE64:key,
    STABLE_SHEETS_PACING_ENABLED:'true',SHEET_EXPENSE_DAILY:'รายวัน'} as Env;
  const budget=new ReviewRequestBudget(16,'invocation');
  const readNotice=()=>stableNoticeStyleFingerprint(sheets,held.identity,'พักแก้ไฟล์',held.stamp,budget,true,ids.legacyDailyId,authorize);
  const before=await readNotice();
  if(!before||!scope())return conflict('VIEWS_NOT_READY');
  const manifest=await readPreparedReportViewManifest(sheets,ids,{kind:'continuous-expense',authorizeRead:authorize,budget});
  if(!manifest)return conflict('VIEWS_READBACK_UNVERIFIED');
  const json=JSON.stringify(manifest),observed=await hash(json);
  if(observed!==approval.expected_manifest_sha256||await readNotice()!==before||!await authorize())return conflict('VIEWS_READBACK_UNVERIFIED');
  if(action==='probe')return result('MATCHED',observed);

  const evidence=JSON.stringify({bindingSha256:binding,manifestSha256:observed,workerVersion:version,writerSha256:writerDigest,
    isolationEvidenceSha256:approval.isolation_evidence_sha256,noticeStyleSha256:before});
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const assertChange=()=>db.prepare(requireMatch);
  // Only D1 is mutated here. Reserve and verify the canonical attempt in one
  // transaction so a lost acknowledgement can be resolved by the same proof.
  const writes=await db.batch([
    db.prepare(`SELECT CASE WHEN EXISTS(${guardSql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...guardArgs),
    db.prepare(`UPDATE continuous_cutover_operator SET state='VIEWS',updated_at=${now}
      WHERE spreadsheet_id=? AND operation_token=? AND state='HELD'`).bind(workbook,claim),assertChange(),
    db.prepare(`INSERT INTO continuous_report_cutover_attempts(spreadsheet_id,stage,operation_token,manifest_digest,manifest_json,
      cell_count,state,created_at,updated_at) VALUES(?,'VIEWS',?,?,?,4,'IN_FLIGHT',${now},${now})`).bind(workbook,claim,observed,json),assertChange(),
    db.prepare(`UPDATE continuous_report_cutover_attempts SET state='VERIFIED',updated_at=${now} WHERE spreadsheet_id=?
      AND operation_token=? AND stage='VIEWS' AND manifest_digest=? AND state='IN_FLIGHT'`).bind(workbook,claim,observed),assertChange(),
    db.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
      VALUES(?,?,?,'Adopt prepared synthetic VIEWS',NULL,?,${now})`).bind(crypto.randomUUID(),auditAction,claim,evidence),assertChange(),
    db.prepare(`UPDATE continuous_cutover_operator SET state='HELD',updated_at=${now}
      WHERE spreadsheet_id=? AND operation_token=? AND state='VIEWS'`).bind(workbook,claim),assertChange(),
  ]);
  return stable()&&writes.length===11&&writes.every(outcome=>outcome.success===true)&&
    (await readVerifiedUatViews(db,binding,workbook,claim))?.digest===observed&&stable()?result('VERIFIED',observed):
    {status:503,body:{error:'VIEWS_ADOPTION_UNVERIFIED'}};
}
