import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {batchUpdateSpreadsheetWithReply} from '../sheets/client';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeCompareAndSwapAcknowledged,stableNoticeCompareAndSwapRequests,stableNoticeStyleFingerprint,stableNoticeTimestamp} from '../sheets/stable-edit-notice';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';
import {canaryDailyPauseIntegrity,type UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import type {UatCanaryDailyProofEnv} from './issue348-serial-canary-proof';

export interface UatCanaryDailyReleaseEnv extends UatCanaryDailyProofEnv {
  ISSUE348_UAT_CANARY_DAILY_RELEASE_ENABLED?:string;
}
type Action='release'|'read-release'|'recover-release';
type Paused={operation_token:string;job_id:string;epoch_id:string;lease_token:string;notice_stamp:string;notice_identity:string;
  isolation_sha256:string;expires_at:string;style_sha256:string|null;ready_stamp:string|null};
const sha=/^[a-f0-9]{64}$/;
const unavailable={status:409,body:{error:'CANARY_DAILY_RELEASE_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_DAILY_RELEASE_UNVERIFIED'}};
export const canaryDailyReleaseIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
  'issue348_uat_canary_daily_release_insert','issue348_uat_canary_daily_release_verify','issue348_uat_canary_daily_release_no_delete',
  'stable_expense_preimage_verified_source','stable_expense_preimage_no_update','stable_expense_preimage_no_delete',
  'stable_expense_preimage_no_replace','stable_recovery_epoch_no_delete','stable_recovery_epoch_transition',
  'stable_recovery_operation_no_delete','stable_recovery_operation_transition'))=11 AND ${canaryDailyPauseIntegrity}`;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const paused='พักแก้ไฟล์',ready='พร้อมแก้ไข';

export async function controlUatCanaryDailyRelease(action:Action,env:UatCanaryDailyReleaseEnv,context:UatCanaryCutoverContext,preimage:string|null){
  const {db,book,binding,claim,proof,version,stable,readySql,readyArgs}=context;
  if(!sha.test(preimage??''))return {status:400,body:{error:'CANARY_DAILY_RELEASE_INPUT_INVALID'}};
  const observed=(state:'IN_FLIGHT'|'RELEASED')=>({status:200,body:{state,preimageDigest:preimage,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const cutoverGuard=()=>db.prepare(`SELECT CASE WHEN EXISTS(${readySql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...readyArgs);
  const bound=`FROM issue348_uat_canary_daily_pauses p
    JOIN issue348_uat_canary_daily_sends s ON s.operation_token=p.operation_token AND s.accepted_at IS NOT NULL
    JOIN issue348_uat_canary_daily_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
      AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=?
    JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
    JOIN stable_projection_writes w ON w.spreadsheet_id=e.spreadsheet_id AND w.entity_type=j.entity_type
      AND w.entity_id=j.entity_key AND w.source_version=j.entity_version AND w.projection='DAILY' AND w.operation_token=p.operation_token AND w.state='VERIFIED'
    JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id AND i.entity_type=w.entity_type
      AND i.entity_id=w.entity_id AND i.projection=w.projection AND i.source_version=w.source_version
      AND i.source_digest=w.source_digest AND i.sheet_id=w.sheet_id AND i.sheet_name=w.sheet_name`;
  const pinned=`p.claim_token=? AND g.binding_sha256=? AND g.proof_sha256=? AND i.preimage_digest=?
    AND p.prepared_at IS NOT NULL AND j.entity_type='EXPENSE' AND j.entity_version=1 AND ${canaryDailyReleaseIntegrity}`;
  const visible=()=>db.prepare(`SELECT CASE WHEN r.verified_at IS NULL THEN 'IN_FLIGHT'
      WHEN o.state='VERIFIED' AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=p.operation_token)
      THEN 'RELEASED' END AS state ${bound}
      JOIN issue348_uat_canary_daily_releases r ON r.operation_token=p.operation_token AND r.preimage_sha256=i.preimage_digest
    WHERE ${pinned}`).bind(book,claim,binding,proof,preimage);
  const observe=async()=>{
    if(!stable())return null;
    const [released,saved]=await db.batch<{state:'RELEASED'|'IN_FLIGHT'|null}>([cutover(),visible()]);
    return released?.success&&released.results?.length===1&&saved?.success&&saved.results?.length===1&&stable()?
      saved.results[0]?.state??null:null;
  };
  const previous=await observe();
  if(previous&&(action!=='recover-release'||previous==='RELEASED'))return observed(previous);
  if(action==='read-release')return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_DAILY_RELEASE_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-daily-writer',writer]);
  const live=`SELECT p.operation_token,p.job_id,p.epoch_id,p.lease_token,p.notice_stamp,p.notice_identity,g.isolation_sha256,g.expires_at,
      r.style_sha256,r.ready_stamp ${bound}
    JOIN continuous_daily_cutovers d ON d.spreadsheet_id=e.spreadsheet_id AND d.state='ACTIVE' AND d.claim_token=p.claim_token
      AND d.legacy_sheet_id=? AND d.continuous_sheet_id=w.sheet_id AND d.continuous_sheet_id=? AND d.continuous_sheet_name=w.sheet_name
      AND d.raw_sheet_id=? AND d.detail_sheet_id=?
    JOIN continuous_canary_operator c ON c.spreadsheet_id=d.spreadsheet_id AND c.expense_id=j.entity_key AND c.trace_id=j.trace_id
      AND c.state='ARMED_CONFIRM'
    JOIN expense_events src ON src.expense_id=j.entity_key AND src.version=1 AND src.status='CONFIRMED'
      AND src.trace_id=j.trace_id AND src.serial_source_namespace IS NULL
    JOIN stable_workbook_claims h ON h.spreadsheet_id=e.spreadsheet_id AND h.operation_token=p.operation_token
      AND h.state='HELD' AND h.notice_identity=p.notice_identity AND h.notice_stamp=p.notice_stamp
    LEFT JOIN issue348_uat_canary_daily_releases r ON r.operation_token=p.operation_token
    WHERE ${pinned} AND p.worker_version=? AND g.writer_sha256=? AND g.revoked_at IS NULL
      AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at
      AND o.state='ADMITTED' AND e.state='ARMED' AND j.status='PROCESSING' AND j.attempt_count=1
      AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND j.serial_provenance_version=0 AND j.serial_lease_generation=0 AND r.verified_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':1' AND f.status='OPEN')`;
  const args=[book,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,claim,binding,proof,preimage,version,writerHash];
  const [released,pausedRows]=await db.batch<Paused>([cutover(),db.prepare(live).bind(...args)]);
  const row=released?.success&&released.results?.length===1&&pausedRows?.success&&pausedRows.results?.length===1?pausedRows.results[0]:null;
  if(!row||!valid()||!pilotUuid.test(row.operation_token)||!pilotUuid.test(row.lease_token))return unavailable;
  const exact=`SELECT 1 FROM (${live}) WHERE operation_token=? AND lease_token=? AND isolation_sha256=? AND expires_at=?
    AND notice_stamp=? AND notice_identity=?`;
  const pins=[...args,row.operation_token,row.lease_token,row.isolation_sha256,row.expires_at,row.notice_stamp,row.notice_identity];
  const proofAt=(style:string|null,stamp:string|null)=>db.prepare(`${exact} AND style_sha256 IS ? AND ready_stamp IS ?`).bind(...pins,style,stamp);
  const permits=async(style:string|null,stamp:string|null)=>{
    if(!valid())return false;
    const [r,match]=await db.batch([cutover(),proofAt(style,stamp)]);
    return r?.success===true&&r.results?.length===1&&match?.success===true&&match.results?.length===1&&valid();
  };
  const guard=(style:string|null,stamp:string|null)=>db.prepare(`SELECT CASE WHEN EXISTS(${exact}
    AND style_sha256 IS ? AND ready_stamp IS ?) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...pins,style,stamp);
  const sheets=uatWorkbookCutoverEnv(db,book,writer,key,ids),budget=new ReviewRequestBudget(32,'invocation');
  const readNotice=(text:string,stamp:string,authorize:()=>Promise<boolean>)=>
    stableNoticeStyleFingerprint(sheets,row.notice_identity,text,stamp,budget,true,ids.legacyDailyId,authorize);
  let style=row.style_sha256,stamp=row.ready_stamp;
  if(action==='release'){
    if(style||stamp){const saved=await observe();return saved?observed(saved):unknown;}
    const nextStamp=stableNoticeTimestamp();
    const priorStyle=await readNotice(paused,row.notice_stamp,()=>permits(null,null));
    if(!priorStyle||row.notice_stamp===nextStamp||!await permits(null,null))return unknown;
    style=priorStyle;stamp=nextStamp;
    const intent=db.prepare(`INSERT INTO issue348_uat_canary_daily_releases
      (operation_token,preimage_sha256,style_sha256,ready_stamp,created_at)
      VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(row.operation_token,preimage,style,stamp);
    const result=await db.batch([cutoverGuard(),guard(null,null),intent,db.prepare(requireChange)]);
    if(result.length!==4||result.some(value=>!value.success)||!valid())return unknown;
    const approve=()=>permits(priorStyle,nextStamp);
    try{
      if(!budget.reservePost(4)||!budget.reserveMutation())return observed('IN_FLIGHT');
      const ack=await batchUpdateSpreadsheetWithReply(sheets,stableNoticeCompareAndSwapRequests(ids.legacyDailyId,
        [paused,row.notice_stamp],[ready,nextStamp]),async()=>{
          if(await readNotice(paused,row.notice_stamp,approve)!==priorStyle||!await approve())throw Error('CANARY_DAILY_READY_CHANGED');
        },budget);
      if(!stableNoticeCompareAndSwapAcknowledged(ack))return observed('IN_FLIGHT');
    }catch{return observed('IN_FLIGHT');}
    finally{budget.releaseMutation();budget.releasePost();}
  }
  if(!style||!stamp)return unavailable;
  const expectedStyle=style,readyStamp=stamp,approve=()=>permits(expectedStyle,readyStamp);
  if(await readNotice(ready,readyStamp,approve)!==expectedStyle||!await approve())return observed('IN_FLIGHT');

  const mark=()=>db.prepare(requireChange);
  const statements=[cutoverGuard(),guard(expectedStyle,readyStamp),
    db.prepare(`UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE epoch_id=? AND operation_token=? AND state='ADMITTED'`).bind(row.epoch_id,row.operation_token),mark(),
    db.prepare(`UPDATE sync_jobs SET status='PENDING',lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,
      last_error='STABLE_STAGE_CONTINUE',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE job_id=? AND status='PROCESSING' AND lease_token=?`).bind(row.job_id,row.lease_token),mark(),
    db.prepare(`UPDATE issue348_uat_canary_daily_releases SET verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE operation_token=? AND verified_at IS NULL`).bind(row.operation_token),mark(),
    db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='HELD'`)
      .bind(book,row.operation_token),mark()];
  const result=await db.batch(statements);
  return result.length===statements.length&&result.every(value=>value.success)&&valid()&&await observe()==='RELEASED'?
    observed('RELEASED'):unknown;
}
