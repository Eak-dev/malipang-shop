import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {assertContinuousDailyActivated} from '../sheets/continuous-daily-route';
import {proveDailyProviderPostimage} from '../sheets/exact-daily-provider-proof';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {prepareStableExpensePreimage,stableExpensePreimageDigest} from '../sheets/stable-expense-preimage';
import {readReviewedDailyExpenseSource,readStableExpenseSource} from '../sheets/stable-expense-source';
import type {SheetsSyncJob} from '../types';
import {parseUatCutoverTabs,uatReadAuthorization,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';
import {canaryDailyPauseIntegrity,type UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import type {UatCanaryDailySendEnv} from './issue348-serial-canary-send';

export interface UatCanaryDailyProofEnv extends UatCanaryDailySendEnv {
  ISSUE348_UAT_CANARY_DAILY_PROOF_ENABLED?:string;
}
type Action='probe'|'settle'|'read-proof';
type Target=Parameters<typeof proveDailyProviderPostimage>[3]&{
  expense_id:string;trace_id:string;lease_token:string;claim_state:'HELD'|'REVIEW';
  isolation_sha256:string;expires_at:string;
};
const sha=/^[a-f0-9]{64}$/;
const unavailable={status:409,body:{error:'CANARY_DAILY_PROOF_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_DAILY_PROOF_UNVERIFIED'}};
const retain=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
  'issue348_uat_canary_daily_send_insert','issue348_uat_canary_daily_send_accept','issue348_uat_canary_daily_send_no_delete',
  'stable_expense_preimage_verified_source','stable_expense_preimage_no_update','stable_expense_preimage_no_delete','stable_expense_preimage_no_replace',
  'continuous_daily_evidence_source','continuous_daily_evidence_no_update','continuous_daily_evidence_no_delete','continuous_daily_evidence_no_replace',
  'atomic_daily_marker_no_delete','atomic_daily_marker_no_update','atomic_daily_marker_no_replace'))=14 AND ${canaryDailyPauseIntegrity}`;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";

export async function controlUatCanaryDailyProof(action:Action,env:UatCanaryDailyProofEnv,context:UatCanaryCutoverContext,expected:string|null){
  const {db,book,binding,claim,proof,version,stable,readySql,readyArgs}=context;
  if((action==='settle'||expected!==null)&&!sha.test(expected??''))return {status:400,body:{error:'CANARY_DAILY_PROOF_INPUT_INVALID'}};
  const receipt=(state:'MATCHED'|'VERIFIED',preimageDigest:string)=>({status:200,
    body:{state,preimageDigest,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const cutoverGuard=()=>db.prepare(`SELECT CASE WHEN EXISTS(${readySql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...readyArgs);
  const retained=`FROM issue348_uat_canary_daily_pauses p
    JOIN issue348_uat_canary_daily_sends sent ON sent.operation_token=p.operation_token
    JOIN issue348_uat_canary_daily_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
      AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=?
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key
      AND j.entity_version=e.target_version AND j.entity_type='EXPENSE' AND j.entity_version=1
    JOIN stable_projection_writes x ON x.spreadsheet_id=e.spreadsheet_id AND x.entity_type=j.entity_type
      AND x.entity_id=j.entity_key AND x.projection='DAILY' AND x.source_version=j.entity_version
      AND x.operation_token=p.operation_token
    JOIN continuous_daily_write_evidence y ON y.spreadsheet_id=x.spreadsheet_id AND y.entity_id=x.entity_id
      AND y.source_version=x.source_version AND y.source_digest=x.source_digest AND y.operation_token=x.operation_token
      AND y.sheet_id=x.sheet_id AND y.sheet_name=x.sheet_name
    JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=y.spreadsheet_id AND m.sheet_id=y.sheet_id
      AND m.entity_id=y.entity_id AND m.source_version=y.source_version AND m.operation_token=y.operation_token AND m.marker=y.marker`;
  const matches=`p.claim_token=? AND p.prepared_at IS NOT NULL AND g.binding_sha256=? AND g.proof_sha256=? AND ${retain}`;
  const savedProof=()=>db.prepare(`SELECT i.preimage_digest ${retained}
    JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=x.spreadsheet_id AND i.entity_type=x.entity_type
      AND i.entity_id=x.entity_id AND i.projection=x.projection AND i.source_version=x.source_version
      AND i.source_digest=x.source_digest AND i.sheet_id=x.sheet_id AND i.sheet_name=x.sheet_name AND i.preimage_width=y.before_columns
    WHERE ${matches} AND x.state='VERIFIED'`).bind(book,claim,binding,proof);
  const observe=async()=>{
    if(!stable())return null;
    const [released,stored]=await db.batch<{preimage_digest:string}>([cutover(),savedProof()]);
    const value=stored?.success&&stored.results?.length===1?stored.results[0]?.preimage_digest:null;
    return released?.success&&released.results?.length===1&&value&&sha.test(value)&&stable()?value:null;
  };
  const earlier=await observe();
  if(earlier)return expected===null||earlier===expected?receipt('VERIFIED',earlier):unknown;
  if(action==='read-proof')return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_DAILY_PROOF_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-daily-writer',writer]);
  const live=`SELECT y.sheet_id,y.sheet_name,y.source_version,y.source_digest,y.operation_token,y.marker,y.target_row,
      y.before_rows,y.before_columns,y.before_digest,y.payload_digest,p.notice_stamp,p.notice_identity,x.state AS projection_state,
      j.entity_key AS expense_id,j.trace_id,p.lease_token,w.state AS claim_state,g.isolation_sha256,g.expires_at
    ${retained}
    JOIN continuous_daily_cutovers d ON d.spreadsheet_id=e.spreadsheet_id AND d.claim_token=p.claim_token AND d.state='ACTIVE'
      AND d.legacy_sheet_id=? AND d.continuous_sheet_id=y.sheet_id AND d.continuous_sheet_id=? AND d.continuous_sheet_name=y.sheet_name
      AND d.raw_sheet_id=? AND d.detail_sheet_id=?
    JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='ADMITTED'
    JOIN continuous_canary_operator c ON c.spreadsheet_id=d.spreadsheet_id AND c.expense_id=j.entity_key AND c.trace_id=j.trace_id
      AND c.state='ARMED_CONFIRM'
    JOIN stable_workbook_claims w ON w.spreadsheet_id=d.spreadsheet_id AND w.operation_token=p.operation_token
      AND w.notice_stamp=p.notice_stamp AND w.notice_identity=p.notice_identity
    WHERE ${matches} AND p.worker_version=? AND g.writer_sha256=? AND g.revoked_at IS NULL
      AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at AND e.state IN ('ARMED','REVIEW')
      AND x.state='IN_FLIGHT' AND j.attempt_count=1 AND j.serial_provenance_version=0 AND j.serial_lease_generation=0
      AND ((w.state='HELD' AND sent.accepted_at IS NOT NULL AND j.status='PROCESSING' AND j.lease_token=p.lease_token
        AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        OR (w.state='REVIEW' AND w.phase='OPERATION' AND w.review_reason LIKE 'SHEETS_MUTATION_OUTCOME_UNKNOWN%'
          AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.lease_token IS NULL AND j.lease_until IS NULL))`;
  const args=[book,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,claim,binding,proof,version,writerHash];
  const lookup=()=>db.prepare(live).bind(...args);
  const [released,targets]=await db.batch<Target>([cutover(),lookup()]);
  const row=released?.success&&released.results?.length===1&&targets?.success&&targets.results?.length===1?targets.results[0]:null;
  if(!row||!pilotUuid.test(row.operation_token)||!pilotUuid.test(row.lease_token)||!valid())return unavailable;
  const pinned=JSON.stringify(row);
  const authorize=async()=>{
    if(!valid())return false;
    const [ready,current]=await db.batch<Target>([cutover(),lookup()]);
    return ready?.success===true&&ready.results?.length===1&&current?.success===true&&current.results?.length===1&&
      JSON.stringify(current.results[0])===pinned&&valid();
  };
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:row.expense_id,entityVersion:1,traceId:row.trace_id};
  const source=()=>row.claim_state==='HELD'?readStableExpenseSource(sheets,job,row.lease_token,row.operation_token):
    readReviewedDailyExpenseSource(sheets,job,row.operation_token);
  const input=await source(),target=await assertContinuousDailyActivated(sheets);
  if(!target||target.sheetId!==row.sheet_id||target.sheet!==row.sheet_name||!input||input.digest!==row.source_digest||!await authorize())return unavailable;
  const budget=new ReviewRequestBudget(48,'invocation'),oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
  if(!await authorize())return unavailable;
  const policy={kind:'continuous-expense' as const,budget,oauthLease,authorizeRead:uatReadAuthorization(authorize,valid,Date.parse(row.expires_at))};
  const readNotice=()=>stableNoticeStyleFingerprint(sheets,row.notice_identity,'พักแก้ไฟล์',row.notice_stamp,budget,true,ids.legacyDailyId,authorize);
  const style=await readNotice();
  if(!style)return unknown;
  const snapshot=await proveDailyProviderPostimage(sheets,job,row.operation_token,row,input,target,policy,valid,source,
    async()=>await readNotice()===style,'either',()=>{},true);
  const cells=snapshot?.snapshot.formula[row.target_row-1];
  if(!cells||!await authorize())return unknown;
  const digest=await stableExpensePreimageDigest(cells,row.before_columns);
  if(action==='probe')return receipt('MATCHED',digest);
  if(digest!==expected)return unknown;

  const guard=db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM (${live})
      WHERE operation_token=? AND lease_token=? AND claim_state=? AND source_digest=? AND marker=? AND before_digest=?
        AND payload_digest=? AND notice_stamp=? AND notice_identity=? AND isolation_sha256=? AND expires_at=?)
      AND EXISTS(SELECT 1 FROM stable_source_revision WHERE singleton=1 AND revision=?)
    THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args,row.operation_token,row.lease_token,row.claim_state,row.source_digest,
      row.marker,row.before_digest,row.payload_digest,row.notice_stamp,row.notice_identity,row.isolation_sha256,row.expires_at,input.revision);
  const verify=db.prepare(`UPDATE stable_projection_writes SET state='VERIFIED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection='DAILY' AND source_version=1
      AND source_digest=? AND operation_token=? AND sheet_id=? AND sheet_name=? AND state='IN_FLIGHT'`)
    .bind(book,row.expense_id,row.source_digest,row.operation_token,row.sheet_id,row.sheet_name);
  const preimage=prepareStableExpensePreimage(db,{book,entity:row.expense_id,projection:'DAILY',sheetId:row.sheet_id,
    sheetName:row.sheet_name,version:1,sourceDigest:row.source_digest,width:row.before_columns},digest);
  const committed=await db.batch([cutoverGuard(),guard,verify,preimage,db.prepare(requireChange)]);
  return committed.length===5&&committed.every(result=>result.success===true)&&valid()&&await observe()===digest?
    receipt('VERIFIED',digest):unknown;
}
