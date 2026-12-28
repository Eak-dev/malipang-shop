import type {SheetsSyncJob} from '../types';
import {firstSerialExpenseLeaseStatement} from '../sheets/sync';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {parkedAuditAction,parkedSourceJoins} from '../sheets/parked-notice-adoption';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableRecoveryAdmissionStatement} from '../sheets/stable-recovery-admission';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {stablePacingAdmissionStatements,STABLE_SHEETS_ADMISSION_GAP_MS} from '../sheets/stable-sheet-pacing';
import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export type UatAdoptionEnv=UatCutoverEnv & {ISSUE348_UAT_B_ADOPTION_ENABLED?:string};
type BAdoptionPin={roundId:string;jobId:string;binding:string;grantId:string};
const integrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
  'issue348_uat_b_adoption_grant_insert','issue348_uat_b_adoption_grant_revoke','issue348_uat_b_adoption_grant_no_delete',
  'issue348_uat_b_adoption_receipt_insert','issue348_uat_b_adoption_receipt_no_update','issue348_uat_b_adoption_receipt_no_delete'))=6`;
const d1Milliseconds="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";

async function bindingMatches(dbId:string|undefined,workbook:string|undefined,binding:string){
  return !!dbId&&pilotUuid.test(dbId)&&!!workbook&&/^[A-Za-z0-9_-]{20,128}$/.test(workbook)&&
    digest.test(binding)&&await serialUatDigest([serialUatNamespace,dbId,workbook])===binding;
}

type BAdoptionInput=BAdoptionPin & {job:SheetsSyncJob;
  fingerprint:string;workerVersion:string;isolationSha256:string;expiresAt:string};
type BPause={token:string;epoch:string;audit:string;stamp:string;identity:string;style:string};
const digest=/^[a-f0-9]{64}$/;

/** Internal UAT takeover of the exact first unleased B.
 * The reservation records the pause already applied by A. Recheck it on its
 * approved tab, then atomically pace and lease B, attach the hold, admit recovery and retain a receipt.
 * This helper only reads Sheets. Its result is evidence for a later approved
 * stage and confers no authority to send data or release a notice. */
export async function adoptUatReservedBPause(env:UatAdoptionEnv,input:BAdoptionInput):Promise<'ADOPTED'|'NOT_READY'|'UNCERTAIN'>{
  const {roundId,jobId,grantId,binding,fingerprint,workerVersion,isolationSha256,expiresAt}=input;
  const {kind,entityType,entityKey,entityVersion,traceId}=input.job;
  const db=env.UAT_DB,workbook=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const ids=parseUatCutoverTabs(tabs),version=env.CF_VERSION_METADATA?.id;
  const valid=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===workbook&&env.ISSUE348_UAT_D1_ID===dbId&&
    env.ISSUE348_UAT_CUTOVER_TABS===tabs&&env.CF_VERSION_METADATA?.id===version&&env.ISSUE348_UAT_B_ADOPTION_ENABLED==='true'&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!db||!ids||!workbook||!version||version!==workerVersion||![version,roundId,jobId,grantId].every(value=>pilotUuid.test(value))||
    ![binding,fingerprint,isolationSha256].every(value=>digest.test(value))||!Number.isFinite(Date.parse(expiresAt))||
    kind!=='SHEETS_SYNC'||entityType!=='EXPENSE'||entityVersion!==1||!entityKey||!traceId||
    !writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return 'NOT_READY';
  if(!await bindingMatches(dbId,workbook,binding)||!valid())return 'NOT_READY';
  const writerHash=await serialUatDigest([serialUatNamespace,'b-adoption-writer',writer]);
  const sheets={...uatWorkbookCutoverEnv(db,workbook,writer,key,ids),SERIAL_JOB_PROVENANCE_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true'};
  const live=`SELECT c.operation_token AS token, ep.epoch_id AS epoch, a.id AS audit, json_extract(a.before_json,'$.stamp') AS stamp,
      json_extract(a.before_json,'$.identity') AS identity,json_extract(a.before_json,'$.style') AS style
    FROM admin_audit a ${parkedSourceJoins}
    JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=a.id AND saved.job_id=j.job_id AND saved.epoch_id=ep.epoch_id
      AND saved.spreadsheet_id=w.spreadsheet_id AND saved.worker_version=json_extract(a.after_json,'$.version')
    JOIN serial_pilot_rounds r ON r.round_id=saved.round_id AND r.round_id=json_extract(a.after_json,'$.roundId')
      AND r.state='OPEN' AND r.recovery_of IS NULL
    JOIN serial_pilot_round_bindings p ON p.round_id=r.round_id AND p.spreadsheet_id=w.spreadsheet_id AND p.fingerprint=a.reason
    JOIN serial_pilot_round_items item ON item.round_id=r.round_id AND item.job_id=j.job_id AND item.ordinal=0
    JOIN issue348_uat_b_adoption_grants g ON g.round_id=r.round_id AND g.job_id=j.job_id AND g.worker_version=saved.worker_version
      AND g.audit_id=saved.audit_id AND g.claim_token=json_extract(a.after_json,'$.token')
      AND g.notice_sheet_id=json_extract(json_extract(a.before_json,'$.identity'),'$[0]')
    JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=g.binding_sha256
    JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=w.spreadsheet_id AND cut.state='ACTIVE'
      AND cut.legacy_sheet_id=g.notice_sheet_id AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
    JOIN stable_source_revision sr ON sr.singleton=1 AND sr.revision=saved.source_revision AND sr.revision=json_extract(a.before_json,'$.revision')
    JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status='CONFIRMED' AND e.transaction_date=saved.transaction_date
    JOIN stable_workbook_claims c ON c.spreadsheet_id=w.spreadsheet_id AND c.operation_token=json_extract(a.after_json,'$.token')
      AND c.state='HELD' AND c.phase='PILOT_RESERVED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
    JOIN serial_pilot_round_fence_activation fence ON fence.singleton=1 AND julianday(a.created_at)>=julianday(fence.activated_at)
    JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=w.spreadsheet_id AND ${d1Milliseconds}-pace.last_admission_ms>=?
    WHERE a.action=? AND a.id='issue296:parked:'||json_extract(a.before_json,'$.oldToken') AND a.reason=?
      AND ep.state='ARMED' AND r.round_id=? AND w.spreadsheet_id=? AND j.job_id=? AND j.entity_key=? AND j.trace_id=?
      AND j.entity_type='EXPENSE' AND j.entity_version=1 AND j.status='PENDING' AND j.attempt_count=0
      AND j.serial_lease_generation=0 AND j.serial_provenance_version=1 AND j.lease_token IS NULL AND j.lease_until IS NULL
      AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND g.grant_id=? AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=? AND g.isolation_sha256=? AND g.expires_at=?
      AND g.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at AND ${integrity} AND ${stableSourceIntegrity}
      AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
        ('serial_pilot_fence_reservation','serial_pilot_fence_audit_no_replace','serial_pilot_fence_audit_no_update','serial_pilot_fence_audit_no_delete',
         'serial_pilot_snapshot_insert_guard','serial_pilot_snapshot_audit','serial_pilot_snapshot_no_update','serial_pilot_snapshot_no_delete'))=8
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.status='OPEN' AND f.job_key='EXPENSE:'||j.entity_key||':1')
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_b_adoption_receipts receipt WHERE receipt.audit_id=a.id)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=ep.epoch_id OR o.operation_token=c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots next WHERE next.round_id=r.round_id AND next.audit_id<>a.id)
    LIMIT 2`;
  const args=[ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,STABLE_SHEETS_ADMISSION_GAP_MS,parkedAuditAction,fingerprint,roundId,workbook,jobId,
    entityKey,traceId,grantId,workerVersion,binding,writerHash,isolationSha256,expiresAt];
  let submitted=false;
  try{
    const rows=await db.prepare(live).bind(...args).all<BPause>();
    if(!valid()||rows.success!==true||rows.results?.length!==1)return 'NOT_READY';
    const pause=rows.results[0]!;
    if(!pilotUuid.test(pause.token)||!pause.stamp||!pause.identity||!digest.test(pause.style))return 'NOT_READY';
    const pinned=`WITH eligible AS (${live}) SELECT 1 AS ok FROM eligible WHERE (SELECT count(*) FROM eligible)=1
      AND token=? AND epoch=? AND audit=? AND stamp=? AND identity=? AND style=?`;
    const pin=[...args,pause.token,pause.epoch,pause.audit,pause.stamp,pause.identity,pause.style];
    const authorize=async()=>valid()&&(await db.prepare(pinned).bind(...pin).first<{ok:number}>())?.ok===1&&valid();
    const budget=new ReviewRequestBudget(8,'invocation');
    if(!await authorize())return 'NOT_READY';
    const oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
    if(await stableNoticeStyleFingerprint(sheets,pause.identity,'พักแก้ไฟล์',pause.stamp,budget,true,ids.legacyDailyId,authorize,oauthLease)!==pause.style||
      !valid())return 'NOT_READY';
    const identity={entityType,entityKey,entityVersion},now=Date.now();
    const pacing=stablePacingAdmissionStatements(sheets,identity,pause.token,now);
    const admit=stableRecoveryAdmissionStatement(sheets,identity,pause.token);
    const lease=firstSerialExpenseLeaseStatement(sheets,{kind,entityType,entityKey,entityVersion,traceId},jobId,now);
    if(!pacing||!admit||!lease)return 'NOT_READY';
    const requireChange=()=>db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok");
    const guard=db.prepare(`SELECT CASE WHEN EXISTS(${pinned}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...pin);
    const adoption=db.prepare(`UPDATE stable_workbook_claims SET phase='PILOT_ADOPTED',notice_stamp=?,notice_identity=?,
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE spreadsheet_id=? AND operation_token=? AND state='HELD'
      AND phase='PILOT_RESERVED' AND notice_stamp IS NULL AND notice_identity IS NULL
      AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=? AND o.epoch_id=? AND o.state='ADMITTED')`)
      .bind(pause.stamp,pause.identity,workbook,pause.token,pause.token,pause.epoch);
    const receipt=db.prepare(`INSERT INTO issue348_uat_b_adoption_receipts(grant_id,round_id,job_id,audit_id,claim_token,
      epoch_id,worker_version,lease_token,lease_generation,pacing_admitted_ms,adopted_at)
      VALUES(?,?,?,?,?,?,?,?,1,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
      .bind(grantId,roundId,jobId,pause.audit,pause.token,pause.epoch,version,lease.token,now);
    submitted=true;
    const statements=[guard,...pacing,requireChange(),lease.statement,requireChange(),admit,requireChange(),adoption,requireChange(),receipt,requireChange()];
    const result=await db.batch(statements);
    return valid()&&result.length===statements.length&&result.every(row=>row.success===true)?'ADOPTED':'UNCERTAIN';
  }catch{return submitted?'UNCERTAIN':'NOT_READY';}
}


/** D1-only history. A replacement Worker can see the original adoption,
 * even after grant revocation or lease expiry. This never grants ownership. */
export async function readUatBAdoption(env:UatCutoverEnv,input:BAdoptionPin){
  const {roundId,jobId,binding,grantId}=input;
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId;
  if(!db||![roundId,jobId,grantId].every(value=>pilotUuid.test(value))||
    !await bindingMatches(dbId,book,binding)||!stable())return null;
  try{
    const result=await db.prepare(`SELECT p.worker_version,p.claim_token,p.lease_token,p.lease_generation
      FROM issue348_uat_b_adoption_receipts p
      JOIN issue348_uat_b_adoption_grants g ON g.grant_id=p.grant_id AND g.round_id=p.round_id AND g.job_id=p.job_id
        AND g.audit_id=p.audit_id AND g.claim_token=p.claim_token AND g.worker_version=p.worker_version
      JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=g.binding_sha256
      JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=p.audit_id AND saved.round_id=p.round_id
        AND saved.job_id=p.job_id AND saved.epoch_id=p.epoch_id AND saved.worker_version=p.worker_version
      JOIN serial_pilot_round_items i ON i.round_id=p.round_id AND i.job_id=p.job_id AND i.ordinal=0
      JOIN admin_audit a ON a.id=p.audit_id AND a.action=? AND a.entity_key=p.job_id
        AND json_extract(a.after_json,'$.roundId')=p.round_id AND json_extract(a.after_json,'$.epoch')=p.epoch_id
        AND json_extract(a.after_json,'$.version')=p.worker_version AND json_extract(a.after_json,'$.token')=p.claim_token
        AND json_extract(json_extract(a.before_json,'$.identity'),'$[0]')=g.notice_sheet_id
      JOIN stable_recovery_operations o ON o.operation_token=p.claim_token AND o.epoch_id=p.epoch_id
      JOIN stable_recovery_epochs e ON e.epoch_id=o.epoch_id AND e.spreadsheet_id=saved.spreadsheet_id
      JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key
        AND j.entity_version=e.target_version AND j.serial_lease_generation>=p.lease_generation
      WHERE p.round_id=? AND p.job_id=? AND p.grant_id=? AND saved.spreadsheet_id=? AND b.binding_sha256=?
        AND ${integrity} LIMIT 2`).bind(parkedAuditAction,roundId,jobId,grantId,book,binding).all<{
          worker_version:string;claim_token:string;lease_token:string;lease_generation:number}>();
    const row=result.results?.[0];
    return stable()&&result.success&&result.results?.length===1&&row&&row.lease_generation===1&&
      [row.worker_version,row.claim_token,row.lease_token].every(value=>pilotUuid.test(value))?
      {state:'ADOPTED' as const,roundId,jobId,adoptionWorkerVersion:row.worker_version}:null;
  }catch{return null;}
}
