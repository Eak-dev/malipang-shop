import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {parkedAuditAction} from '../sheets/parked-notice-adoption';
import {insertDailyExpenseUnderClaim} from '../sheets/insert-daily-writer';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {readStableExpenseSource} from '../sheets/stable-expense-source';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import type {SheetsSyncJob} from '../types';
import {parseUatCutoverTabs,uatReadAuthorization,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatBDailySendEnv extends UatCutoverEnv {
  ISSUE348_UAT_B_DAILY_SEND_ENABLED?:string;
}
type Input={roundId:string;jobId:string;binding:string;grantId:string;month:string;dropAcknowledgement?:true};
type SendEvidence={worker_version:string;state:'IN_FLIGHT'|'ACCEPTED'|null};
type Live={operation:string;lease:string;expense:string;trace:string;revision:number;date:string;expires:string;
  identity:string;stamp:string;style:string};
const digest=/^[a-f0-9]{64}$/;
const notReady={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const integrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
  'issue348_uat_b_adoption_grant_insert','issue348_uat_b_adoption_grant_revoke','issue348_uat_b_adoption_grant_no_delete',
  'issue348_uat_b_adoption_receipt_insert','issue348_uat_b_adoption_receipt_no_update','issue348_uat_b_adoption_receipt_no_delete',
  'issue348_uat_b_daily_send_grant_insert','issue348_uat_b_daily_send_grant_revoke','issue348_uat_b_daily_send_grant_no_delete',
  'issue348_uat_b_daily_send_insert','issue348_uat_b_daily_send_accept','issue348_uat_b_daily_send_no_delete'))=12`;

// Use the canonical intent, marker and payload evidence from the same operation.
const journal=`FROM stable_projection_writes w
  JOIN continuous_daily_write_evidence d ON d.spreadsheet_id=w.spreadsheet_id AND d.entity_id=w.entity_id
    AND d.sheet_id=w.sheet_id AND d.sheet_name=w.sheet_name AND d.source_version=w.source_version
    AND d.source_digest=w.source_digest AND d.operation_token=w.operation_token
  JOIN atomic_daily_marker_reservations marker ON marker.spreadsheet_id=w.spreadsheet_id AND marker.entity_id=w.entity_id
    AND marker.sheet_id=w.sheet_id AND marker.source_version=w.source_version AND marker.operation_token=w.operation_token
    AND marker.marker=d.marker
  WHERE w.entity_type='EXPENSE' AND w.projection='DAILY' AND w.source_version=1`;

/** Issue one DAILY insert from the exact adopted B. This helper is internal to
 * the isolated UAT Worker. Both outcomes still need independent readback. */
export async function controlUatBDailySend(readOnly:boolean,env:UatBDailySendEnv,input:Input){
  const {roundId,jobId,binding,grantId,month}=input;
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId;
  if(!db||!book||!dbId||![dbId,roundId,jobId,grantId].every(value=>pilotUuid.test(value))||
    !digest.test(binding)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||
    await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())return notReady;
  const bound=`FROM issue348_uat_b_daily_send_grants g
    JOIN issue348_uat_b_adoption_receipts p ON p.grant_id=g.adoption_grant_id AND p.worker_version=g.worker_version
    JOIN issue348_uat_b_adoption_grants adoption ON adoption.grant_id=p.grant_id AND adoption.binding_sha256=g.binding_sha256
      AND adoption.round_id=p.round_id AND adoption.job_id=p.job_id AND adoption.audit_id=p.audit_id
      AND adoption.claim_token=p.claim_token AND adoption.worker_version=p.worker_version
    JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=g.binding_sha256
    JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=p.audit_id AND saved.job_id=p.job_id
      AND saved.round_id=p.round_id AND saved.epoch_id=p.epoch_id AND saved.worker_version=p.worker_version
      AND substr(saved.transaction_date,1,7)=g.transaction_month
    JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.recovery_of IS NULL
    JOIN serial_pilot_round_bindings rb ON rb.round_id=r.round_id AND rb.spreadsheet_id=saved.spreadsheet_id
    JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.job_id=p.job_id AND i.ordinal=0
    JOIN admin_audit a ON a.id=p.audit_id AND a.entity_key=p.job_id AND a.reason=rb.fingerprint
      AND json_extract(a.before_json,'$.book')=rb.spreadsheet_id AND json_extract(a.after_json,'$.token')=p.claim_token
      AND json_extract(a.after_json,'$.roundId')=r.round_id AND json_extract(a.after_json,'$.epoch')=p.epoch_id
      AND json_extract(a.after_json,'$.version')=p.worker_version
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=saved.spreadsheet_id AND e.target_type='EXPENSE' AND e.target_version=1
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version`;
  const scope=`g.grant_id=? AND g.binding_sha256=? AND g.transaction_month=? AND r.round_id=? AND j.job_id=?
    AND e.spreadsheet_id=? AND a.action=? AND ${integrity}`;
  const scopeArgs=[grantId,binding,month,roundId,jobId,book,parkedAuditAction];
  const read=async()=>{
    if(!stable())return null;
    const result=await db.prepare(`SELECT s.operation_token,g.worker_version,
      CASE WHEN s.accepted_at IS NULL THEN 'IN_FLIGHT' WHEN EXISTS(SELECT 1 ${journal}
        AND w.operation_token=s.operation_token AND w.spreadsheet_id=e.spreadsheet_id AND w.entity_id=j.entity_key
        AND w.state IN ('IN_FLIGHT','REVIEW','VERIFIED')) THEN 'ACCEPTED' END AS state
      ${bound} JOIN issue348_uat_b_daily_sends s ON s.operation_token=p.claim_token AND s.grant_id=g.grant_id
      WHERE ${scope}`).bind(...scopeArgs).all<SendEvidence>();
    if(result.success!==true||!result.results||result.results.length>1||!stable())throw Error('B_DAILY_SEND_READ_UNVERIFIED');
    const receipt=result.results[0];
    if(!receipt)return null;
    if(!pilotUuid.test(receipt.worker_version)||!receipt.state)throw Error('B_DAILY_SEND_RECEIPT_UNVERIFIED');
    return {state:receipt.state,roundId,jobId,sendWorkerVersion:receipt.worker_version};
  };
  try{
    const seen=await read();
    if(seen)return seen;
    if(readOnly)return unknown;
    const version=env.CF_VERSION_METADATA?.id,writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL;
    const key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
    const ids=parseUatCutoverTabs(tabs);
    const valid=()=>stable()&&env.CF_VERSION_METADATA?.id===version&&env.ISSUE348_UAT_B_DAILY_SEND_ENABLED==='true'&&
      env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key&&env.ISSUE348_UAT_CUTOVER_TABS===tabs;
    if(!version||!pilotUuid.test(version)||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!ids||!valid())return notReady;
    const writerHash=await serialUatDigest([serialUatNamespace,'b-daily-send-writer',writer]);
    const live=`SELECT p.claim_token AS operation,p.lease_token AS lease,j.entity_key AS expense,j.trace_id AS trace,
      saved.source_revision AS revision,saved.transaction_date AS date,g.expires_at AS expires,
      c.notice_identity AS identity,c.notice_stamp AS stamp,json_extract(a.before_json,'$.style') AS style ${bound}
      JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=saved.source_revision
      JOIN expense_events src ON src.expense_id=j.entity_key AND src.version=1 AND src.status='CONFIRMED' AND src.transaction_date=saved.transaction_date
      JOIN stable_workbook_claims c ON c.spreadsheet_id=e.spreadsheet_id AND c.operation_token=p.claim_token AND c.state='HELD'
        AND c.phase='PILOT_ADOPTED' AND c.notice_identity=json_extract(a.before_json,'$.identity') AND c.notice_stamp=json_extract(a.before_json,'$.stamp')
      JOIN stable_recovery_operations op ON op.epoch_id=e.epoch_id AND op.operation_token=p.claim_token AND op.state='ADMITTED'
      JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=e.spreadsheet_id AND pace.last_admission_ms=p.pacing_admitted_ms
      JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=e.spreadsheet_id AND cut.state='ACTIVE'
        AND cut.legacy_sheet_id=adoption.notice_sheet_id AND cut.legacy_sheet_id=json_extract(c.notice_identity,'$[0]')
      WHERE ${scope} AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
        AND g.worker_version=? AND g.writer_sha256=? AND g.revoked_at IS NULL AND adoption.revoked_at IS NULL
        AND g.transaction_month=strftime('%Y-%m','now','+7 hours') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND r.state='OPEN' AND e.state='ARMED' AND j.status='PROCESSING' AND j.attempt_count=1
        AND j.serial_provenance_version=1 AND j.serial_lease_generation=p.lease_generation AND j.lease_token=p.lease_token
        AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND ${stableSourceIntegrity}
        AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation x WHERE x.singleton=1 AND julianday(a.created_at)>=julianday(x.activated_at))
        AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
        AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots other WHERE other.round_id=r.round_id AND other.audit_id<>a.id)
        AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.job_key='EXPENSE:'||j.entity_key||':1' AND f.status='OPEN')`;
    const args=[...scopeArgs,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,version,writerHash];
    const matches=await db.prepare(live).bind(...args).all<Live>();
    const row=matches.success&&matches.results?.length===1?matches.results[0]:null;
    if(!row||!pilotUuid.test(row.operation)||!pilotUuid.test(row.lease)||!row.identity||!row.stamp||!digest.test(row.style)||!valid())return notReady;
    const selected=`EXISTS(SELECT 1 FROM (${live}) WHERE operation=? AND lease=? AND revision=? AND expires=? AND identity=? AND stamp=? AND style=?)`;
    const pins=[...args,row.operation,row.lease,row.revision,row.expires,row.identity,row.stamp,row.style];
    const sendToken=crypto.randomUUID();
    const open=`${selected} AND NOT EXISTS(SELECT 1 FROM issue348_uat_b_daily_sends WHERE operation_token=? OR grant_id=?)
      AND NOT EXISTS(SELECT 1 FROM stable_projection_writes WHERE spreadsheet_id=? AND entity_id=? AND entity_type='EXPENSE')`;
    const openArgs=[...pins,row.operation,grantId,book,row.expense];
    const preflight=`${selected} AND NOT EXISTS(SELECT 1 FROM issue348_uat_b_daily_sends
      WHERE operation_token=? AND (send_token IS NOT ? OR finished_at IS NOT NULL))`;
    const owns=`${selected} AND EXISTS(SELECT 1 FROM issue348_uat_b_daily_sends
      WHERE operation_token=? AND grant_id=? AND send_token=? AND accepted_at IS NULL AND finished_at IS NULL)`;
    const ownedArgs=[...pins,row.operation,grantId,sendToken];
    const assertOwned=()=>db.prepare(`SELECT CASE WHEN ${owns} THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...ownedArgs);
    const authorize=async()=>valid()&&(await db.prepare(`SELECT 1 AS ok WHERE ${preflight}`)
      .bind(...pins,row.operation,sendToken).first<{ok:number}>())?.ok===1&&valid();
    const reserve=()=>db.prepare(`INSERT INTO issue348_uat_b_daily_sends(operation_token,grant_id,send_token,started_at)
      VALUES(?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(row.operation,grantId,sendToken);
    const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
      SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
      SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
    });
    const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:row.expense,entityVersion:1,traceId:row.trace};
    const dailyTitle=sheets.CONTINUOUS_DAILY_SHEET!;
    try{
      const source=await readStableExpenseSource(sheets,job,row.lease,row.operation);
      if(!source||source.revision!==row.revision||source.expense.transaction_date!==row.date||!digest.test(source.digest)||!valid())return await read()??unknown;
      const exactJournal=`EXISTS(SELECT 1 ${journal} AND w.spreadsheet_id=? AND w.entity_id=? AND w.operation_token=?
        AND w.sheet_id=? AND w.sheet_name=? AND w.source_digest=? AND w.state='IN_FLIGHT')`;
      const journalArgs=[book,row.expense,row.operation,ids.dailyId,dailyTitle,source.digest];
      const authorizeDispatch=async()=>valid()&&(await db.prepare(`SELECT 1 AS ok WHERE ${owns} AND ${exactJournal}`)
        .bind(...ownedArgs,...journalArgs).first<{ok:number}>())?.ok===1&&valid();
      const budget=new ReviewRequestBudget(48,'invocation');
      await insertDailyExpenseUnderClaim(sheets,job,row.lease,row.operation,source,dailyTitle,ids.dailyId,undefined,budget,{
        authorize,authorizeRead:uatReadAuthorization(authorize,valid,Date.parse(row.expires)),
        intentGuard:db.prepare(`SELECT CASE WHEN ${open} THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...openArgs),
        reserveIntent:[reserve(),db.prepare(requireChange)],
        ownsPause:async policy=>await stableNoticeStyleFingerprint(sheets,row.identity,'พักแก้ไฟล์',row.stamp,budget,true,
          ids.legacyDailyId,policy.authorizeRead,policy.oauthLease)===row.style,
        authorizeDispatch,
        accepted:async()=>{
          // This callback runs only after the canonical writer validates Google's reply.
          // In the selected synthetic case, stop before recording its acceptance.
          if(input.dropAcknowledgement)throw Error('ISSUE348_UAT_B_ACK_WITHHELD');
          const mark=db.prepare(`UPDATE issue348_uat_b_daily_sends SET accepted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE operation_token=? AND grant_id=? AND accepted_at IS NULL AND ${exactJournal}`)
            .bind(row.operation,grantId,...journalArgs);
          const result=await db.batch([assertOwned(),mark,db.prepare(requireChange)]);
          if(!valid()||result.length!==3||result.some(entry=>entry.success!==true))throw Error('B_DAILY_SEND_ACK_UNVERIFIED');
        },
      });
    }catch{/* Durable canonical evidence is authoritative after a lost response. */}
    if(stable())await db.prepare(`UPDATE issue348_uat_b_daily_sends SET finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE operation_token=? AND grant_id=? AND send_token=? AND finished_at IS NULL`)
      .bind(row.operation,grantId,sendToken).run().catch(()=>null);
    return await read()??unknown;
  }catch{return await read().catch(()=>null)??unknown;}
}
