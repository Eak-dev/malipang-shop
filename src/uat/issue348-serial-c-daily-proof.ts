import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {proveDailyProviderPostimage} from '../sheets/exact-daily-provider-proof';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {prepareStableExpensePreimage,stableExpensePreimageDigest} from '../sheets/stable-expense-preimage';
import {readReviewedDailyExpenseSource} from '../sheets/stable-expense-source';
import type {SheetsSyncJob} from '../types';
import {cDailyJournal,cDailySendIntegrity,cDailySendLineage} from './issue348-serial-c-daily-send';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCDailyProofEnv extends UatCutoverEnv {
  ISSUE348_UAT_C_DAILY_PROOF_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Target={operation_token:string;lease_token:string;epoch_id:string;trace_id:string;notice_stamp:string;notice_identity:string;
  notice_style:string;source_revision:number;expires_at:string;claim_state:'HELD'|'REVIEW';sheet_id:number;sheet_name:string;
  source_version:number;source_digest:string;projection_state:string;marker:string;target_row:number;before_rows:number;before_columns:number;
  before_digest:string;payload_digest:string};
type Receipt={worker_version:string;predecessor_kind:'VERIFIED'|'PARKED';proof_sha256:string};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END";
export const cDailyProofIntegrity=`(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_c_daily_proof_grant_insert','issue348_uat_c_daily_proof_grant_revoke','issue348_uat_c_daily_proof_grant_no_delete',
  'issue348_uat_c_daily_proof_insert','issue348_uat_c_daily_proof_no_update','issue348_uat_c_daily_proof_no_delete'))=6
  AND ${cDailySendIntegrity}`;
export const cDailyProofLineage=`${cDailySendLineage}
  JOIN issue348_uat_c_daily_proof_grants proof ON proof.send_grant_id=sent.grant_id AND proof.binding_sha256=c.binding_sha256
  JOIN stable_projection_writes w ON w.spreadsheet_id=c.spreadsheet_id AND w.entity_id=c.entity_key AND w.operation_token=p.operation_token
    AND w.entity_type='EXPENSE' AND w.projection='DAILY' AND w.source_version=1 AND w.sheet_id=cut.continuous_sheet_id
    AND w.sheet_name=cut.continuous_sheet_name
  JOIN continuous_daily_write_evidence evidence ON evidence.spreadsheet_id=w.spreadsheet_id AND evidence.entity_id=w.entity_id
    AND evidence.operation_token=w.operation_token AND evidence.sheet_id=w.sheet_id AND evidence.sheet_name=w.sheet_name
    AND evidence.source_version=w.source_version AND evidence.source_digest=w.source_digest`;

export async function controlUatCDailyProof(readOnly:boolean,env:UatCDailyProofEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||
    !digest.test(binding)||!digest.test(fingerprint)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||
    await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())return unavailable;
  const scope=`proof.grant_id=? AND c.binding_sha256=? AND c.round_id=? AND c.predecessor_job_id=? AND c.job_id=? AND c.entity_key=?
    AND c.spreadsheet_id=? AND c.fingerprint=? AND substr(c.transaction_date,1,7)=? AND ${cDailyProofIntegrity}`;
  const base=[grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month];
  const read=async()=>{
    if(!stable())return null;
    const rows=await db.prepare(`SELECT proof.worker_version,c.predecessor_kind,receipt.proof_sha256 ${cDailyProofLineage}
      JOIN issue348_uat_c_daily_proofs receipt ON receipt.grant_id=proof.grant_id AND receipt.operation_token=p.operation_token
        AND receipt.source_revision=c.source_revision
      JOIN stable_expense_projection_preimages image ON image.spreadsheet_id=w.spreadsheet_id AND image.entity_type=w.entity_type
        AND image.entity_id=w.entity_id AND image.projection=w.projection AND image.source_version=w.source_version
        AND image.source_digest=w.source_digest AND image.sheet_id=w.sheet_id AND image.sheet_name=w.sheet_name
      WHERE ${scope} AND w.state='VERIFIED' AND EXISTS(SELECT 1 ${cDailyJournal}) LIMIT 2`).bind(...base).all<Receipt>();
    const row=rows.results?.[0];
    return stable()&&rows.success&&rows.results?.length===1&&row&&pilotUuid.test(row.worker_version)&&digest.test(row.proof_sha256)&&
      ['VERIFIED','PARKED'].includes(row.predecessor_kind)
      ?{state:'VERIFIED' as const,roundId,jobId:cJobId,predecessorJobId:bJobId,predecessorState:row.predecessor_kind,
        proofWorkerVersion:row.worker_version,proofSha256:row.proof_sha256}:null;
  };
  const prior=await read();
  if(prior)return prior;
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_C_DAILY_PROOF_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'c-daily-proof-writer',writer]);
  const live=`SELECT p.operation_token,p.lease_token,c.epoch_id,c.trace_id,p.paused_stamp AS notice_stamp,c.notice_identity,c.notice_style,
      c.source_revision,proof.expires_at,claim.state AS claim_state,w.sheet_id,w.sheet_name,w.source_version,w.source_digest,
      w.state AS projection_state,evidence.marker,evidence.target_row,evidence.before_rows,evidence.before_columns,evidence.before_digest,evidence.payload_digest
    ${cDailyProofLineage}
    JOIN serial_pilot_rounds r ON r.round_id=c.round_id AND r.state='OPEN' AND r.recovery_of IS NULL
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=c.source_revision
    JOIN expense_events x ON x.expense_id=c.entity_key AND x.trace_id=c.trace_id AND x.version=1 AND x.status='CONFIRMED'
      AND x.transaction_date=c.transaction_date
    JOIN stable_recovery_epochs epoch ON epoch.epoch_id=c.epoch_id AND epoch.spreadsheet_id=c.spreadsheet_id AND epoch.state='ARMED'
    JOIN stable_workbook_claims claim ON claim.spreadsheet_id=c.spreadsheet_id AND claim.operation_token=p.operation_token
      AND claim.notice_stamp=p.paused_stamp AND claim.notice_identity=c.notice_identity
    JOIN stable_recovery_operations op ON op.operation_token=claim.operation_token AND op.epoch_id=epoch.epoch_id AND op.state='ADMITTED'
    WHERE ${scope} AND proof.worker_version=? AND proof.writer_sha256=? AND proof.revoked_at IS NULL
      AND proof.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND w.state='IN_FLIGHT'
      AND j.serial_provenance_version=1 AND j.attempt_count=1 AND j.serial_lease_generation=1
      AND ((claim.state='HELD' AND claim.phase='PILOT_ADOPTED' AND claim.review_reason IS NULL AND j.status='PROCESSING'
        AND j.lease_token=p.lease_token AND j.lease_until IS NOT NULL AND j.last_error IS NULL
        AND (sent.accepted_at IS NOT NULL OR sent.finished_at IS NOT NULL OR j.lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')))
        OR (claim.state='REVIEW' AND claim.phase='OPERATION' AND claim.review_reason='UAT_C_DAILY_PROOF_PENDING'
          AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.lease_token IS NULL AND j.lease_until IS NULL))
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND EXISTS(SELECT 1 ${cDailyJournal})
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims other WHERE other.spreadsheet_id IS NOT claim.spreadsheet_id OR other.operation_token IS NOT claim.operation_token)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations other WHERE other.state='ADMITTED'
        AND (other.epoch_id IS NOT op.epoch_id OR other.operation_token IS NOT op.operation_token))
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||c.entity_key||':1','EXPENSE:'||c.entity_key||':2'))`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(live).bind(...args).all<Target>();
  const row=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!row||!valid()||!digest.test(row.notice_style))return unavailable;
  const pinned=`SELECT 1 FROM (${live}) WHERE operation_token=? AND lease_token=? AND epoch_id=? AND notice_stamp=? AND notice_identity=?
    AND notice_style=? AND source_revision=? AND source_digest=? AND marker=? AND before_digest=? AND payload_digest=? AND expires_at=? AND claim_state=?`;
  const exact=[...args,row.operation_token,row.lease_token,row.epoch_id,row.notice_stamp,row.notice_identity,row.notice_style,
    row.source_revision,row.source_digest,row.marker,row.before_digest,row.payload_digest,row.expires_at];
  const authorize=async()=>valid()&&(await db.prepare(pinned).bind(...exact,'REVIEW').first())!==null&&valid();
  const guard=(state:'HELD'|'REVIEW')=>db.prepare(`SELECT CASE WHEN EXISTS(${pinned}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...exact,state);
  const change=()=>db.prepare(requireOne);
  try{
    if(row.claim_state==='HELD')try{
      await db.batch([guard('HELD'),
        db.prepare(`UPDATE stable_workbook_claims SET state='REVIEW',phase='OPERATION',review_reason='UAT_C_DAILY_PROOF_PENDING'
          WHERE spreadsheet_id=? AND operation_token=? AND state='HELD' AND phase='PILOT_ADOPTED'`).bind(book,row.operation_token),change(),
        db.prepare(`UPDATE sync_jobs SET status='REVIEW',last_error='STABLE_SYNC_REVIEW',lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,
          updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND status='PROCESSING' AND lease_token=?`)
          .bind(cJobId,row.lease_token),change()]);
    }catch{/* Read the exact retained review after an uncertain D1 reply. */}
    if(!await authorize())return unknown;
    const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
      SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
      SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
    });
    const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:cExpenseId,entityVersion:1,traceId:row.trace_id};
    const source=await readReviewedDailyExpenseSource(sheets,job,row.operation_token);
    if(!source||source.revision!==row.source_revision||source.digest!==row.source_digest||!await authorize())return unknown;
    const budget=new ReviewRequestBudget(48,'invocation'),oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
    const policy={kind:'continuous-expense',budget,oauthLease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true} as const;
    const paused=async()=>await stableNoticeStyleFingerprint(sheets,row.notice_identity,'พักแก้ไฟล์',row.notice_stamp,budget,true,
      ids.legacyDailyId,authorize,oauthLease)===row.notice_style;
    if(!await paused())return unknown;
    const view=await proveDailyProviderPostimage(sheets,job,row.operation_token,row,source,{sheet:row.sheet_name,sheetId:row.sheet_id},
      policy,valid,async()=>await authorize()?source:null,paused,'either',()=>{},true,undefined,{legacySheetId:ids.legacyDailyId});
    const cells=view?.snapshot.formula[row.target_row-1];
    if(!cells||!await authorize())return unknown;
    const preimage=await stableExpensePreimageDigest(cells,row.before_columns);
    const proof=await serialUatDigest([serialUatNamespace,'c-daily-proof',binding,roundId,bJobId,cJobId,month,row.operation_token,
      row.source_revision,row.source_digest,row.marker,row.before_digest,row.payload_digest,preimage]);
    const image=prepareStableExpensePreimage(db,{book,entity:cExpenseId,projection:'DAILY',sheetId:row.sheet_id,sheetName:row.sheet_name,
      version:1,sourceDigest:row.source_digest,width:row.before_columns},preimage);
    await db.batch([guard('REVIEW'),
      db.prepare(`UPDATE stable_projection_writes SET state='VERIFIED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE spreadsheet_id=? AND operation_token=? AND entity_type='EXPENSE' AND entity_id=? AND projection='DAILY'
          AND source_version=1 AND state='IN_FLIGHT' AND source_digest=? AND sheet_id=? AND sheet_name=?`)
        .bind(book,row.operation_token,cExpenseId,row.source_digest,row.sheet_id,row.sheet_name),change(),image,change(),
      db.prepare(`INSERT INTO issue348_uat_c_daily_proofs VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
        .bind(row.operation_token,grantId,row.source_revision,proof),change()]);
  }catch{/* Retain the original hold until exact proof is available. */}
  return await read()??unknown;
}
