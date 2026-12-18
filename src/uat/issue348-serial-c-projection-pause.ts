import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {STABLE_SHEETS_ADMISSION_GAP_MS} from '../sheets/stable-sheet-pacing';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {UAT_PAUSE_PREPARED,withStableWorkbookClaim} from '../sheets/stable-workbook-claim';
import {SHEET_SYNC_LEASE_MS} from '../sheets/sync';
import type {SheetsSyncJob} from '../types';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCProjectionPauseEnv extends UatCutoverEnv {
  ISSUE348_UAT_C_PROJECTION_PAUSE_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Projection='EXPENSE_RAW'|'DETAIL'|'FINAL';
type Receipt={worker_version:string;predecessor_kind:'VERIFIED'|'PARKED';stage_index:number;projection:Projection;sealed:number};
type Candidate={daily_token:string;stage_index:number;projection:Projection;entity_key:string;trace_id:string;epoch_id:string;
  notice_stamp:string;notice_identity:string;notice_style:string;expires_at:string;source_revision:number};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END";
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_c_projection_grant_insert','issue348_uat_c_projection_grant_revoke','issue348_uat_c_projection_grant_no_delete',
  'issue348_uat_c_projection_step_insert','issue348_uat_c_projection_step_pause','issue348_uat_c_projection_step_no_delete',
  'issue348_uat_c_daily_ready_insert','issue348_uat_c_daily_ready_verify','issue348_uat_c_daily_ready_no_delete'))=9
  AND ${stableSourceIntegrity}`;

export const cProjectionPauseLineage=`FROM issue348_uat_c_projection_grants grant
    JOIN issue348_uat_c_projection_roots saved ON saved.daily_token=grant.daily_token AND saved.binding_sha256=grant.binding_sha256
    JOIN issue348_uat_c_daily_ready_receipts ready ON ready.operation_token=saved.daily_token AND ready.verified_at IS NOT NULL
    JOIN serial_pilot_rounds round ON round.round_id=saved.round_id AND round.recovery_of IS NULL
    JOIN serial_pilot_round_bindings round_book ON round_book.round_id=round.round_id AND round_book.spreadsheet_id=saved.spreadsheet_id
      AND round_book.fingerprint=saved.fingerprint
    JOIN serial_pilot_round_items member ON member.round_id=round.round_id AND member.job_id=saved.job_id AND member.ordinal=1
    JOIN admin_audit audit ON audit.id=saved.audit_id AND audit.action='ISSUE296_SERIAL_EXPENSE_HANDOVER'
      AND audit.reason=round_book.fingerprint AND audit.entity_key=saved.job_id
    JOIN stable_recovery_operations daily ON daily.operation_token=grant.daily_token AND daily.epoch_id=saved.epoch_id AND daily.state='VERIFIED'
    JOIN stable_recovery_epochs epoch ON epoch.epoch_id=saved.epoch_id AND epoch.spreadsheet_id=saved.spreadsheet_id
    JOIN sync_jobs j ON j.job_id=saved.job_id AND j.entity_key=epoch.target_key AND j.entity_type=epoch.target_type
      AND j.entity_version=epoch.target_version AND j.entity_type='EXPENSE' AND j.entity_version=1
    JOIN issue348_uat_binding_guard binding ON binding.singleton=1 AND binding.binding_sha256=grant.binding_sha256`;

export async function controlUatCProjectionPause(readOnly:boolean,env:UatCProjectionPauseEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||
    !digest.test(fingerprint)||!digest.test(binding)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())
    return unavailable;
  const lineage=cProjectionPauseLineage;
  const scope=`grant.grant_id=? AND grant.binding_sha256=? AND round.round_id=? AND saved.predecessor_job_id=? AND j.job_id=? AND j.entity_key=?
    AND saved.spreadsheet_id=? AND saved.fingerprint=?
    AND substr(saved.transaction_date,1,7)=? AND ${integrity}`;
  const base=[grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month];
  const observe=async()=>{
    if(!stable())return null;
    const result=await db.prepare(`SELECT grant.worker_version,saved.predecessor_kind,step.stage_index,grant.projection,step.paused_stamp IS NOT NULL AS sealed
      ${lineage} JOIN issue348_uat_c_projection_steps step ON step.grant_id=grant.grant_id AND step.daily_token=grant.daily_token
        AND step.stage_index=grant.stage_index AND step.epoch_id=epoch.epoch_id
      WHERE ${scope} LIMIT 2`).bind(...base).all<Receipt>();
    const saved=result.results?.[0];
    return stable()&&result.success&&result.results?.length===1&&saved&&pilotUuid.test(saved.worker_version)
      ?{state:saved.sealed?'PAUSE_RECORDED' as const:'ADMITTED' as const,roundId,jobId:cJobId,predecessorJobId:bJobId,predecessorState:saved.predecessor_kind,stageIndex:saved.stage_index,
        projection:saved.projection,pauseWorkerVersion:saved.worker_version}:null;
  };
  const earlier=await observe();
  if(earlier)return earlier;
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_C_PROJECTION_PAUSE_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'c-projection-pause-writer',writer]);
  const current=`SELECT grant.daily_token,grant.stage_index,grant.projection,j.entity_key,j.trace_id,epoch.epoch_id,
      CASE grant.stage_index WHEN 0 THEN ready.ready_stamp ELSE pred.ready_stamp END AS notice_stamp,
      saved.notice_identity,saved.notice_style,grant.expires_at,saved.source_revision
    ${lineage}
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=saved.source_revision
    JOIN expense_events expense ON expense.expense_id=j.entity_key AND expense.trace_id=j.trace_id AND expense.status='CONFIRMED'
      AND expense.version=1 AND expense.transaction_date=saved.transaction_date
    JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=saved.spreadsheet_id AND cut.state='ACTIVE'
    JOIN stable_projection_writes w ON w.spreadsheet_id=cut.spreadsheet_id AND w.entity_type='EXPENSE' AND w.entity_id=j.entity_key
      AND w.projection='DAILY' AND w.operation_token=grant.daily_token AND w.state='VERIFIED' AND w.source_version=1
      AND w.sheet_id=cut.continuous_sheet_id AND w.sheet_name=cut.continuous_sheet_name
    JOIN stable_expense_projection_preimages preimage ON preimage.spreadsheet_id=w.spreadsheet_id AND preimage.entity_type=w.entity_type
      AND preimage.entity_id=w.entity_id AND preimage.projection=w.projection AND preimage.sheet_id=w.sheet_id AND preimage.sheet_name=w.sheet_name
      AND preimage.source_digest=w.source_digest AND preimage.source_version=w.source_version
    LEFT JOIN issue348_uat_c_projection_steps pred ON pred.daily_token=grant.daily_token AND pred.stage_index=grant.stage_index-1
      AND pred.operation_token=grant.predecessor_token AND pred.released_at IS NOT NULL AND pred.epoch_id=epoch.epoch_id
    WHERE ${scope} AND grant.worker_version=? AND grant.writer_sha256=? AND grant.revoked_at IS NULL
      AND grant.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND substr(expense.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours')
      AND round.state='OPEN' AND epoch.state='ARMED' AND j.serial_provenance_version=1 AND j.next_attempt_at IS NULL
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND (grant.stage_index=0 OR pred.ready_stamp IS NOT NULL AND EXISTS(SELECT 1 FROM stable_recovery_operations o
        WHERE o.operation_token=pred.operation_token AND o.epoch_id=epoch.epoch_id AND o.state='VERIFIED'))
      AND (grant.projection='EXPENSE_RAW' OR grant.projection='DETAIL' AND grant.item_id=(
        SELECT item_id FROM (SELECT item_id,ROW_NUMBER() OVER(ORDER BY created_at,item_id) AS position
          FROM expense_document_items WHERE expense_id=j.entity_key) WHERE position=grant.stage_index)
        OR grant.projection='FINAL' AND grant.stage_index=1+(SELECT count(*) FROM expense_document_items items WHERE items.expense_id=j.entity_key))
      AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation f WHERE f.singleton=1 AND julianday(audit.created_at)>=julianday(f.activated_at))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots other WHERE other.round_id=round.round_id AND other.job_id NOT IN (saved.job_id,saved.predecessor_job_id))
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':1'
        AND f.status='OPEN' AND f.error='DEAD_LETTER_MAX_RETRIES')`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const now=Date.now();
  const pending=`${current} AND j.status='PENDING' AND j.last_error='STABLE_STAGE_CONTINUE' AND j.lease_token IS NULL AND j.lease_until IS NULL
    AND j.attempt_count=grant.stage_index+1 AND j.serial_lease_generation=grant.stage_index+1
    AND NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_steps existing
      WHERE existing.daily_token=grant.daily_token AND existing.stage_index>=grant.stage_index)
    AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
    AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE state='ADMITTED')
    AND EXISTS(SELECT 1 FROM stable_sheet_pacing pace WHERE pace.spreadsheet_id=saved.spreadsheet_id AND pace.last_admission_ms BETWEEN 1 AND ?)`;
  const pendingArgs=[...args,now-STABLE_SHEETS_ADMISSION_GAP_MS];
  const candidates=await db.prepare(pending).bind(...pendingArgs).all<Candidate>();
  const target=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!target||!valid()||!digest.test(target.notice_style))return unavailable;

  const operation=crypto.randomUUID(),lease=crypto.randomUUID();
  const pin=(query:string)=>`SELECT 1 FROM (${query}) x WHERE x.daily_token=? AND x.stage_index=? AND x.epoch_id=?
    AND x.notice_identity=? AND x.notice_stamp=? AND x.notice_style=? AND x.source_revision=? AND x.expires_at=?`;
  const pinned=[target.daily_token,target.stage_index,target.epoch_id,target.notice_identity,target.notice_stamp,target.notice_style,
    target.source_revision,target.expires_at];
  const guard=(sql:string,params:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...params);
  const change=()=>db.prepare(requireOne);
  const operationArgs=[operation,lease];
  try{
    const reserved=await db.batch([guard(pin(pending),[...pendingArgs,...pinned]),
      db.prepare(`INSERT INTO issue348_uat_c_projection_steps(daily_token,stage_index,grant_id,operation_token,lease_token,epoch_id,
        original_ready_stamp,notice_identity,notice_style,started_at) VALUES(?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
        .bind(target.daily_token,target.stage_index,grantId,operation,lease,target.epoch_id,target.notice_stamp,target.notice_identity,target.notice_style),
      change(),db.prepare(`UPDATE sync_jobs SET status='PROCESSING',attempt_count=attempt_count+1,last_error=NULL,
        lease_until=?,lease_token=?,serial_lease_generation=serial_lease_generation+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE job_id=? AND status='PENDING' AND last_error='STABLE_STAGE_CONTINUE' AND serial_provenance_version=1
          AND attempt_count=? AND serial_lease_generation=? AND lease_until IS NULL AND lease_token IS NULL`)
        .bind(new Date(now+SHEET_SYNC_LEASE_MS).toISOString(),lease,cJobId,target.stage_index+1,target.stage_index+1),change()]);
    if(!valid()||reserved.length!==5||reserved.some(result=>!result.success))return await observe()??unknown;
  }catch{return await observe()??unknown;}

  const owned=`${current} AND j.status='PROCESSING' AND j.attempt_count=grant.stage_index+2
    AND j.serial_lease_generation=grant.stage_index+2 AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND EXISTS(SELECT 1 FROM issue348_uat_c_projection_steps step WHERE step.grant_id=grant.grant_id AND step.operation_token=?
      AND step.lease_token=? AND j.lease_token=step.lease_token)
    AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id IS NOT saved.spreadsheet_id OR c.operation_token IS NOT (SELECT step.operation_token FROM issue348_uat_c_projection_steps step WHERE step.grant_id=grant.grant_id))
    AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.state='ADMITTED' AND (o.epoch_id IS NOT epoch.epoch_id OR
      o.operation_token IS NOT (SELECT step.operation_token FROM issue348_uat_c_projection_steps step WHERE step.grant_id=grant.grant_id)))`;
  const claim=`EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN issue348_uat_c_projection_steps step ON step.operation_token=c.operation_token
    WHERE step.grant_id=grant.grant_id AND c.spreadsheet_id=saved.spreadsheet_id AND c.state='HELD')`;
  const admitted=`EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN issue348_uat_c_projection_steps step ON step.operation_token=o.operation_token
    WHERE step.grant_id=grant.grant_id AND o.epoch_id=epoch.epoch_id AND o.state='ADMITTED')`;
  const phase={lease:pin(owned),notice:pin(`${owned} AND ${claim}`),dispatch:pin(`${owned} AND ${claim} AND ${admitted}`)};
  const ownedArgs=[...args,...operationArgs,...pinned];
  const authorize=async(name:keyof typeof phase)=>valid()&&(await db.prepare(phase[name]).bind(...ownedArgs).first())!==null&&valid();
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityVersion:1,entityKey:target.entity_key,traceId:target.trace_id};
  try{
    await withStableWorkbookClaim(sheets,async token=>{
      try{
        const result=await db.batch([guard(phase.dispatch,ownedArgs),
          db.prepare(`UPDATE issue348_uat_c_projection_steps SET paused_stamp=(
            SELECT c.notice_stamp FROM stable_workbook_claims c WHERE c.spreadsheet_id=? AND c.operation_token=? AND c.state='HELD')
            WHERE operation_token=? AND paused_stamp IS NULL`).bind(book,token,operation),change()]);
        if(valid()&&result.length===3&&result.every(entry=>entry.success))return UAT_PAUSE_PREPARED;
      }catch{/* The receipt may have committed. */}
      if((await observe())?.state==='PAUSE_RECORDED'&&await authorize('dispatch'))return UAT_PAUSE_PREPARED;
      throw Error('C_PROJECTION_PAUSE_UNVERIFIED');
    },job,undefined,new ReviewRequestBudget(48,'invocation'),{job,lease},undefined,{
      operationToken:operation,admitGuards:[guard(phase.lease,ownedArgs)],authorizeAdmission:()=>authorize('lease'),
      notice:{sheetId:ids.legacyDailyId,authorize:()=>authorize('notice'),authorizeMutation:()=>authorize('dispatch'),
        expectedReady:{stamp:target.notice_stamp,identity:target.notice_identity,style:target.notice_style}},
    });
  }catch{/* Read the retained admission or pause receipt. */}
  return await observe()??unknown;
}
