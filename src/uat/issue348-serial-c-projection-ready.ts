import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {cProjectionJournalScope,cProjectionJournalSource,cProjectionSendLineage} from './issue348-serial-c-projection-send';
import {settleBReadyNotice} from './issue348-serial-b-ready-notice';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCProjectionReadyEnv extends UatCutoverEnv {
  ISSUE348_UAT_C_PROJECTION_READY_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Action='read'|'write'|'recover';
type Projection='EXPENSE_RAW'|'DETAIL';
type Candidate={operation_token:string;epoch_id:string;original_stamp:string;notice_identity:string;notice_style:string;
  source_revision:number;preimage_sha256:string;ready_stamp:string|null;expires_at:string};
type Receipt={worker_version:string;predecessor_kind:'VERIFIED'|'PARKED';stage_index:number;projection:Projection;state:'IN_FLIGHT'|'RELEASED'|null};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END";
const integrity=`(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_c_projection_ready_grant_insert','issue348_uat_c_projection_ready_grant_revoke',
  'issue348_uat_c_projection_ready_grant_no_delete','issue348_uat_c_projection_ready_insert','issue348_uat_c_projection_ready_verify',
  'issue348_uat_c_projection_ready_no_delete','issue348_uat_c_projection_step_release_verified','issue348_uat_c_projection_step_pause',
  'issue348_uat_c_projection_proof_insert','issue348_uat_c_projection_proof_no_update','issue348_uat_c_projection_proof_no_delete'))=11
  AND ${stableSourceIntegrity}`;
const lineage=`${cProjectionSendLineage} JOIN issue348_uat_c_projection_proof_grants approved
    ON approved.send_grant_id=sent.grant_id AND approved.binding_sha256=grant.binding_sha256
  JOIN issue348_uat_c_projection_proofs ledger_proof ON ledger_proof.grant_id=approved.grant_id AND ledger_proof.operation_token=step.operation_token
    AND ledger_proof.source_revision=saved.source_revision
  JOIN issue348_uat_c_projection_ready_grants permit ON permit.proof_grant_id=ledger_proof.grant_id
    AND permit.binding_sha256=approved.binding_sha256
  LEFT JOIN issue348_uat_c_projection_ready_receipts receipt ON receipt.operation_token=step.operation_token
    AND receipt.preimage_sha256=ledger_proof.preimage_sha256
  LEFT JOIN issue348_uat_c_projection_ready_grants initial ON initial.grant_id=receipt.grant_id
    AND initial.proof_grant_id=ledger_proof.grant_id AND initial.binding_sha256=permit.binding_sha256 AND initial.recovery_stamp IS NULL`;
const verifiedProjection=`EXISTS(SELECT 1 ${cProjectionJournalSource}
  JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type
    AND i.entity_id=p.entity_id AND i.projection=p.projection AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name
    AND i.source_version=p.source_version AND i.source_digest=p.source_digest
  ${cProjectionJournalScope} AND p.state='VERIFIED' AND i.preimage_digest=ledger_proof.preimage_sha256)`;

export async function controlUatCProjectionReady(action:Action,env:UatCProjectionReadyEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||
    !digest.test(fingerprint)||!digest.test(binding)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())
    return unavailable;
  const scope=`permit.grant_id=? AND permit.binding_sha256=? AND round.round_id=? AND saved.predecessor_job_id=? AND j.job_id=? AND j.entity_key=?
    AND saved.spreadsheet_id=? AND saved.fingerprint=?
    AND substr(saved.transaction_date,1,7)=? AND ${integrity} AND ${verifiedProjection}`;
  const base=[grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month];
  const retained=`initial.grant_id IS NOT NULL AND (permit.grant_id=initial.grant_id OR permit.recovery_stamp=receipt.ready_stamp)`;
  const read=async()=>{
    if(!stable())return null;
    const result=await db.prepare(`SELECT initial.worker_version,saved.predecessor_kind,step.stage_index,pause.projection,
      CASE WHEN receipt.verified_at IS NULL THEN 'IN_FLIGHT'
        WHEN op.state='VERIFIED' AND step.released_at=receipt.verified_at AND step.ready_stamp=receipt.ready_stamp
          AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=step.operation_token) THEN 'RELEASED' END AS state
      ${lineage} WHERE ${scope} AND ${retained} LIMIT 2`).bind(...base).all<Receipt>();
    const row=result.results?.[0];
    return stable()&&result.success&&result.results?.length===1&&row?.state&&pilotUuid.test(row.worker_version)
      ?{state:row.state,roundId,jobId:cJobId,predecessorJobId:bJobId,predecessorState:row.predecessor_kind,stageIndex:row.stage_index,projection:row.projection,readyWorkerVersion:row.worker_version}:null;
  };
  const prior=await read();
  if(prior&&(prior.state==='RELEASED'||action!=='recover'))return prior;
  if(action==='read')return unknown;
  if(action==='recover'&&prior?.state!=='IN_FLIGHT')return unavailable;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_C_PROJECTION_READY_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'c-projection-ready-writer',writer]);
  const allowed=action==='recover'?`receipt.verified_at IS NULL AND ${retained}`:
    `substr(saved.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours') AND permit.recovery_stamp IS NULL
      AND (receipt.operation_token IS NULL OR initial.grant_id=permit.grant_id AND receipt.verified_at IS NULL)`;
  const live=`SELECT step.operation_token,step.epoch_id,step.paused_stamp AS original_stamp,step.notice_identity,step.notice_style,
    saved.source_revision,ledger_proof.preimage_sha256,receipt.ready_stamp,permit.expires_at
    ${lineage}
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=saved.source_revision
    JOIN expense_events e ON e.expense_id=j.entity_key AND e.trace_id=j.trace_id AND e.version=1 AND e.status='CONFIRMED'
      AND e.transaction_date=saved.transaction_date
    JOIN stable_workbook_claims c ON c.spreadsheet_id=saved.spreadsheet_id AND c.operation_token=step.operation_token
      AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity AND c.state='REVIEW'
      AND c.phase='OPERATION' AND c.review_reason='UAT_C_PROJECTION_PROOF_PENDING'
    WHERE ${scope} AND ${allowed} AND permit.worker_version=? AND permit.writer_sha256=? AND permit.revoked_at IS NULL
      AND permit.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND round.state='OPEN' AND epoch.state='ARMED'
      AND op.state='ADMITTED' AND step.released_at IS NULL AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW'
      AND j.serial_provenance_version=1 AND j.serial_lease_generation=step.stage_index+2 AND j.attempt_count=step.stage_index+2
      AND j.lease_token IS NULL AND j.lease_until IS NULL
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation f WHERE f.singleton=1 AND julianday(audit.created_at)>=julianday(f.activated_at))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots other WHERE other.round_id=round.round_id AND other.job_id NOT IN (saved.job_id,saved.predecessor_job_id))
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims other WHERE other.spreadsheet_id IS NOT c.spreadsheet_id OR other.operation_token IS NOT c.operation_token)`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(live).bind(...args).all<Candidate>();
  const row=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!row||!valid()||!digest.test(row.notice_style))return unavailable;
  const pinned=`SELECT 1 FROM (${live}) WHERE operation_token=? AND epoch_id=? AND original_stamp=? AND notice_identity=? AND notice_style=?
    AND source_revision=? AND preimage_sha256=? AND expires_at=? AND ready_stamp IS ?`;
  const exact=[...args,row.operation_token,row.epoch_id,row.original_stamp,row.notice_identity,row.notice_style,row.source_revision,
    row.preimage_sha256,row.expires_at];
  const authorize=async(stamp:string|null)=>valid()&&(await db.prepare(pinned).bind(...exact,stamp).first())!==null&&valid();
  const guard=(stamp:string|null)=>db.prepare(`SELECT CASE WHEN EXISTS(${pinned}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...exact,stamp);
  const change=()=>db.prepare(requireOne);
  const sheets=uatWorkbookCutoverEnv(db,book,writer,key,ids);
  try{
    const state=await settleBReadyNotice({sheets,sheetId:ids.legacyDailyId,kind:action,stamp:row.ready_stamp,original:row.original_stamp,
      identity:row.notice_identity,style:row.notice_style,authorize,
      async reserve(stamp){
        await db.batch([guard(null),db.prepare(`INSERT INTO issue348_uat_c_projection_ready_receipts
          (operation_token,grant_id,preimage_sha256,ready_stamp,started_at) VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
          .bind(row.operation_token,grantId,row.preimage_sha256,stamp),change()]);
      },
      async finish(stamp){
        await db.batch([guard(stamp),
          db.prepare(`UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE operation_token=? AND epoch_id=? AND state='ADMITTED'`).bind(row.operation_token,row.epoch_id),change(),
          db.prepare(`UPDATE sync_jobs SET status='PENDING',last_error='STABLE_STAGE_CONTINUE',next_attempt_at=NULL,
            updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='REVIEW' AND last_error='STABLE_SYNC_REVIEW'
            AND lease_token IS NULL AND lease_until IS NULL`).bind(cJobId),change(),
          db.prepare(`UPDATE issue348_uat_c_projection_ready_receipts SET verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),verified_grant_id=?
            WHERE operation_token=? AND verified_at IS NULL`).bind(grantId,row.operation_token),change(),
          db.prepare(`UPDATE issue348_uat_c_projection_steps SET (ready_stamp,released_at)=(SELECT ready_stamp,verified_at
            FROM issue348_uat_c_projection_ready_receipts WHERE operation_token=?) WHERE operation_token=? AND released_at IS NULL`)
            .bind(row.operation_token,row.operation_token),change(),
          db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='REVIEW'
            AND review_reason='UAT_C_PROJECTION_PROOF_PENDING'`).bind(book,row.operation_token),change()]);
      },
    });
    if(state==='BLOCKED')return unavailable;
  }catch{/* Read the same intent after any uncertain acknowledgement. */}
  return await read()??unknown;
}
