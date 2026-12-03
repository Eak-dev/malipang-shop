import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {batchUpdateSpreadsheetWithReply} from '../sheets/client';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {parkedAuditAction} from '../sheets/parked-notice-adoption';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeCompareAndSwapAcknowledged,stableNoticeCompareAndSwapRequests,stableNoticeStyleFingerprint,stableNoticeTimestamp} from '../sheets/stable-edit-notice';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatBDailyReadyEnv extends UatCutoverEnv { ISSUE348_UAT_B_DAILY_READY_ENABLED?:string }
type Scope={roundId:string;jobId:string;binding:string;grantId:string;month:string};
type Action='write'|'read'|'recover';
type Target={operation:string;epoch:string;original_stamp:string;notice_identity:string;style:string;proof_sha256:string;
  source_revision:number;ready_stamp:string|null;expires_at:string};
const digest=/^[a-f0-9]{64}$/;
const notReady={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const ready='พร้อมแก้ไข',paused='พักแก้ไฟล์';
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_b_daily_ready_grant_insert','issue348_uat_b_daily_ready_grant_revoke','issue348_uat_b_daily_ready_grant_no_delete',
  'issue348_uat_b_daily_ready_insert','issue348_uat_b_daily_ready_verify','issue348_uat_b_daily_ready_no_delete',
  'issue348_uat_b_daily_proof_insert','issue348_uat_b_daily_proof_no_update','issue348_uat_b_daily_proof_no_delete'))=9
  AND ${stableSourceIntegrity}`;

export async function controlUatBDailyReady(action:Action,env:UatBDailyReadyEnv,input:Scope){
  const {roundId,jobId,binding,grantId,month}=input;
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,jobId,grantId].every(value=>pilotUuid.test(value))||
    !digest.test(binding)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())return notReady;
  const bound=`FROM issue348_uat_b_daily_ready_grants grant
    JOIN issue348_uat_b_daily_proofs proof ON proof.grant_id=grant.proof_grant_id
    JOIN issue348_uat_b_daily_proof_grants approved ON approved.grant_id=proof.grant_id AND approved.binding_sha256=grant.binding_sha256
    JOIN issue348_uat_b_daily_sends sent ON sent.grant_id=approved.send_grant_id AND sent.operation_token=proof.operation_token
    JOIN issue348_uat_b_daily_send_grants send ON send.grant_id=sent.grant_id AND send.binding_sha256=grant.binding_sha256
    JOIN issue348_uat_b_adoption_receipts take ON take.grant_id=send.adoption_grant_id AND take.claim_token=proof.operation_token
    JOIN issue348_uat_b_adoption_grants adopt ON adopt.grant_id=take.grant_id AND adopt.binding_sha256=grant.binding_sha256
    JOIN issue348_uat_binding_guard bind ON bind.singleton=1 AND bind.binding_sha256=grant.binding_sha256
    JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=take.audit_id AND saved.round_id=take.round_id
      AND saved.job_id=take.job_id AND saved.epoch_id=take.epoch_id AND saved.source_revision=proof.source_revision
      AND substr(saved.transaction_date,1,7)=send.transaction_month
    JOIN serial_pilot_rounds r ON r.round_id=saved.round_id AND r.recovery_of IS NULL
    JOIN serial_pilot_round_bindings b ON b.round_id=r.round_id AND b.spreadsheet_id=saved.spreadsheet_id
    JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.job_id=saved.job_id AND i.ordinal=0
    JOIN admin_audit a ON a.id=saved.audit_id AND a.entity_key=saved.job_id AND a.action=? AND a.reason=b.fingerprint
      AND json_extract(a.before_json,'$.book')=saved.spreadsheet_id AND json_extract(a.after_json,'$.token')=proof.operation_token
      AND json_extract(a.after_json,'$.roundId')=saved.round_id AND json_extract(a.after_json,'$.epoch')=saved.epoch_id
      AND json_extract(a.after_json,'$.version')=saved.worker_version
    JOIN stable_recovery_epochs epoch ON epoch.epoch_id=saved.epoch_id AND epoch.spreadsheet_id=saved.spreadsheet_id
    JOIN sync_jobs j ON j.job_id=saved.job_id AND j.entity_type=epoch.target_type AND j.entity_key=epoch.target_key AND j.entity_version=epoch.target_version
      AND j.entity_type='EXPENSE' AND j.entity_version=1
    JOIN stable_recovery_operations op ON op.epoch_id=epoch.epoch_id AND op.operation_token=proof.operation_token
    JOIN stable_projection_writes w ON w.operation_token=proof.operation_token AND w.spreadsheet_id=saved.spreadsheet_id
      AND w.entity_id=j.entity_key AND w.entity_type=j.entity_type AND w.source_version=j.entity_version AND w.projection='DAILY' AND w.state='VERIFIED'
    JOIN stable_expense_projection_preimages p ON p.spreadsheet_id=w.spreadsheet_id AND p.entity_type=w.entity_type
      AND p.entity_id=w.entity_id AND p.projection=w.projection AND p.sheet_id=w.sheet_id AND p.sheet_name=w.sheet_name
      AND p.source_version=w.source_version AND p.source_digest=w.source_digest
    LEFT JOIN issue348_uat_b_daily_ready_receipts receipt ON receipt.operation_token=proof.operation_token
      AND receipt.proof_sha256=proof.proof_sha256 AND receipt.style_sha256=json_extract(a.before_json,'$.style')
    LEFT JOIN issue348_uat_b_daily_ready_grants initial ON initial.grant_id=receipt.grant_id AND initial.recovery_ready_stamp IS NULL
      AND initial.proof_grant_id=grant.proof_grant_id AND initial.binding_sha256=grant.binding_sha256`;
  const filter=`grant.grant_id=? AND grant.binding_sha256=? AND send.transaction_month=? AND r.round_id=? AND j.job_id=?
    AND saved.spreadsheet_id=? AND ${integrity}`;
  const base=[parkedAuditAction,grantId,binding,month,roundId,jobId,book];
  const read=async()=>{
    if(!stable())return null;
    const result=await db.prepare(`SELECT initial.worker_version AS ready_worker_version,
      CASE WHEN receipt.verified_at IS NULL THEN 'IN_FLIGHT'
        WHEN op.state='VERIFIED' AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=receipt.operation_token)
        THEN 'RELEASED' END AS state ${bound}
      WHERE ${filter} AND initial.grant_id IS NOT NULL
        AND (grant.grant_id=initial.grant_id OR grant.recovery_ready_stamp=receipt.ready_stamp) LIMIT 2`)
      .bind(...base).all<{ready_worker_version:string;state:'RELEASED'|'IN_FLIGHT'|null}>();
    const row=result.results?.[0];
    return stable()&&result.success&&result.results?.length===1&&row?.state&&pilotUuid.test(row.ready_worker_version)
      ?{state:row.state,roundId,jobId,readyWorkerVersion:row.ready_worker_version}:null;
  };
  const known=await read();
  if(known&&(known.state==='RELEASED'||action!=='recover'))return known;
  if(action==='read')return unknown;
  if(action==='recover'&&known?.state!=='IN_FLIGHT')return notReady;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_B_DAILY_READY_ENABLED==='true'&&env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&
    env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key&&env.ISSUE348_UAT_CUTOVER_TABS===tabs;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return notReady;
  const writerHash=await serialUatDigest([serialUatNamespace,'b-daily-ready-writer',writer]);
  const permitted=action==='recover'?`receipt.verified_at IS NULL AND initial.grant_id IS NOT NULL
     AND (grant.grant_id=initial.grant_id OR grant.recovery_ready_stamp=receipt.ready_stamp)`:
    `send.transaction_month=strftime('%Y-%m','now','+7 hours') AND grant.recovery_ready_stamp IS NULL
     AND (receipt.operation_token IS NULL OR initial.grant_id=grant.grant_id AND receipt.verified_at IS NULL)`;
  const live=`SELECT op.operation_token AS operation,op.epoch_id AS epoch,c.notice_stamp AS original_stamp,c.notice_identity,
     json_extract(a.before_json,'$.style') AS style,proof.proof_sha256,saved.source_revision,
     receipt.ready_stamp,grant.expires_at ${bound}
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=saved.source_revision
    JOIN expense_events x ON x.expense_id=j.entity_key AND x.trace_id=j.trace_id AND x.version=1 AND x.status='CONFIRMED'
      AND x.transaction_date=saved.transaction_date
    JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=saved.spreadsheet_id AND cut.state='ACTIVE'
      AND cut.continuous_sheet_id=w.sheet_id AND cut.continuous_sheet_name=w.sheet_name AND cut.legacy_sheet_id=adopt.notice_sheet_id
    JOIN stable_workbook_claims c ON c.spreadsheet_id=saved.spreadsheet_id AND c.operation_token=op.operation_token AND c.state='REVIEW'
      AND c.phase='OPERATION' AND c.review_reason='UAT_B_DAILY_PROOF_PENDING'
      AND c.notice_stamp=json_extract(a.before_json,'$.stamp') AND c.notice_identity=json_extract(a.before_json,'$.identity')
    WHERE ${filter} AND ${permitted} AND grant.worker_version=? AND grant.writer_sha256=?
      AND grant.revoked_at IS NULL AND grant.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND r.state='OPEN' AND epoch.state='ARMED' AND op.state='ADMITTED'
      AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.attempt_count=1
      AND j.serial_lease_generation=take.lease_generation AND j.lease_until IS NULL AND j.lease_token IS NULL
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation f WHERE f.singleton=1 AND julianday(a.created_at)>=julianday(f.activated_at))
      AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots other WHERE other.round_id=saved.round_id AND other.audit_id<>saved.audit_id)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims other WHERE other.spreadsheet_id IS NOT c.spreadsheet_id OR other.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations other WHERE other.state='ADMITTED'
        AND (other.epoch_id IS NOT op.epoch_id OR other.operation_token IS NOT op.operation_token))`;
  const params=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(live).bind(...params).all<Target>();
  const row=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!row||!valid()||!digest.test(row.style))return notReady;
  const anchored=`SELECT 1 FROM (${live}) WHERE operation=? AND epoch=? AND original_stamp=? AND notice_identity=? AND style=? AND proof_sha256=?
    AND source_revision=? AND expires_at=? AND ready_stamp IS ?`;
  const args=[...params,row.operation,row.epoch,row.original_stamp,row.notice_identity,row.style,row.proof_sha256,row.source_revision,row.expires_at];
  const authorize=async(stamp:string|null)=>valid()&&(await db.prepare(anchored).bind(...args,stamp).first())!==null&&valid();
  const guard=(stamp:string|null)=>db.prepare(`SELECT CASE WHEN EXISTS(${anchored}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args,stamp);
  const changed=()=>db.prepare(requireChange);
  const sheets=uatWorkbookCutoverEnv(db,book,writer,key,ids);
  const budget=new ReviewRequestBudget(28,'invocation');
  let expected=row.ready_stamp;
  try{
    if(!await authorize(expected))return notReady;
    const oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const notice=(value:string,stamp:string,stored:string|null)=>stableNoticeStyleFingerprint(sheets,row.notice_identity,value,stamp,
      budget,true,ids.legacyDailyId,()=>authorize(stored),oauth);
    if(action==='write'){
      if(expected)return await read()??unknown;
      const stamp=stableNoticeTimestamp();
      if(stamp===row.original_stamp||await notice(paused,row.original_stamp,null)!==row.style)return notReady;
      await db.batch([guard(null),db.prepare(`INSERT INTO issue348_uat_b_daily_ready_receipts(operation_token,grant_id,
        proof_sha256,style_sha256,ready_stamp,started_at) VALUES(?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
        .bind(row.operation,grantId,row.proof_sha256,row.style,stamp),changed()]);
      expected=stamp;
      try{
        if(!budget.reservePost(4)||!budget.reserveMutation())return await read()??unknown;
        const result=await batchUpdateSpreadsheetWithReply(sheets,stableNoticeCompareAndSwapRequests(ids.legacyDailyId,
          [paused,row.original_stamp],[ready,stamp]),async()=>{
            if(await notice(paused,row.original_stamp,stamp)!==row.style||!await authorize(stamp))throw Error('B_DAILY_READY_CHANGED');
          },budget,oauth);
        if(!stableNoticeCompareAndSwapAcknowledged(result))return await read()??unknown;
      }finally{budget.releaseMutation();budget.releasePost();}
    }
    if(!expected||await notice(ready,expected,expected)!==row.style||!await authorize(expected))return await read()??unknown;
    await db.batch([guard(expected),
      db.prepare(`UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE epoch_id=? AND operation_token=? AND state='ADMITTED'`).bind(row.epoch,row.operation),changed(),
      db.prepare(`UPDATE sync_jobs SET status='PENDING',last_error='STABLE_STAGE_CONTINUE',next_attempt_at=NULL,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='REVIEW' AND last_error='STABLE_SYNC_REVIEW'
        AND lease_token IS NULL AND lease_until IS NULL`).bind(jobId),changed(),
      db.prepare(`UPDATE issue348_uat_b_daily_ready_receipts SET verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
        verified_grant_id=? WHERE operation_token=? AND verified_at IS NULL`).bind(grantId,row.operation),changed(),
      db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='REVIEW'
        AND review_reason='UAT_B_DAILY_PROOF_PENDING'`).bind(book,row.operation),changed()]);
  }catch{/* Read the retained same intent after any uncertain response. */}
  return await read()??unknown;
}
