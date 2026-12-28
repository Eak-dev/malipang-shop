import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {normalExpenseEpochStatements} from '../sheets/continuous-normal-recovery';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {parkedAuditAction,serialAuditAction} from '../sheets/parked-notice-adoption';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {bFinalCloseIntegrity,bFinalCloseLineage} from './issue348-serial-b-final-close';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatReserveCEnv extends UatCutoverEnv {
  ISSUE348_UAT_C_RESERVATION_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Target={b_audit_id:string;epoch_id:string;old_token:string;ready_stamp:string;notice_identity:string;notice_style:string;
  b_close_token:string;proof_sha256:string;source_revision:number;expires_at:string};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END";
const integrity=`(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_c_reservation_grant_insert','issue348_uat_c_reservation_grant_revoke','issue348_uat_c_reservation_grant_no_delete',
  'issue348_uat_c_reservation_insert','issue348_uat_c_reservation_no_update','issue348_uat_c_reservation_no_delete',
  'serial_pilot_snapshot_insert_guard','serial_pilot_snapshot_audit','serial_pilot_snapshot_no_update','serial_pilot_snapshot_no_delete',
  'serial_pilot_fence_reservation'))=11 AND ${bFinalCloseIntegrity}`;
const lineage=`${bFinalCloseLineage}
  JOIN issue348_uat_c_reservation_grants authority ON authority.b_close_token=receipt.operation_token
    AND authority.binding_sha256=permit.binding_sha256 AND authority.round_id=round.round_id AND authority.predecessor_job_id=j.job_id
  JOIN serial_pilot_round_items next ON next.round_id=round.round_id AND next.job_id=authority.successor_job_id AND next.ordinal=1
  JOIN sync_jobs child ON child.job_id=next.job_id AND child.entity_type='EXPENSE' AND child.entity_version=1
  JOIN expense_events child_source ON child_source.expense_id=child.entity_key AND child_source.trace_id=child.trace_id
    AND child_source.version=child.entity_version AND child_source.status='CONFIRMED'`;

export async function controlUatReserveC(readOnly:boolean,env:UatReserveCEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||!digest.test(binding)||!digest.test(fingerprint)||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())
    return unavailable;
  const scope=`authority.grant_id=? AND authority.binding_sha256=? AND round.round_id=? AND j.job_id=? AND child.job_id=? AND child.entity_key=?
    AND saved.spreadsheet_id=? AND round_book.fingerprint=? AND substr(saved.transaction_date,1,7)=?
    AND substr(child_source.transaction_date,1,7)=? AND permit.grant_id=initial.grant_id AND receipt.verified_at IS NOT NULL
    AND op.state='VERIFIED' AND epoch.state='COMPLETE' AND j.status='COMPLETED' AND j.last_error IS NULL
    AND j.lease_token IS NULL AND j.lease_until IS NULL AND ${integrity}`;
  const base=[parkedAuditAction,grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month,month];
  const read=async()=>{
    if(!stable())return null;
    const result=await db.prepare(`SELECT successor.worker_version
      ${lineage} JOIN issue348_uat_c_reservations c ON c.round_id=round.round_id AND c.grant_id=authority.grant_id
        AND c.b_close_token=receipt.operation_token
      JOIN serial_pilot_reservation_snapshots successor ON successor.audit_id=c.successor_audit_id AND successor.round_id=round.round_id
        AND successor.job_id=child.job_id AND successor.epoch_id=c.successor_epoch_id AND successor.spreadsheet_id=saved.spreadsheet_id
        AND successor.worker_version=authority.worker_version
      JOIN admin_audit edge ON edge.id=successor.audit_id AND edge.action=? AND edge.entity_key=child.job_id AND edge.reason=round_book.fingerprint
        AND json_extract(edge.before_json,'$.predecessorJobId')=j.job_id AND json_extract(edge.before_json,'$.proof')=receipt.proof_sha256
        AND json_extract(edge.after_json,'$.roundId')=round.round_id AND json_extract(edge.after_json,'$.epoch')=successor.epoch_id
      JOIN stable_recovery_epochs child_epoch ON child_epoch.epoch_id=successor.epoch_id AND child_epoch.spreadsheet_id=successor.spreadsheet_id
        AND child_epoch.target_type='EXPENSE' AND child_epoch.target_key=child.entity_key AND child_epoch.target_version=child.entity_version
      JOIN continuous_normal_recovery_admissions admission ON admission.epoch_id=child_epoch.epoch_id AND admission.spreadsheet_id=child_epoch.spreadsheet_id
        AND admission.expense_id=child.entity_key AND admission.source_version=child.entity_version
      WHERE ${scope} LIMIT 2`).bind(parkedAuditAction,serialAuditAction,...base.slice(1)).all<{worker_version:string}>();
    const observed=result.results?.[0];
    return stable()&&result.success&&result.results?.length===1&&observed&&pilotUuid.test(observed.worker_version)
      ?{state:'RESERVED' as const,roundId,jobId:cJobId,predecessorJobId:bJobId,reservationWorkerVersion:observed.worker_version}:null;
  };
  const prior=await read();
  if(prior)return prior;
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_C_RESERVATION_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'c-reservation-writer',writer]);
  const live=`SELECT audit.id AS b_audit_id,epoch.epoch_id,json_extract(audit.before_json,'$.oldToken') AS old_token,receipt.ready_stamp,
      step.notice_identity,step.notice_style,receipt.operation_token AS b_close_token,receipt.proof_sha256,saved.source_revision,authority.expires_at
    ${lineage}
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=saved.source_revision
    JOIN serial_source_provenance_activation source ON source.singleton=1 AND source.spreadsheet_id=saved.spreadsheet_id
      AND source.namespace=child_source.serial_source_namespace
    JOIN serial_job_provenance_activation job_ready ON job_ready.singleton=1 AND job_ready.spreadsheet_id=source.spreadsheet_id
    JOIN continuous_daily_post_cutover_expenses born ON born.spreadsheet_id=source.spreadsheet_id AND born.expense_id=child.entity_key
    WHERE ${scope} AND authority.worker_version=? AND authority.writer_sha256=? AND authority.revoked_at IS NULL
      AND authority.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND round.state='OPEN'
      AND substr(child_source.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours')
      AND child.status='PENDING' AND child.attempt_count=0 AND child.serial_provenance_version=1 AND child.serial_lease_generation=0
      AND child.lease_token IS NULL AND child.lease_until IS NULL AND child.last_error IS NULL AND (child.next_attempt_at IS NULL OR child.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation f WHERE f.singleton=1 AND julianday(audit.created_at)>=julianday(f.activated_at))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots other WHERE other.round_id=round.round_id AND other.audit_id<>saved.audit_id)
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_c_reservations c WHERE c.round_id=round.round_id OR c.b_close_token=receipt.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.state IN ('ARMED','REVIEW'))
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.state='ADMITTED')`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(live).bind(...args).all<Target>();
  const target=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!target||!valid()||!digest.test(target.notice_style)||!digest.test(target.proof_sha256)||!pilotUuid.test(target.old_token))return await read()??unavailable;
  const pinned=`SELECT 1 FROM (${live}) WHERE b_audit_id=? AND epoch_id=? AND old_token=? AND ready_stamp=? AND notice_identity=?
    AND notice_style=? AND b_close_token=? AND proof_sha256=? AND source_revision=? AND expires_at=?`;
  const exact=[...args,target.b_audit_id,target.epoch_id,target.old_token,target.ready_stamp,target.notice_identity,target.notice_style,
    target.b_close_token,target.proof_sha256,target.source_revision,target.expires_at];
  const authorize=async()=>valid()&&(await db.prepare(pinned).bind(...exact).first())!==null&&valid();
  const sheets=uatWorkbookCutoverEnv(db,book,writer,key,ids);
  try{
    if(!await authorize())return await read()??unavailable;
    const budget=new ReviewRequestBudget(12,'invocation'),oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
    if(await stableNoticeStyleFingerprint(sheets,target.notice_identity,'พร้อมแก้ไข',target.ready_stamp,budget,true,ids.legacyDailyId,
       authorize,oauthLease)!==target.notice_style||!await authorize())return await read()??unavailable;
    const auditId='issue296:serial:'+bJobId,childEpoch='normal_pilot296_'+crypto.randomUUID(),now=new Date().toISOString();
    const before=JSON.stringify({book,oldToken:target.old_token,predecessorJobId:bJobId,proof:target.proof_sha256,
      verifiedCloseToken:target.b_close_token,stamp:target.ready_stamp,identity:target.notice_identity,style:target.notice_style,revision:target.source_revision});
    const after=JSON.stringify({version,epoch:childEpoch,roundId});
    const [arm,admit]=normalExpenseEpochStatements(sheets,childEpoch,now,cJobId,target.epoch_id);
    const mustChange=()=>db.prepare(requireOne);
    await db.batch([db.prepare(`SELECT CASE WHEN EXISTS(${pinned}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...exact),
      db.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(auditId,serialAuditAction,cJobId,fingerprint,before,after,now),mustChange(),
      arm!,mustChange(),admit!,mustChange(),
      db.prepare('INSERT INTO issue348_uat_c_reservations VALUES(?,?,?,?,?,?)')
        .bind(roundId,grantId,auditId,childEpoch,target.b_close_token,now),mustChange()]);
  }catch{/* The same sealed C edge is the only positive reservation evidence. */}
  return await read()??unknown;
}
