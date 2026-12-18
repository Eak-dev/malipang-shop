import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {proveDailyProviderPostimage} from '../sheets/exact-daily-provider-proof';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {parkedAuditAction} from '../sheets/parked-notice-adoption';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {prepareStableExpensePreimage,stableExpensePreimageDigest} from '../sheets/stable-expense-preimage';
import {readReviewedDailyExpenseSource} from '../sheets/stable-expense-source';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import type {SheetsSyncJob} from '../types';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatBDailyProofEnv extends UatCutoverEnv { ISSUE348_UAT_B_DAILY_PROOF_ENABLED?:string }
type Scope={roundId:string;jobId:string;binding:string;grantId:string;month:string};
type Evidence={operation_token:string;sheet_id:number;sheet_name:string;source_version:number;source_digest:string;marker:string;
  target_row:number;before_rows:number;before_columns:number;before_digest:string;payload_digest:string;notice_stamp:string;
  notice_identity:string;projection_state:string;expense_id:string;trace_id:string;lease_token:string;epoch_id:string;
  source_revision:number;notice_style:string;claim_state:'HELD'|'REVIEW';expires_at:string};
const sha=/^[a-f0-9]{64}$/;
const notReady={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_b_daily_proof_grant_insert','issue348_uat_b_daily_proof_grant_revoke','issue348_uat_b_daily_proof_grant_no_delete',
  'issue348_uat_b_daily_proof_insert','issue348_uat_b_daily_proof_no_update','issue348_uat_b_daily_proof_no_delete'))=6
  AND ${stableSourceIntegrity}`;

export async function controlUatBDailyProof(readOnly:boolean,env:UatBDailyProofEnv,input:Scope){
  const {roundId,jobId,binding,grantId,month}=input;
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,jobId,grantId].every(value=>pilotUuid.test(value))||
    !sha.test(binding)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())return notReady;
  const bound=`FROM issue348_uat_b_daily_proof_grants grant
    JOIN issue348_uat_b_daily_sends sent ON sent.grant_id=grant.send_grant_id
    JOIN issue348_uat_b_daily_send_grants send ON send.grant_id=sent.grant_id AND send.binding_sha256=grant.binding_sha256
    JOIN issue348_uat_b_adoption_receipts adoption ON adoption.grant_id=send.adoption_grant_id AND adoption.claim_token=sent.operation_token
      AND adoption.worker_version=send.worker_version AND adoption.lease_generation=1
    JOIN issue348_uat_b_adoption_grants adopted ON adopted.grant_id=adoption.grant_id AND adopted.binding_sha256=grant.binding_sha256
    JOIN issue348_uat_binding_guard marker ON marker.singleton=1 AND marker.binding_sha256=grant.binding_sha256
    JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=adoption.audit_id AND saved.round_id=adoption.round_id
      AND saved.job_id=adoption.job_id AND saved.worker_version=adoption.worker_version AND saved.epoch_id=adoption.epoch_id
      AND substr(saved.transaction_date,1,7)=send.transaction_month
    JOIN serial_pilot_rounds r ON r.round_id=saved.round_id AND r.recovery_of IS NULL
    JOIN serial_pilot_round_bindings b ON b.round_id=r.round_id AND b.spreadsheet_id=saved.spreadsheet_id
    JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.job_id=saved.job_id AND i.ordinal=0
    JOIN admin_audit a ON a.id=adoption.audit_id AND a.entity_key=adoption.job_id AND a.reason=b.fingerprint
      AND a.action=? AND json_extract(a.before_json,'$.book')=saved.spreadsheet_id
      AND json_extract(a.after_json,'$.token')=sent.operation_token AND json_extract(a.after_json,'$.version')=saved.worker_version
      AND json_extract(a.after_json,'$.roundId')=r.round_id AND json_extract(a.after_json,'$.epoch')=adoption.epoch_id
    JOIN stable_recovery_epochs epoch ON epoch.epoch_id=adoption.epoch_id AND epoch.spreadsheet_id=saved.spreadsheet_id
    JOIN sync_jobs j ON j.job_id=saved.job_id AND j.entity_type=epoch.target_type AND j.entity_key=epoch.target_key
      AND j.entity_version=epoch.target_version AND j.entity_type='EXPENSE' AND j.entity_version=1
    JOIN stable_projection_writes w ON w.spreadsheet_id=saved.spreadsheet_id AND w.entity_type=j.entity_type
      AND w.entity_id=j.entity_key AND w.source_version=j.entity_version AND w.operation_token=sent.operation_token AND w.projection='DAILY'
    JOIN continuous_daily_write_evidence e ON e.spreadsheet_id=w.spreadsheet_id AND e.entity_id=w.entity_id
      AND e.operation_token=w.operation_token AND e.sheet_id=w.sheet_id AND e.sheet_name=w.sheet_name
      AND e.source_version=w.source_version AND e.source_digest=w.source_digest
    JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=w.spreadsheet_id AND m.entity_id=w.entity_id AND m.sheet_id=w.sheet_id
      AND m.operation_token=w.operation_token AND m.source_version=w.source_version AND m.marker=e.marker`;
  const scope=`grant.grant_id=? AND grant.binding_sha256=? AND send.transaction_month=? AND r.round_id=? AND j.job_id=?
    AND saved.spreadsheet_id=? AND ${integrity}`;
  const base=[parkedAuditAction,grantId,binding,month,roundId,jobId,book];
  const observe=async()=>{
    if(!stable())return null;
    const result=await db.prepare(`SELECT grant.worker_version,receipt.proof_sha256 ${bound}
      JOIN issue348_uat_b_daily_proofs receipt ON receipt.grant_id=grant.grant_id AND receipt.operation_token=w.operation_token
        AND receipt.source_revision=saved.source_revision
      JOIN stable_expense_projection_preimages p ON p.spreadsheet_id=w.spreadsheet_id AND p.entity_type=w.entity_type
        AND p.entity_id=w.entity_id AND p.projection=w.projection AND p.sheet_id=w.sheet_id AND p.sheet_name=w.sheet_name
        AND p.source_version=w.source_version AND p.source_digest=w.source_digest
      WHERE ${scope} AND w.state='VERIFIED' LIMIT 2`).bind(...base).all<{worker_version:string;proof_sha256:string}>();
    const row=result.results?.[0];
    return stable()&&result.success&&result.results?.length===1&&row&&pilotUuid.test(row.worker_version)&&sha.test(row.proof_sha256)
      ?{state:'VERIFIED' as const,roundId,jobId,proofWorkerVersion:row.worker_version,proofSha256:row.proof_sha256}:null;
  };
  const known=await observe();
  if(known)return known;
  if(readOnly)return unknown;
  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_B_DAILY_PROOF_ENABLED==='true'&&env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&
    env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key&&env.ISSUE348_UAT_CUTOVER_TABS===tabs;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return notReady;
  const writerHash=await serialUatDigest([serialUatNamespace,'b-daily-proof-writer',writer]);
  const live=`SELECT w.operation_token,w.sheet_id,w.sheet_name,w.source_version,w.source_digest,w.state AS projection_state,
    e.marker,e.target_row,e.before_rows,e.before_columns,e.before_digest,e.payload_digest,c.notice_stamp,c.notice_identity,c.state AS claim_state,
    j.entity_key AS expense_id,j.trace_id,adoption.lease_token,saved.epoch_id,saved.source_revision,json_extract(a.before_json,'$.style') AS notice_style,grant.expires_at
    ${bound} JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=saved.source_revision
    JOIN expense_events x ON x.expense_id=j.entity_key AND x.trace_id=j.trace_id AND x.version=1 AND x.status='CONFIRMED'
      AND x.transaction_date=saved.transaction_date
    JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=saved.spreadsheet_id AND cut.state='ACTIVE'
      AND cut.continuous_sheet_id=w.sheet_id AND cut.continuous_sheet_name=w.sheet_name AND cut.legacy_sheet_id=adopted.notice_sheet_id
    JOIN stable_workbook_claims c ON c.spreadsheet_id=saved.spreadsheet_id AND c.operation_token=sent.operation_token
      AND c.notice_stamp=json_extract(a.before_json,'$.stamp') AND c.notice_identity=json_extract(a.before_json,'$.identity')
    JOIN stable_recovery_operations op ON op.epoch_id=epoch.epoch_id AND op.operation_token=c.operation_token AND op.state='ADMITTED'
    WHERE ${scope} AND grant.worker_version=? AND grant.writer_sha256=? AND grant.revoked_at IS NULL
      AND grant.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND j.attempt_count=1 AND j.serial_provenance_version=1 AND j.serial_lease_generation=adoption.lease_generation
      AND ((c.state='HELD' AND c.phase='PILOT_ADOPTED' AND c.review_reason IS NULL AND j.status='PROCESSING' AND j.last_error IS NULL
           AND j.lease_token=adoption.lease_token AND j.lease_until IS NOT NULL
           AND (sent.accepted_at IS NOT NULL OR sent.finished_at IS NOT NULL OR j.lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')))
        OR (c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='UAT_B_DAILY_PROOF_PENDING'
          AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.lease_token IS NULL AND j.lease_until IS NULL))
      AND r.state='OPEN' AND epoch.state='ARMED' AND w.state='IN_FLIGHT'
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation fence WHERE fence.singleton=1 AND julianday(a.created_at)>=julianday(fence.activated_at))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots other WHERE other.round_id=r.round_id AND other.audit_id<>saved.audit_id)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims other WHERE other.spreadsheet_id IS NOT c.spreadsheet_id OR other.operation_token IS NOT c.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations other WHERE other.state='ADMITTED'
        AND (other.epoch_id IS NOT op.epoch_id OR other.operation_token IS NOT op.operation_token))
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':1'
        AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const match=await db.prepare(live).bind(...args).all<Evidence>();
  const row=match.success&&match.results?.length===1?match.results[0]:null;
  if(!row||!valid()||!sha.test(row.notice_style))return notReady;
  const selected=`SELECT 1 FROM (${live}) WHERE operation_token=? AND claim_state=? AND source_revision=? AND marker=?
    AND before_digest=? AND payload_digest=? AND notice_stamp=? AND notice_identity=? AND notice_style=? AND expires_at=?`;
  const pins=(state:string)=>[...args,row.operation_token,state,row.source_revision,row.marker,row.before_digest,row.payload_digest,
    row.notice_stamp,row.notice_identity,row.notice_style,row.expires_at];
  const auth=async()=>valid()&&(await db.prepare(selected).bind(...pins('REVIEW')).first())!==null&&valid();
  const guard=(state:string)=>db.prepare(`SELECT CASE WHEN EXISTS(${selected}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...pins(state));
  const changed=()=>db.prepare(requireChange);
  try{
    if(row.claim_state==='HELD'){
      try{
        await db.batch([guard('HELD'),
          db.prepare(`UPDATE stable_workbook_claims SET state='REVIEW',phase='OPERATION',review_reason='UAT_B_DAILY_PROOF_PENDING'
            WHERE spreadsheet_id=? AND operation_token=? AND state='HELD' AND phase='PILOT_ADOPTED'`).bind(book,row.operation_token),changed(),
          db.prepare(`UPDATE sync_jobs SET status='REVIEW',last_error='STABLE_SYNC_REVIEW',lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,
            updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='PROCESSING' AND lease_token=?`)
            .bind(jobId,row.lease_token),changed()]);
      }catch{/* Re-read the same committed hold after an uncertain D1 response. */}
    }
    if(!await auth())return unknown;
    const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
      SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
      SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
    });
    const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:row.expense_id,entityVersion:1,traceId:row.trace_id};
    const source=await readReviewedDailyExpenseSource(sheets,job,row.operation_token);
    if(!source||source.revision!==row.source_revision||source.digest!==row.source_digest||!await auth())return unknown;
    const budget=new ReviewRequestBudget(48,'invocation'),oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease,authorizeRead:auth,authorizeOnceWithOAuthLease:true} as const;
    const paused=async()=>await stableNoticeStyleFingerprint(sheets,row.notice_identity,'พักแก้ไฟล์',row.notice_stamp,budget,true,
      ids.legacyDailyId,auth,oauthLease)===row.notice_style;
    if(!await paused())return unknown;
    // The scoped authority rechecks both the revision trigger set and its
    // original value, so provider subreads cannot admit a new source revision.
    const view=await proveDailyProviderPostimage(sheets,job,row.operation_token,row,source,{sheet:row.sheet_name,sheetId:row.sheet_id},
      policy,valid,async()=>await auth()?source:null,paused,'either',()=>{},true,undefined,{legacySheetId:ids.legacyDailyId});
    const cells=view?.snapshot.formula[row.target_row-1];
    if(!cells||!await auth())return unknown;
    const digest=await stableExpensePreimageDigest(cells,row.before_columns);
    const proof=await serialUatDigest([serialUatNamespace,'b-daily-proof',binding,roundId,jobId,month,row.operation_token,
      row.source_revision,row.source_digest,row.marker,row.before_digest,row.payload_digest,digest]);
    const image=prepareStableExpensePreimage(db,{book,entity:row.expense_id,projection:'DAILY',sheetId:row.sheet_id,sheetName:row.sheet_name,
      version:1,sourceDigest:row.source_digest,width:row.before_columns},digest);
    await db.batch([guard('REVIEW'),
      db.prepare(`UPDATE stable_projection_writes SET state='VERIFIED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE spreadsheet_id=? AND operation_token=? AND entity_type='EXPENSE' AND entity_id=? AND projection='DAILY'
          AND source_version=1 AND state='IN_FLIGHT' AND source_digest=? AND sheet_id=? AND sheet_name=?`)
        .bind(book,row.operation_token,row.expense_id,row.source_digest,row.sheet_id,row.sheet_name),changed(),image,changed(),
      db.prepare(`INSERT INTO issue348_uat_b_daily_proofs VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
        .bind(row.operation_token,grantId,row.source_revision,proof),changed()]);
  }catch{/* A positive retained receipt is the only evidence of proof commit. */}
  return await observe()??unknown;
}
