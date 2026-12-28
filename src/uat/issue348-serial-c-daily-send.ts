import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {insertDailyExpenseUnderClaim} from '../sheets/insert-daily-writer';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {readStableExpenseSource} from '../sheets/stable-expense-source';
import type {SheetsSyncJob} from '../types';
import {cDailyPauseIntegrity} from './issue348-serial-c-daily-pause';
import {parseUatCutoverTabs,uatReadAuthorization,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCDailySendEnv extends UatCutoverEnv {
  ISSUE348_UAT_C_DAILY_SEND_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Target={operation_token:string;lease_token:string;epoch_id:string;trace_id:string;
  notice_stamp:string;notice_identity:string;notice_style:string;source_revision:number;transaction_date:string;expires_at:string};
type Receipt={worker_version:string;predecessor_kind:'VERIFIED'|'PARKED';state:'ACCEPTED'|'IN_FLIGHT'};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END";
export const cDailySendIntegrity=`(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_c_daily_send_grant_insert','issue348_uat_c_daily_send_grant_revoke','issue348_uat_c_daily_send_grant_no_delete',
  'issue348_uat_c_daily_send_insert','issue348_uat_c_daily_send_mark','issue348_uat_c_daily_send_no_delete'))=6
  AND ${cDailyPauseIntegrity}`;
export const cDailySendLineage=`FROM issue348_uat_c_daily_send_grants send
  JOIN issue348_uat_c_daily_pauses p ON p.grant_id=send.pause_grant_id AND p.paused_stamp IS NOT NULL
  JOIN issue348_uat_c_daily_pause_grants permit ON permit.grant_id=p.grant_id AND permit.binding_sha256=send.binding_sha256
    AND permit.worker_version=send.worker_version
  JOIN issue348_uat_c_admission_roots c ON c.audit_id=p.c_audit_id AND c.round_id=p.round_id AND c.binding_sha256=send.binding_sha256
  JOIN issue348_uat_binding_guard marker ON marker.singleton=1 AND marker.binding_sha256=c.binding_sha256
  JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=c.spreadsheet_id AND cut.state='ACTIVE'
  JOIN sync_jobs j ON j.job_id=c.job_id AND j.entity_key=c.entity_key AND j.trace_id=c.trace_id AND j.entity_type='EXPENSE' AND j.entity_version=1
  LEFT JOIN issue348_uat_c_daily_sends sent ON sent.operation_token=p.operation_token AND sent.grant_id=send.grant_id`;
export const cDailyJournal=`FROM stable_projection_writes w
  JOIN continuous_daily_write_evidence e ON e.spreadsheet_id=w.spreadsheet_id AND e.entity_id=w.entity_id AND e.operation_token=w.operation_token
    AND e.sheet_id=w.sheet_id AND e.sheet_name=w.sheet_name AND e.source_version=w.source_version AND e.source_digest=w.source_digest
  JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=w.spreadsheet_id AND m.entity_id=w.entity_id AND m.sheet_id=w.sheet_id
    AND m.operation_token=w.operation_token AND m.source_version=w.source_version AND m.marker=e.marker
  WHERE w.spreadsheet_id=c.spreadsheet_id AND w.entity_id=c.entity_key AND w.operation_token=p.operation_token
    AND w.entity_type='EXPENSE' AND w.projection='DAILY' AND w.source_version=1 AND w.sheet_id=cut.continuous_sheet_id
    AND w.sheet_name=cut.continuous_sheet_name`;

export async function controlUatCDailySend(readOnly:boolean,env:UatCDailySendEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||
    !digest.test(binding)||!digest.test(fingerprint)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||
    await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())return unavailable;
  const scope=`send.grant_id=? AND c.binding_sha256=? AND c.round_id=? AND c.predecessor_job_id=? AND c.job_id=? AND c.entity_key=?
    AND c.spreadsheet_id=? AND c.fingerprint=? AND substr(c.transaction_date,1,7)=? AND ${cDailySendIntegrity}`;
  const base=[grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month];
  const read=async()=>{
    if(!stable())return null;
    const rows=await db.prepare(`SELECT send.worker_version,c.predecessor_kind,
      CASE WHEN sent.accepted_at IS NOT NULL THEN 'ACCEPTED' ELSE 'IN_FLIGHT' END AS state
      ${cDailySendLineage} WHERE ${scope} AND sent.send_token IS NOT NULL
      AND EXISTS(SELECT 1 ${cDailyJournal} AND w.state IN ('IN_FLIGHT','VERIFIED')) LIMIT 2`)
      .bind(...base).all<Receipt>();
    const row=rows.results?.[0];
    return stable()&&rows.success&&rows.results?.length===1&&row&&pilotUuid.test(row.worker_version)&&
      ['VERIFIED','PARKED'].includes(row.predecessor_kind)
      ?{state:row.state,roundId,jobId:cJobId,predecessorJobId:bJobId,predecessorState:row.predecessor_kind,
        sendWorkerVersion:row.worker_version}:null;
  };
  const prior=await read();
  if(prior)return prior;
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_C_DAILY_SEND_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'c-daily-send-writer',writer]),sendToken=crypto.randomUUID();
  const live=`SELECT p.operation_token,p.lease_token,c.epoch_id,c.trace_id,p.paused_stamp AS notice_stamp,c.notice_identity,c.notice_style,
      c.source_revision,c.transaction_date,send.expires_at
    ${cDailySendLineage}
    JOIN serial_pilot_rounds r ON r.round_id=c.round_id AND r.state='OPEN' AND r.recovery_of IS NULL
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=c.source_revision
    JOIN expense_events x ON x.expense_id=c.entity_key AND x.trace_id=c.trace_id AND x.version=1 AND x.status='CONFIRMED'
      AND x.transaction_date=c.transaction_date
    JOIN stable_recovery_epochs epoch ON epoch.epoch_id=c.epoch_id AND epoch.spreadsheet_id=c.spreadsheet_id AND epoch.state='ARMED'
    JOIN stable_workbook_claims claim ON claim.spreadsheet_id=c.spreadsheet_id AND claim.operation_token=p.operation_token AND claim.state='HELD'
      AND claim.phase='PILOT_ADOPTED' AND claim.notice_stamp=p.paused_stamp AND claim.notice_identity=c.notice_identity
    JOIN stable_recovery_operations op ON op.operation_token=claim.operation_token AND op.epoch_id=epoch.epoch_id AND op.state='ADMITTED'
    WHERE ${scope} AND send.worker_version=? AND send.writer_sha256=? AND send.revoked_at IS NULL
      AND send.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND permit.revoked_at IS NULL
      AND permit.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND substr(c.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours')
      AND j.status='PROCESSING' AND j.serial_provenance_version=1 AND j.attempt_count=1 AND j.serial_lease_generation=1
      AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND j.last_error IS NULL
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims other WHERE other.spreadsheet_id IS NOT claim.spreadsheet_id OR other.operation_token IS NOT claim.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations other WHERE other.state='ADMITTED'
        AND (other.epoch_id IS NOT op.epoch_id OR other.operation_token IS NOT op.operation_token))
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||c.entity_key||':1','EXPENSE:'||c.entity_key||':2'))`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const open=`${live} AND sent.send_token IS NULL AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w
    WHERE w.entity_type='EXPENSE' AND (w.entity_id=c.entity_key OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||'|'))`;
  const candidates=await db.prepare(open).bind(...args).all<Target>();
  const row=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!row||!valid()||!digest.test(row.notice_style))return await read()??unavailable;
  const exact=`WHERE operation_token=? AND lease_token=? AND epoch_id=? AND notice_stamp=? AND notice_identity=? AND notice_style=?
    AND source_revision=? AND transaction_date=? AND expires_at=?`;
  const pins=[row.operation_token,row.lease_token,row.epoch_id,row.notice_stamp,row.notice_identity,row.notice_style,
    row.source_revision,row.transaction_date,row.expires_at];
  const scoped=(extra:string)=>`SELECT 1 FROM (${live} AND (${extra})) ${exact}`;
  const pending=scoped('sent.send_token IS NULL OR sent.send_token=? AND sent.finished_at IS NULL');
  const holds='sent.send_token=? AND sent.finished_at IS NULL AND sent.accepted_at IS NULL';
  const owned=[...args,sendToken,...pins];
  const assert=(sql:string,bindings:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...bindings);
  const authorize=async()=>valid()&&(await db.prepare(pending).bind(...owned).first())!==null&&valid();
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:cExpenseId,entityVersion:1,traceId:row.trace_id};
  const budget=new ReviewRequestBudget(48,'invocation'),daily=sheets.CONTINUOUS_DAILY_SHEET!;
  try{
    const source=await readStableExpenseSource(sheets,job,row.lease_token,row.operation_token);
    if(!source||source.revision!==row.source_revision||source.expense.transaction_date!==row.transaction_date||!digest.test(source.digest)||!valid())
      return await read()??unavailable;
    const dispatch=scoped(`${holds} AND EXISTS(SELECT 1 ${cDailyJournal} AND w.source_digest=? AND w.state='IN_FLIGHT')`);
    const dispatchArgs=[...args,sendToken,source.digest,...pins];
    const authorizeDispatch=async()=>valid()&&(await db.prepare(dispatch).bind(...dispatchArgs).first())!==null&&valid();
    await insertDailyExpenseUnderClaim(sheets,job,row.lease_token,row.operation_token,source,daily,ids.dailyId,undefined,budget,{
      authorize,authorizeRead:uatReadAuthorization(authorize,valid,Date.parse(row.expires_at)),
      intentGuard:assert(`SELECT 1 FROM (${open}) ${exact}`,[...args,...pins]),
      reserveIntent:[db.prepare(`INSERT INTO issue348_uat_c_daily_sends(operation_token,grant_id,send_token,started_at)
        VALUES(?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(row.operation_token,grantId,sendToken),db.prepare(requireOne)],
      ownsPause:async policy=>await stableNoticeStyleFingerprint(sheets,row.notice_identity,'พักแก้ไฟล์',row.notice_stamp,budget,true,
        ids.legacyDailyId,policy.authorizeRead,policy.oauthLease)===row.notice_style,
      authorizeDispatch,
      accepted:async()=>{
        const results=await db.batch([assert(dispatch,dispatchArgs),db.prepare(`UPDATE issue348_uat_c_daily_sends
          SET accepted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE operation_token=? AND grant_id=? AND send_token=?
          AND accepted_at IS NULL AND finished_at IS NULL`).bind(row.operation_token,grantId,sendToken),db.prepare(requireOne)]);
        if(!valid()||results.length!==3||results.some(entry=>!entry.success))throw Error('C_DAILY_SEND_ACK_UNVERIFIED');
      },
    });
  }catch{/* Wait for the exact outcome of the original canonical intent. */}
  if(stable())await db.prepare(`UPDATE issue348_uat_c_daily_sends SET finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE operation_token=? AND grant_id=? AND send_token=? AND finished_at IS NULL`)
    .bind(row.operation_token,grantId,sendToken).run().catch(()=>null);
  return await read()??unknown;
}
