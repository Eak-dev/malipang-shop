import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {writeCarrierLedgerUnderClaim} from '../sheets/atomic-expense-ledger-writer';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {parkedAuditAction} from '../sheets/parked-notice-adoption';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {planStableExpenseProjections} from '../sheets/stable-expense-projection-plan';
import {readStableExpenseSource} from '../sheets/stable-expense-source';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import type {SheetsSyncJob} from '../types';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatBProjectionSendEnv extends UatCutoverEnv {
  ISSUE348_UAT_B_PROJECTION_SEND_ENABLED?:string;
}
type Scope={roundId:string;jobId:string;grantId:string;binding:string;month:string};
type Projection='EXPENSE_RAW'|'DETAIL';
type Candidate={operation_token:string;lease_token:string;epoch_id:string;stage_index:number;projection:Projection;item_id:string|null;
  entity_key:string;trace_id:string;notice_stamp:string;notice_identity:string;notice_style:string;
  source_revision:number;source_digest:string;expires_at:string};
type Receipt={worker_version:string;stage_index:number;projection:Projection;projection_state:string;preimage_digest:string|null};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const schema=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_b_projection_send_grant_insert','issue348_uat_b_projection_send_grant_revoke',
  'issue348_uat_b_projection_send_grant_no_delete','issue348_uat_b_projection_send_insert','issue348_uat_b_projection_send_finish',
  'issue348_uat_b_projection_send_no_delete','issue348_uat_b_projection_step_insert',
  'issue348_uat_b_projection_step_pause','issue348_uat_b_projection_step_no_delete'))=9 AND ${stableSourceIntegrity}`;

export const bProjectionSendLineage=`FROM issue348_uat_b_projection_send_grants grant
    JOIN issue348_uat_b_projection_steps step ON step.grant_id=grant.pause_grant_id AND step.paused_stamp IS NOT NULL
    JOIN issue348_uat_b_projection_grants pause ON pause.grant_id=step.grant_id AND pause.daily_token=step.daily_token
      AND pause.stage_index=step.stage_index AND pause.binding_sha256=grant.binding_sha256 AND pause.worker_version=grant.worker_version
      AND pause.projection IN ('EXPENSE_RAW','DETAIL')
    JOIN issue348_uat_b_adoption_receipts adopt ON adopt.claim_token=step.daily_token AND adopt.epoch_id=step.epoch_id
    JOIN issue348_uat_b_daily_ready_receipts ready ON ready.operation_token=adopt.claim_token AND ready.verified_at IS NOT NULL
      AND ready.style_sha256=step.notice_style
    JOIN issue348_uat_b_daily_ready_grants reviewed ON reviewed.grant_id=ready.grant_id AND reviewed.binding_sha256=grant.binding_sha256
    JOIN issue348_uat_b_daily_proofs proof ON proof.grant_id=reviewed.proof_grant_id AND proof.operation_token=ready.operation_token
      AND proof.proof_sha256=ready.proof_sha256
    JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=adopt.audit_id AND saved.round_id=adopt.round_id
      AND saved.job_id=adopt.job_id AND saved.epoch_id=adopt.epoch_id AND saved.source_revision=proof.source_revision
    JOIN serial_pilot_rounds round ON round.round_id=saved.round_id AND round.recovery_of IS NULL
    JOIN serial_pilot_round_bindings round_book ON round_book.round_id=round.round_id AND round_book.spreadsheet_id=saved.spreadsheet_id
    JOIN serial_pilot_round_items member ON member.round_id=round.round_id AND member.job_id=saved.job_id AND member.ordinal=0
    JOIN admin_audit audit ON audit.id=saved.audit_id AND audit.action=? AND audit.entity_key=saved.job_id AND audit.reason=round_book.fingerprint
      AND json_extract(audit.before_json,'$.identity')=step.notice_identity AND json_extract(audit.before_json,'$.style')=step.notice_style
      AND json_extract(audit.after_json,'$.roundId')=round.round_id AND json_extract(audit.after_json,'$.token')=step.daily_token
    JOIN stable_recovery_epochs epoch ON epoch.epoch_id=saved.epoch_id AND epoch.spreadsheet_id=saved.spreadsheet_id
    JOIN stable_recovery_operations op ON op.operation_token=step.operation_token AND op.epoch_id=epoch.epoch_id
    JOIN sync_jobs j ON j.job_id=saved.job_id AND j.entity_type=epoch.target_type AND j.entity_key=epoch.target_key
      AND j.entity_type='EXPENSE' AND j.entity_version=1 AND j.entity_version=epoch.target_version
    JOIN issue348_uat_binding_guard binding ON binding.singleton=1 AND binding.binding_sha256=grant.binding_sha256
    JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=epoch.spreadsheet_id AND cut.state='ACTIVE'
    JOIN stable_projection_writes daily ON daily.spreadsheet_id=cut.spreadsheet_id AND daily.entity_type='EXPENSE' AND daily.entity_id=j.entity_key
      AND daily.projection='DAILY' AND daily.operation_token=step.daily_token AND daily.state='VERIFIED' AND daily.source_version=1
      AND daily.sheet_id=cut.continuous_sheet_id AND daily.sheet_name=cut.continuous_sheet_name
    LEFT JOIN issue348_uat_b_projection_sends sent ON sent.operation_token=step.operation_token AND sent.grant_id=grant.grant_id`;
const entity=`CASE pause.projection WHEN 'DETAIL' THEN j.entity_key||'|'||pause.item_id ELSE j.entity_key END`;
export const bProjectionJournalSource=`FROM stable_projection_writes p JOIN continuous_ledger_write_evidence evidence ON evidence.operation_token=p.operation_token
      AND evidence.entity_id=p.entity_id AND evidence.spreadsheet_id=p.spreadsheet_id AND evidence.projection=p.projection
      AND evidence.operation_kind='CONFIRM' AND evidence.sheet_id=p.sheet_id AND evidence.sheet_name=p.sheet_name
      AND evidence.source_version=p.source_version`;
export const bProjectionJournalScope=`WHERE p.spreadsheet_id=saved.spreadsheet_id AND p.operation_token=step.operation_token AND p.entity_type='EXPENSE'
      AND p.entity_id=(${entity}) AND p.projection=pause.projection AND p.source_version=1 AND p.source_digest=daily.source_digest
      AND p.sheet_id=CASE p.projection WHEN 'DETAIL' THEN cut.detail_sheet_id ELSE cut.raw_sheet_id END
      AND p.sheet_name=CASE p.projection WHEN 'DETAIL' THEN cut.detail_sheet_name ELSE cut.raw_sheet_name END`;

export async function controlUatBProjectionSend(readOnly:boolean,env:UatBProjectionSendEnv,{roundId,jobId,grantId,binding,month}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,jobId,grantId].every(id=>pilotUuid.test(id))||
    !digest.test(binding)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())
    return unavailable;
  const lineage=bProjectionSendLineage,journalSource=bProjectionJournalSource,journalScope=bProjectionJournalScope;
  const scope=`grant.grant_id=? AND grant.binding_sha256=? AND round.round_id=? AND j.job_id=? AND saved.spreadsheet_id=?
    AND substr(saved.transaction_date,1,7)=? AND ${schema}`;
  const base=[parkedAuditAction,grantId,binding,roundId,jobId,book,month];
  const observe=async()=>{
    if(!stable())return null;
    const result=await db.prepare(`SELECT grant.worker_version,step.stage_index,pause.projection,
      (SELECT p.state ${journalSource} ${journalScope}) AS projection_state,
      (SELECT i.preimage_digest ${journalSource} JOIN stable_expense_projection_preimages i
        ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type AND i.entity_id=p.entity_id AND i.projection=p.projection
        AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name AND i.source_version=p.source_version AND i.source_digest=p.source_digest
        ${journalScope} AND p.state='VERIFIED') AS preimage_digest
      ${lineage} WHERE ${scope} AND sent.send_token IS NOT NULL LIMIT 2`).bind(...base).all<Receipt>();
    const row=result.results?.[0];
    if(!stable()||!result.success||result.results?.length!==1||!row||!pilotUuid.test(row.worker_version))return null;
    const complete=row.projection_state==='VERIFIED'&&digest.test(row.preimage_digest??'');
    if(!complete&&row.projection_state!=='IN_FLIGHT')return null;
    return {state:complete?'VERIFIED' as const:'IN_FLIGHT' as const,roundId,jobId,stageIndex:row.stage_index,
      projection:row.projection,sendWorkerVersion:row.worker_version,...(complete?{preimageSha256:row.preimage_digest}: {})};
  };
  const known=await observe();
  if(known)return known;
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_B_PROJECTION_SEND_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'b-projection-send-writer',writer]),sendToken=crypto.randomUUID();
  const live=`SELECT step.operation_token,step.lease_token,step.epoch_id,step.stage_index,pause.projection,pause.item_id,j.entity_key,j.trace_id,
      step.paused_stamp AS notice_stamp,step.notice_identity,step.notice_style,saved.source_revision,daily.source_digest,grant.expires_at
    ${lineage} JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=saved.source_revision
    JOIN expense_events e ON e.expense_id=j.entity_key AND e.trace_id=j.trace_id AND e.version=1 AND e.status='CONFIRMED'
      AND e.transaction_date=saved.transaction_date AND substr(e.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours')
    JOIN stable_workbook_claims c ON c.spreadsheet_id=saved.spreadsheet_id AND c.operation_token=step.operation_token AND c.state='HELD'
      AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity
    WHERE ${scope} AND grant.worker_version=? AND grant.writer_sha256=? AND grant.revoked_at IS NULL
      AND grant.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND pause.revoked_at IS NULL AND pause.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND round.state='OPEN' AND epoch.state='ARMED' AND op.state='ADMITTED'
      AND step.released_at IS NULL AND j.status='PROCESSING' AND j.lease_token=step.lease_token
      AND j.serial_provenance_version=1 AND j.serial_lease_generation=step.stage_index+2 AND j.attempt_count=step.stage_index+2
      AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation f WHERE f.singleton=1 AND julianday(audit.created_at)>=julianday(f.activated_at))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots other WHERE other.round_id=round.round_id AND other.audit_id<>saved.audit_id)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims other WHERE other.spreadsheet_id IS NOT c.spreadsheet_id OR other.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations other WHERE other.state='ADMITTED'
        AND (other.epoch_id IS NOT op.epoch_id OR other.operation_token IS NOT op.operation_token))
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':1'
        AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(`${live} AND sent.send_token IS NULL
    AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.spreadsheet_id=saved.spreadsheet_id AND w.entity_type='EXPENSE'
      AND w.entity_id=(${entity}) AND w.projection=pause.projection)`).bind(...args).all<Candidate>();
  const target=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!target||!valid()||!digest.test(target.notice_style))return unavailable;
  const exact=`WHERE operation_token=? AND lease_token=? AND epoch_id=? AND source_revision=? AND source_digest=?
    AND notice_stamp=? AND notice_identity=? AND notice_style=? AND expires_at=?`;
  const pinned=[target.operation_token,target.lease_token,target.epoch_id,target.source_revision,target.source_digest,target.notice_stamp,
    target.notice_identity,target.notice_style,target.expires_at];
  const owned=`SELECT 1 FROM (${live} AND (sent.send_token IS NULL OR sent.send_token=? AND sent.finished_at IS NULL)) ${exact}`;
  const owns=[...args,sendToken,...pinned];
  const dispatch=`SELECT 1 FROM (${live} AND sent.send_token=? AND sent.finished_at IS NULL
    AND EXISTS(SELECT 1 ${journalSource} ${journalScope} AND p.state='IN_FLIGHT')) ${exact}`;
  const authorize=async(sql=owned)=>valid()&&(await db.prepare(sql).bind(...owns).first())!==null&&valid();
  const scopes=()=>[db.prepare(`SELECT CASE WHEN EXISTS(${owned}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...owns)];
  const reserve=db.prepare(`INSERT INTO issue348_uat_b_projection_sends(operation_token,grant_id,send_token,started_at)
    VALUES(?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(target.operation_token,grantId,sendToken);
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:target.entity_key,entityVersion:1,traceId:target.trace_id};
  try{
    const source=await readStableExpenseSource(sheets,job,target.lease_token,target.operation_token);
    if(!source||source.revision!==target.source_revision||source.digest!==target.source_digest||!await authorize())return unavailable;
    if(target.projection==='DETAIL'&&(!target.item_id||planStableExpenseProjections(source).details[target.stage_index-1]?.itemId!==target.item_id))
      return unavailable;
    const budget=new ReviewRequestBudget(48,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const paused=async()=>await stableNoticeStyleFingerprint(sheets,target.notice_identity,'พักแก้ไฟล์',target.notice_stamp,
      budget,true,ids.legacyDailyId,authorize,oauth)===target.notice_style;
    await writeCarrierLedgerUnderClaim(sheets,job,target.lease_token,target.operation_token,source,target.projection,
      target.item_id??undefined,undefined,budget,{authorize,authorizeRead:authorize,paused,guards:scopes,
        reserveIntent:[reserve],authorizeDispatch:()=>authorize(dispatch)});
  }catch{/* Preserve the canonical journal and this invocation's intent after ambiguity. */}
  try{
    await db.prepare(`UPDATE issue348_uat_b_projection_sends SET finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE operation_token=? AND grant_id=? AND send_token=? AND finished_at IS NULL`)
      .bind(target.operation_token,grantId,sendToken).run();
  }catch{/* A later proof can wait for the exact original lease to expire. */}
  return await observe()??unknown;
}
