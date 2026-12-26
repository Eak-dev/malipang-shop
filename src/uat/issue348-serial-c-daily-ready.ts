import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {settleBReadyNotice as settleUatReadyNotice} from './issue348-serial-b-ready-notice';
import {cDailyProofIntegrity,cDailyProofLineage} from './issue348-serial-c-daily-proof';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCDailyReadyEnv extends UatCutoverEnv {
  ISSUE348_UAT_C_DAILY_READY_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Action='read'|'write'|'recover';
type Target={operation_token:string;epoch_id:string;original_stamp:string;notice_identity:string;notice_style:string;
  source_revision:number;proof_sha256:string;ready_stamp:string|null;expires_at:string};
type Receipt={worker_version:string;predecessor_kind:'VERIFIED'|'PARKED';state:'IN_FLIGHT'|'RELEASED'|null};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END";
export const cDailyReadyIntegrity=`(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_c_daily_ready_grant_insert','issue348_uat_c_daily_ready_grant_revoke','issue348_uat_c_daily_ready_grant_no_delete',
  'issue348_uat_c_daily_ready_insert','issue348_uat_c_daily_ready_verify','issue348_uat_c_daily_ready_no_delete'))=6
  AND ${cDailyProofIntegrity}`;
export const cDailyReadyLineage=`${cDailyProofLineage}
  JOIN issue348_uat_c_daily_proofs proved ON proved.grant_id=proof.grant_id AND proved.operation_token=p.operation_token
    AND proved.source_revision=c.source_revision
  JOIN issue348_uat_c_daily_ready_grants authority ON authority.proof_grant_id=proved.grant_id AND authority.binding_sha256=c.binding_sha256
  JOIN stable_recovery_operations op ON op.operation_token=p.operation_token AND op.epoch_id=c.epoch_id
  JOIN stable_expense_projection_preimages image ON image.spreadsheet_id=w.spreadsheet_id AND image.entity_type=w.entity_type
    AND image.entity_id=w.entity_id AND image.projection=w.projection AND image.sheet_id=w.sheet_id AND image.sheet_name=w.sheet_name
    AND image.source_digest=w.source_digest AND image.source_version=w.source_version
  LEFT JOIN issue348_uat_c_daily_ready_receipts receipt ON receipt.operation_token=p.operation_token AND receipt.proof_sha256=proved.proof_sha256
  LEFT JOIN issue348_uat_c_daily_ready_grants initial ON initial.grant_id=receipt.grant_id AND initial.recovery_stamp IS NULL
    AND initial.proof_grant_id=proved.grant_id AND initial.binding_sha256=authority.binding_sha256`;

export async function controlUatCDailyReady(action:Action,env:UatCDailyReadyEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||
    !digest.test(binding)||!digest.test(fingerprint)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||
    await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())return unavailable;
  const scope=`authority.grant_id=? AND c.binding_sha256=? AND c.round_id=? AND c.predecessor_job_id=? AND c.job_id=? AND c.entity_key=?
    AND c.spreadsheet_id=? AND c.fingerprint=? AND substr(c.transaction_date,1,7)=? AND w.state='VERIFIED' AND ${cDailyReadyIntegrity}`;
  const base=[grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month];
  const retained=`initial.grant_id IS NOT NULL AND (authority.grant_id=initial.grant_id OR authority.recovery_stamp=receipt.ready_stamp)`;
  const read=async()=>{
    if(!stable())return null;
    const rows=await db.prepare(`SELECT initial.worker_version,c.predecessor_kind,
      CASE WHEN receipt.verified_at IS NULL THEN 'IN_FLIGHT'
        WHEN op.state='VERIFIED' AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims k WHERE k.operation_token=p.operation_token)
        THEN 'RELEASED' END AS state ${cDailyReadyLineage} WHERE ${scope} AND ${retained} LIMIT 2`).bind(...base).all<Receipt>();
    const row=rows.results?.[0];
    return stable()&&rows.success&&rows.results?.length===1&&row?.state&&pilotUuid.test(row.worker_version)&&['VERIFIED','PARKED'].includes(row.predecessor_kind)
      ?{state:row.state,roundId,jobId:cJobId,predecessorJobId:bJobId,predecessorState:row.predecessor_kind,readyWorkerVersion:row.worker_version}:null;
  };
  const prior=await read();
  if(prior&&(prior.state==='RELEASED'||action!=='recover'))return prior;
  if(action==='read')return unknown;
  if(action==='recover'&&prior?.state!=='IN_FLIGHT')return unavailable;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_C_DAILY_READY_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'c-daily-ready-writer',writer]);
  const allowed=action==='recover'?`receipt.verified_at IS NULL AND ${retained}`:
    `substr(c.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours') AND authority.recovery_stamp IS NULL
      AND (receipt.operation_token IS NULL OR initial.grant_id=authority.grant_id AND receipt.verified_at IS NULL)`;
  const live=`SELECT p.operation_token,c.epoch_id,p.paused_stamp AS original_stamp,c.notice_identity,c.notice_style,c.source_revision,
    proved.proof_sha256,receipt.ready_stamp,authority.expires_at
    ${cDailyReadyLineage}
    JOIN serial_pilot_rounds r ON r.round_id=c.round_id AND r.state='OPEN' AND r.recovery_of IS NULL
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=c.source_revision
    JOIN expense_events x ON x.expense_id=c.entity_key AND x.trace_id=c.trace_id AND x.version=1 AND x.status='CONFIRMED'
      AND x.transaction_date=c.transaction_date
    JOIN stable_recovery_epochs epoch ON epoch.epoch_id=c.epoch_id AND epoch.spreadsheet_id=c.spreadsheet_id AND epoch.state='ARMED'
    JOIN stable_workbook_claims claim ON claim.spreadsheet_id=c.spreadsheet_id AND claim.operation_token=p.operation_token
      AND claim.notice_stamp=p.paused_stamp AND claim.notice_identity=c.notice_identity AND claim.state='REVIEW'
      AND claim.phase='OPERATION' AND claim.review_reason='UAT_C_DAILY_PROOF_PENDING'
    WHERE ${scope} AND ${allowed} AND authority.worker_version=? AND authority.writer_sha256=? AND authority.revoked_at IS NULL
      AND authority.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND op.state='ADMITTED'
      AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.serial_provenance_version=1 AND j.serial_lease_generation=1
      AND j.attempt_count=1 AND j.lease_token IS NULL AND j.lease_until IS NULL
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims other WHERE other.spreadsheet_id IS NOT claim.spreadsheet_id OR other.operation_token IS NOT claim.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations other WHERE other.state='ADMITTED'
        AND (other.epoch_id IS NOT op.epoch_id OR other.operation_token IS NOT op.operation_token))`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(live).bind(...args).all<Target>();
  const row=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!row||!valid()||!digest.test(row.notice_style))return await read()??unavailable;
  const pinned=`SELECT 1 FROM (${live}) WHERE operation_token=? AND epoch_id=? AND original_stamp=? AND notice_identity=? AND notice_style=?
    AND source_revision=? AND proof_sha256=? AND expires_at=? AND ready_stamp IS ?`;
  const exact=[...args,row.operation_token,row.epoch_id,row.original_stamp,row.notice_identity,row.notice_style,row.source_revision,
    row.proof_sha256,row.expires_at];
  const authorize=async(stamp:string|null)=>valid()&&(await db.prepare(pinned).bind(...exact,stamp).first())!==null&&valid();
  const guard=(stamp:string|null)=>db.prepare(`SELECT CASE WHEN EXISTS(${pinned}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...exact,stamp);
  const change=()=>db.prepare(requireOne);
  const sheets=uatWorkbookCutoverEnv(db,book,writer,key,ids);
  try{
    const state=await settleUatReadyNotice({sheets,sheetId:ids.legacyDailyId,kind:action,stamp:row.ready_stamp,original:row.original_stamp,
      identity:row.notice_identity,style:row.notice_style,authorize,
      async reserve(stamp){
        await db.batch([guard(null),db.prepare(`INSERT INTO issue348_uat_c_daily_ready_receipts
          (operation_token,grant_id,proof_sha256,ready_stamp,started_at) VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
          .bind(row.operation_token,grantId,row.proof_sha256,stamp),change()]);
      },
      async finish(stamp){
        await db.batch([guard(stamp),
          db.prepare(`UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE operation_token=? AND epoch_id=? AND state='ADMITTED'`).bind(row.operation_token,row.epoch_id),change(),
          db.prepare(`UPDATE sync_jobs SET status='PENDING',last_error='STABLE_STAGE_CONTINUE',next_attempt_at=NULL,
            updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='REVIEW' AND last_error='STABLE_SYNC_REVIEW'
            AND lease_token IS NULL AND lease_until IS NULL`).bind(cJobId),change(),
          db.prepare(`UPDATE issue348_uat_c_daily_ready_receipts SET verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),verified_grant_id=?
            WHERE operation_token=? AND verified_at IS NULL`).bind(grantId,row.operation_token),change(),
          db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='REVIEW'
            AND review_reason='UAT_C_DAILY_PROOF_PENDING'`).bind(book,row.operation_token),change()]);
      },
    });
    if(state==='BLOCKED')return unavailable;
  }catch{/* Preserve the scoped intent after an uncertain provider or D1 response. */}
  return await read()??unknown;
}
