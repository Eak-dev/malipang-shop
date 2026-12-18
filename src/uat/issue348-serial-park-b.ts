import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {parkedAuditAction,parkedSourceJoins,serialAuditAction} from '../sheets/parked-notice-adoption';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatParkBEnv extends UatCutoverEnv {
  ISSUE348_UAT_PARK_B_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Target={b_audit_id:string;b_epoch_id:string;before_json:string;after_json:string;claim_token:string;original_stamp:string;
  notice_identity:string;notice_style:string;preimage:string;isolation_sha256:string;source_revision:number;expires_at:string};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END";
const integrity=`(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_parked_b_transfer_grant_insert','issue348_uat_parked_b_transfer_grant_revoke','issue348_uat_parked_b_transfer_grant_no_delete',
  'issue348_uat_parked_b_transfer_insert','issue348_uat_parked_b_transfer_no_update','issue348_uat_parked_b_transfer_no_delete',
  'serial_pilot_snapshot_insert_guard','serial_pilot_snapshot_audit','serial_pilot_snapshot_no_update','serial_pilot_snapshot_no_delete',
  'serial_pilot_fence_reservation'))=11 AND ${stableSourceIntegrity}`;

const lineage=`FROM admin_audit a ${parkedSourceJoins}
  JOIN serial_pilot_reservation_snapshots b ON b.audit_id=a.id AND b.job_id=j.job_id AND b.epoch_id=ep.epoch_id AND b.spreadsheet_id=w.spreadsheet_id
  JOIN serial_pilot_rounds round ON round.round_id=b.round_id AND round.recovery_of IS NULL
  JOIN serial_pilot_round_bindings bound ON bound.round_id=round.round_id AND bound.spreadsheet_id=b.spreadsheet_id AND bound.fingerprint=a.reason
  JOIN serial_pilot_round_items first ON first.round_id=round.round_id AND first.job_id=b.job_id AND first.ordinal=0
  JOIN serial_pilot_round_items next ON next.round_id=round.round_id AND next.ordinal=1
  JOIN sync_jobs child ON child.job_id=next.job_id AND child.entity_type='EXPENSE' AND child.entity_version=1
  JOIN expense_events child_source ON child_source.expense_id=child.entity_key AND child_source.trace_id=child.trace_id
    AND child_source.version=child.entity_version AND child_source.status='CONFIRMED'
  JOIN issue348_uat_parked_b_transfer_grants permit ON permit.b_audit_id=b.audit_id AND permit.successor_job_id=child.job_id
  JOIN issue348_uat_binding_guard uat ON uat.singleton=1 AND uat.binding_sha256=permit.binding_sha256`;
const untouched=`NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE' AND
  (p.entity_id IN (j.entity_key,child.entity_key) OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'
   OR substr(p.entity_id,1,length(child.entity_key)+1)=child.entity_key||'|'))
 AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p WHERE p.entity_type='EXPENSE' AND
  (p.entity_id IN (j.entity_key,child.entity_key) OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'
   OR substr(p.entity_id,1,length(child.entity_key)+1)=child.entity_key||'|'))
 AND NOT EXISTS(SELECT 1 FROM sheet_row_index idx WHERE idx.entity_key IN (j.entity_key,child.entity_key)
   OR substr(idx.entity_key,1,length(j.entity_key)+1)=j.entity_key||'|' OR substr(idx.entity_key,1,length(child.entity_key)+1)=child.entity_key||'|')
 AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents p WHERE p.entity_id IN (j.entity_key,child.entity_key))
 AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs n WHERE n.expense_id IN (j.entity_key,child.entity_key))
 AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches d WHERE d.expense_id IN (j.entity_key,child.entity_key))
 AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.job_key IN ('EXPENSE:'||j.entity_key||':1','EXPENSE:'||child.entity_key||':1'))
 AND NOT EXISTS(SELECT 1 FROM issue348_uat_b_adoption_receipts r WHERE r.job_id=j.job_id OR r.epoch_id=ep.epoch_id)
 AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=ep.epoch_id OR o.state='ADMITTED')`;

export async function controlUatParkB(readOnly:boolean,env:UatParkBEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||!digest.test(binding)||!digest.test(fingerprint)||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())
    return unavailable;
  const scope=`a.action=? AND permit.grant_id=? AND permit.binding_sha256=? AND round.round_id=? AND j.job_id=? AND child.job_id=?
    AND child.entity_key=? AND b.spreadsheet_id=? AND bound.fingerprint=? AND substr(b.transaction_date,1,7)=?
    AND substr(child_source.transaction_date,1,7)=? AND ${integrity}`;
  const base=[parkedAuditAction,grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month,month];
  const read=async()=>{
    if(!stable())return null;
    const rows=await db.prepare(`SELECT c.worker_version ${lineage}
      JOIN issue348_uat_parked_b_transfers saved ON saved.round_id=round.round_id AND saved.grant_id=permit.grant_id AND saved.b_audit_id=b.audit_id
      JOIN serial_pilot_reservation_snapshots c ON c.audit_id=saved.c_audit_id AND c.round_id=round.round_id AND c.job_id=child.job_id
        AND c.spreadsheet_id=b.spreadsheet_id AND c.worker_version=permit.worker_version AND c.source_revision=b.source_revision
      JOIN admin_audit edge ON edge.id=c.audit_id AND edge.action=? AND edge.entity_key=child.job_id AND edge.reason=bound.fingerprint
        AND json_extract(edge.before_json,'$.predecessorJobId')=j.job_id AND json_extract(edge.before_json,'$.proof')=saved.proof_sha256
        AND json_extract(edge.after_json,'$.roundId')=round.round_id AND json_extract(edge.after_json,'$.epoch')=c.epoch_id
        AND json_extract(edge.after_json,'$.token')=saved.claim_token
      JOIN stable_recovery_epochs child_epoch ON child_epoch.epoch_id=c.epoch_id AND child_epoch.spreadsheet_id=c.spreadsheet_id
        AND child_epoch.target_type='EXPENSE' AND child_epoch.target_key=child.entity_key AND child_epoch.target_version=child.entity_version
      JOIN continuous_normal_recovery_admissions admission ON admission.epoch_id=child_epoch.epoch_id AND admission.spreadsheet_id=child_epoch.spreadsheet_id
        AND admission.expense_id=child.entity_key AND admission.source_version=child.entity_version
      WHERE ${scope} AND ep.state='CLOSED' AND j.status='REVIEW' AND j.last_error='SERIAL_PILOT_B_REVIEW'
        AND j.attempt_count=0 AND j.serial_lease_generation=0 AND j.lease_until IS NULL AND j.lease_token IS NULL LIMIT 2`)
      .bind(serialAuditAction,...base).all<{worker_version:string}>();
    const row=rows.results?.[0];
    return stable()&&rows.success&&rows.results?.length===1&&row&&pilotUuid.test(row.worker_version)
      ?{state:'RESERVED' as const,roundId,jobId:cJobId,predecessorJobId:bJobId,predecessorState:'PARKED' as const,
        reservationWorkerVersion:row.worker_version}:null;
  };
  const prior=await read();
  if(prior)return prior;
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_PARK_B_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'park-b-writer',writer]);
  const live=`SELECT a.id AS b_audit_id,ep.epoch_id AS b_epoch_id,a.before_json,a.after_json,claim.operation_token AS claim_token,
    json_extract(a.before_json,'$.stamp') AS original_stamp,json_extract(a.before_json,'$.identity') AS notice_identity,
    json_extract(a.before_json,'$.style') AS notice_style,i.preimage_digest AS preimage,b.source_revision,permit.isolation_sha256,permit.expires_at
    ${lineage}
    JOIN stable_workbook_claims claim ON claim.spreadsheet_id=b.spreadsheet_id AND claim.operation_token=json_extract(a.after_json,'$.token')
      AND claim.state='HELD' AND claim.phase='PILOT_RESERVED' AND claim.notice_stamp IS NULL AND claim.notice_identity IS NULL AND claim.review_reason IS NULL
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=b.source_revision
    JOIN expense_events b_source ON b_source.expense_id=j.entity_key AND b_source.trace_id=j.trace_id AND b_source.status='CONFIRMED'
      AND b_source.version=1 AND b_source.transaction_date=b.transaction_date
    JOIN serial_source_provenance_activation source ON source.singleton=1 AND source.spreadsheet_id=b.spreadsheet_id
      AND source.namespace=b_source.serial_source_namespace AND source.namespace=child_source.serial_source_namespace
    JOIN serial_job_provenance_activation job_active ON job_active.singleton=1 AND job_active.spreadsheet_id=b.spreadsheet_id
    JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=b.spreadsheet_id AND post.expense_id=child.entity_key
    JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=b.spreadsheet_id AND cut.state='ACTIVE'
      AND cut.continuous_sheet_id=w.sheet_id AND cut.continuous_sheet_name=w.sheet_name
    WHERE ${scope} AND permit.worker_version=? AND permit.writer_sha256=? AND permit.revoked_at IS NULL
      AND permit.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND round.state='OPEN' AND ep.state='ARMED'
      AND j.status='PENDING' AND j.serial_provenance_version=1 AND j.attempt_count=0 AND j.serial_lease_generation=0
      AND j.last_error IS NULL AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')) AND j.lease_token IS NULL AND j.lease_until IS NULL
      AND child.status='PENDING' AND child.serial_provenance_version=1 AND child.attempt_count=0 AND child.serial_lease_generation=0
      AND child.last_error IS NULL AND (child.next_attempt_at IS NULL OR child.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')) AND child.lease_token IS NULL AND child.lease_until IS NULL
      AND substr(child_source.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours') AND cut.legacy_sheet_id=?
      AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation f WHERE f.singleton=1 AND julianday(a.created_at)>=julianday(f.activated_at))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots r WHERE r.round_id=round.round_id AND r.audit_id<>b.audit_id)
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_c_reservations c WHERE c.round_id=round.round_id)
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_parked_b_transfers t WHERE t.round_id=round.round_id)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id IS NOT claim.spreadsheet_id OR c.operation_token IS NOT claim.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs other WHERE other.epoch_id<>ep.epoch_id
        AND (other.state IN ('ARMED','REVIEW') OR other.target_key=child.entity_key AND other.target_version=child.entity_version))`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(`${live} AND ${untouched}`).bind(...args).all<Target>();
  const row=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!row||!valid()||![row.notice_style,row.preimage,row.isolation_sha256].every(v=>digest.test(v))||!pilotUuid.test(row.claim_token))
    return await read()??unavailable;
  const pinned=(query:string)=>`SELECT 1 FROM (${query}) WHERE b_audit_id=? AND b_epoch_id=? AND before_json=? AND after_json=? AND claim_token=?
    AND original_stamp=? AND notice_identity=? AND notice_style=? AND preimage=? AND source_revision=? AND isolation_sha256=? AND expires_at=?`;
  const exact=[...args,row.b_audit_id,row.b_epoch_id,row.before_json,row.after_json,row.claim_token,row.original_stamp,row.notice_identity,
    row.notice_style,row.preimage,row.source_revision,row.isolation_sha256,row.expires_at];
  const authorize=async()=>valid()&&(await db.prepare(pinned(`${live} AND ${untouched}`)).bind(...exact).first())!==null&&valid();
  const sheets=uatWorkbookCutoverEnv(db,book,writer,key,ids);
  try{
    if(!await authorize())return await read()??unavailable;
    const budget=new ReviewRequestBudget(12,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60000);
    if(await stableNoticeStyleFingerprint(sheets,row.notice_identity,'พักแก้ไฟล์',row.original_stamp,budget,true,ids.legacyDailyId,
      authorize,oauth)!==row.notice_style||!await authorize())return await read()??unavailable;
    const proof=await serialUatDigest([serialUatNamespace,'b-parked-transfer',binding,roundId,bJobId,cJobId,row.b_epoch_id,
      row.b_audit_id,row.source_revision,row.claim_token,row.preimage,row.notice_identity,row.original_stamp,row.notice_style,row.isolation_sha256]);
    const auditId='issue296:serial:'+bJobId,epoch='normal_pilot296_'+crypto.randomUUID(),now=new Date().toISOString();
    const change=()=>db.prepare(requireOne);
    const guard=(sql:string)=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END`);
    const absence=`SELECT 1 FROM sync_jobs j CROSS JOIN sync_jobs child CROSS JOIN stable_recovery_epochs ep
      WHERE j.job_id=? AND child.job_id=? AND ep.epoch_id=? AND (${untouched})`;
    await db.batch([guard(pinned(live)).bind(...exact),guard(absence).bind(bJobId,cJobId,row.b_epoch_id),
      db.prepare(`UPDATE sync_jobs SET status='REVIEW',last_error='SERIAL_PILOT_B_REVIEW',next_attempt_at=NULL,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='PENDING' AND attempt_count=0 AND serial_lease_generation=0
        AND lease_token IS NULL AND lease_until IS NULL`).bind(bJobId),change(),
      db.prepare("UPDATE stable_recovery_epochs SET state='REVIEW',updated_at=? WHERE epoch_id=? AND state='ARMED'")
        .bind(now,row.b_epoch_id),change(),
      db.prepare("UPDATE stable_recovery_epochs SET state='CLOSED',updated_at=? WHERE epoch_id=? AND state='REVIEW'")
        .bind(now,row.b_epoch_id),change(),
      db.prepare(`INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at)
        VALUES(?,?,'ARMED','EXPENSE',?,1,?,?)`).bind(epoch,book,cExpenseId,now,now),change(),
      db.prepare(`INSERT INTO continuous_normal_recovery_admissions(epoch_id,spreadsheet_id,expense_id,source_version,created_at)
        VALUES(?,?,?,1,?)`).bind(epoch,book,cExpenseId,now),change(),
      db.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
        SELECT ?,?,?,?,json_set(before_json,'$.predecessorJobId',?,'$.proof',?),
          json_object('epoch',?,'version',?,'roundId',?,'token',?,'uatParked',1),?
        FROM admin_audit WHERE id=? AND before_json=? AND after_json=?`)
        .bind(auditId,serialAuditAction,cJobId,fingerprint,bJobId,proof,epoch,version,roundId,row.claim_token,now,row.b_audit_id,row.before_json,row.after_json),change(),
      db.prepare('INSERT INTO issue348_uat_parked_b_transfers VALUES(?,?,?,?,?,?,?)')
        .bind(roundId,grantId,row.b_audit_id,auditId,row.claim_token,proof,now),change()]);
  }catch{/* The immutable edge is the only positive outcome. */}
  return await read()??unknown;
}
