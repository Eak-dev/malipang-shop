import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {stableRecoveryAdmissionStatement} from '../sheets/stable-recovery-admission';
import {STABLE_SHEETS_ADMISSION_GAP_MS,stablePacingAdmissionStatements} from '../sheets/stable-sheet-pacing';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {UAT_PAUSE_PREPARED,withStableWorkbookClaim} from '../sheets/stable-workbook-claim';
import {firstSerialExpenseLeaseStatement} from '../sheets/sync';
import type {SheetsSyncJob} from '../types';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCDailyPauseEnv extends UatCutoverEnv {
  ISSUE348_UAT_C_DAILY_PAUSE_ENABLED?:string;
}
type Scope={roundId:string;bJobId:string;cJobId:string;cExpenseId:string;grantId:string;binding:string;month:string;fingerprint:string};
type Root={audit_id:string;epoch_id:string;entity_key:string;trace_id:string;predecessor_kind:'VERIFIED'|'PARKED';
  notice_stamp:string;notice_identity:string;notice_style:string;inherited_claim:string|null;source_revision:number;expires_at:string};
type Receipt={worker_version:string;predecessor_kind:'VERIFIED'|'PARKED';has_pause:number};
const digest=/^[a-f0-9]{64}$/;
const unavailable={state:'NOT_READY'} as const;
const unknown={state:'UNKNOWN'} as const;
const requireOne="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END";
export const cDailyPauseIntegrity=`(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'issue348_uat_c_daily_pause_grant_insert','issue348_uat_c_daily_pause_grant_revoke','issue348_uat_c_daily_pause_grant_no_delete',
  'issue348_uat_c_daily_pause_insert','issue348_uat_c_daily_pause_confirm','issue348_uat_c_daily_pause_no_delete',
  'issue348_uat_c_reservation_insert','issue348_uat_c_reservation_no_update','issue348_uat_c_reservation_no_delete',
  'issue348_uat_parked_b_transfer_insert','issue348_uat_parked_b_transfer_no_update','issue348_uat_parked_b_transfer_no_delete'))=12
  AND (SELECT COUNT(*) FROM sqlite_schema WHERE type='view' AND name='issue348_uat_c_admission_roots')=1 AND ${stableSourceIntegrity}`;

export async function controlUatCDailyPause(readOnly:boolean,env:UatCDailyPauseEnv,{roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint}:Scope){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,dbId=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===dbId&&env.CF_VERSION_METADATA?.id===version;
  if(!book||!dbId||!version||![dbId,version,roundId,bJobId,cJobId,grantId].every(id=>pilotUuid.test(id))||
    bJobId===cJobId||!/^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(cExpenseId)||!pilotUuid.test(cExpenseId.slice(-36))||
    !digest.test(binding)||!digest.test(fingerprint)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||
    await serialUatDigest([serialUatNamespace,dbId,book])!==binding||!stable())return unavailable;
  const lineage=`FROM issue348_uat_c_daily_pause_grants permit JOIN issue348_uat_c_admission_roots c
       ON c.audit_id=permit.c_audit_id AND c.binding_sha256=permit.binding_sha256
     JOIN issue348_uat_binding_guard marker ON marker.singleton=1 AND marker.binding_sha256=c.binding_sha256`;
  const scope=`permit.grant_id=? AND c.binding_sha256=? AND c.round_id=? AND c.predecessor_job_id=? AND c.job_id=? AND c.entity_key=?
    AND c.spreadsheet_id=? AND c.fingerprint=? AND substr(c.transaction_date,1,7)=? AND ${cDailyPauseIntegrity}`;
  const base=[grantId,binding,roundId,bJobId,cJobId,cExpenseId,book,fingerprint,month];
  const read=async()=>{
    if(!stable())return null;
    const rows=await db.prepare(`SELECT permit.worker_version,c.predecessor_kind,p.paused_stamp IS NOT NULL AS has_pause ${lineage}
      JOIN issue348_uat_c_daily_pauses p ON p.round_id=c.round_id AND p.c_audit_id=c.audit_id AND p.grant_id=permit.grant_id
      WHERE ${scope} LIMIT 2`).bind(...base).all<Receipt>();
    const row=rows.results?.[0];
    return stable()&&rows.success&&rows.results?.length===1&&row&&pilotUuid.test(row.worker_version)&&
      ['VERIFIED','PARKED'].includes(row.predecessor_kind)
      ?{state:row.has_pause?'PAUSE_RECORDED' as const:'ADMITTED' as const,roundId,jobId:cJobId,predecessorJobId:bJobId,
        predecessorState:row.predecessor_kind,pauseWorkerVersion:row.worker_version}:null;
  };
  const prior=await read();
  if(prior)return prior;
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_C_DAILY_PAUSE_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'c-daily-pause-writer',writer]);
  const current=`SELECT c.audit_id,c.epoch_id,c.entity_key,c.trace_id,c.predecessor_kind,c.notice_stamp,c.notice_identity,c.notice_style,
       c.inherited_claim,c.source_revision,permit.expires_at
    ${lineage}
    JOIN serial_pilot_rounds r ON r.round_id=c.round_id AND r.state='OPEN' AND r.recovery_of IS NULL
    JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=c.source_revision
    JOIN stable_recovery_epochs e ON e.epoch_id=c.epoch_id AND e.spreadsheet_id=c.spreadsheet_id
      AND e.target_type='EXPENSE' AND e.target_key=c.entity_key AND e.target_version=1 AND e.state='ARMED'
    JOIN sync_jobs j ON j.job_id=c.job_id AND j.entity_key=c.entity_key AND j.trace_id=c.trace_id AND j.entity_type='EXPENSE'
      AND j.entity_version=1 AND j.serial_provenance_version=1
    JOIN expense_events x ON x.expense_id=j.entity_key AND x.trace_id=j.trace_id AND x.version=1 AND x.status='CONFIRMED'
      AND x.transaction_date=c.transaction_date
    JOIN serial_source_provenance_activation provenance ON provenance.singleton=1 AND provenance.spreadsheet_id=c.spreadsheet_id
      AND provenance.namespace=x.serial_source_namespace
    JOIN continuous_daily_post_cutover_expenses born ON born.spreadsheet_id=c.spreadsheet_id AND born.expense_id=x.expense_id
    JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=c.spreadsheet_id AND cut.state='ACTIVE'
    WHERE ${scope} AND permit.worker_version=? AND permit.writer_sha256=? AND permit.revoked_at IS NULL
      AND permit.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND substr(c.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours')
      AND cut.legacy_sheet_id=? AND cut.continuous_sheet_id=? AND cut.raw_sheet_id=? AND cut.detail_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs other WHERE other.epoch_id<>c.epoch_id AND other.state IN ('ARMED','REVIEW'))
      AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE' AND
        (p.entity_id=c.entity_key OR substr(p.entity_id,1,length(c.entity_key)+1)=c.entity_key||'|'))
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||c.entity_key||':1','EXPENSE:'||c.entity_key||':2'))`;
  const args=[...base,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId],now=Date.now();
  const pending=`${current} AND j.status='PENDING' AND j.attempt_count=0 AND j.serial_lease_generation=0
    AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL
    AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    AND NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_pauses p WHERE p.round_id=c.round_id)
    AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=c.epoch_id OR o.state='ADMITTED')
    AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims m WHERE m.spreadsheet_id IS NOT c.spreadsheet_id OR m.operation_token IS NOT c.inherited_claim)
    AND (c.inherited_claim IS NULL OR EXISTS(SELECT 1 FROM stable_workbook_claims k WHERE k.spreadsheet_id=c.spreadsheet_id
      AND k.operation_token=c.inherited_claim AND k.state='HELD' AND k.phase='PILOT_RESERVED' AND k.notice_stamp IS NULL AND k.notice_identity IS NULL))
    AND EXISTS(SELECT 1 FROM stable_sheet_pacing pace WHERE pace.spreadsheet_id=c.spreadsheet_id AND pace.last_admission_ms BETWEEN 1 AND ?)`;
  const pendingArgs=[...args,now-STABLE_SHEETS_ADMISSION_GAP_MS];
  const rows=await db.prepare(pending).bind(...pendingArgs).all<Root>();
  const root=rows.success&&rows.results?.length===1?rows.results[0]:null;
  if(!root||!valid()||!digest.test(root.notice_style)||(root.predecessor_kind==='PARKED'?!pilotUuid.test(root.inherited_claim??''):root.inherited_claim!==null))
    return await read()??unavailable;
  const pinned=(sql:string)=>`SELECT 1 FROM (${sql}) WHERE audit_id=? AND epoch_id=? AND notice_stamp=? AND notice_identity=? AND notice_style=?
    AND inherited_claim IS ? AND source_revision=? AND expires_at=?`;
  const rootArgs=[root.audit_id,root.epoch_id,root.notice_stamp,root.notice_identity,root.notice_style,root.inherited_claim,
    root.source_revision,root.expires_at];
  const guard=(sql:string,bindings:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END`).bind(...bindings);
  const change=()=>db.prepare(requireOne);
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:cExpenseId,entityVersion:1,traceId:root.trace_id};
  const operation=root.inherited_claim??crypto.randomUUID(),lease=firstSerialExpenseLeaseStatement(sheets,job,cJobId,now);
  if(!lease)return unavailable;
  const opening=()=>[guard(pinned(pending),[...pendingArgs,...rootArgs]),
    db.prepare(`INSERT INTO issue348_uat_c_daily_pauses (round_id,grant_id,c_audit_id,operation_token,lease_token,started_at)
      VALUES(?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(roundId,grantId,root.audit_id,operation,lease.token),
    change(),lease.statement,change()];
  const seal=db.prepare(`UPDATE issue348_uat_c_daily_pauses SET paused_stamp=(SELECT notice_stamp FROM stable_workbook_claims
    WHERE spreadsheet_id=? AND operation_token=? AND state='HELD') WHERE round_id=? AND operation_token=? AND paused_stamp IS NULL`)
    .bind(book,operation,roundId,operation);
  const budget=new ReviewRequestBudget(48,'invocation');
  try{
    if(root.inherited_claim){
      const pacing=stablePacingAdmissionStatements(sheets,job,operation,now),admit=stableRecoveryAdmissionStatement(sheets,job,operation);
      if(!pacing||!admit)return unavailable;
      const authorize=async()=>valid()&&(await db.prepare(pinned(pending)).bind(...pendingArgs,...rootArgs).first())!==null&&valid();
      if(!await authorize())return await read()??unavailable;
      const oauth=await createGoogleOAuthLease(sheets,budget,60000);
      if(await stableNoticeStyleFingerprint(sheets,root.notice_identity,'พักแก้ไฟล์',root.notice_stamp,budget,true,
        ids.legacyDailyId,authorize,oauth)!==root.notice_style||!await authorize())return await read()??unavailable;
      await db.batch([...opening(),...pacing,change(),admit,change(),
        db.prepare(`UPDATE stable_workbook_claims SET phase='PILOT_ADOPTED',notice_stamp=?,notice_identity=?,
          updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE spreadsheet_id=? AND operation_token=?
          AND state='HELD' AND phase='PILOT_RESERVED' AND notice_stamp IS NULL AND notice_identity IS NULL`)
          .bind(root.notice_stamp,root.notice_identity,book,operation),change(),seal,change()]);
      return await read()??unknown;
    }
    const opened=await db.batch(opening());
    if(!valid()||opened.length!==5||opened.some(entry=>!entry.success))return await read()??unknown;
    const owned=`${current} AND j.status='PROCESSING' AND j.attempt_count=1 AND j.serial_lease_generation=1
      AND j.lease_token=? AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND EXISTS(SELECT 1 FROM issue348_uat_c_daily_pauses p WHERE p.round_id=r.round_id AND p.grant_id=permit.grant_id
        AND p.c_audit_id=c.audit_id AND p.lease_token=j.lease_token AND p.operation_token=?)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims k WHERE k.spreadsheet_id IS NOT c.spreadsheet_id OR k.operation_token IS NOT ?)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.state='ADMITTED' AND (o.epoch_id IS NOT c.epoch_id OR o.operation_token IS NOT ?))`;
    const claim=`EXISTS(SELECT 1 FROM stable_workbook_claims k JOIN issue348_uat_c_daily_pauses p ON p.operation_token=k.operation_token
      WHERE p.grant_id=permit.grant_id AND k.spreadsheet_id=c.spreadsheet_id AND k.state='HELD')`;
    const admitted=`EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN issue348_uat_c_daily_pauses p ON p.operation_token=o.operation_token
      WHERE p.grant_id=permit.grant_id AND o.epoch_id=c.epoch_id AND o.state='ADMITTED')`;
    const phase={lease:pinned(owned),notice:pinned(`${owned} AND ${claim}`),dispatch:pinned(`${owned} AND ${claim} AND ${admitted}`)};
    const ownedArgs=[...args,lease.token,operation,operation,operation,...rootArgs];
    const authorize=async(name:keyof typeof phase)=>valid()&&(await db.prepare(phase[name]).bind(...ownedArgs).first())!==null&&valid();
    await withStableWorkbookClaim(sheets,async token=>{
      try{
        const result=await db.batch([guard(phase.dispatch,ownedArgs),
          db.prepare(`UPDATE stable_workbook_claims SET phase='PILOT_ADOPTED'
            WHERE spreadsheet_id=? AND operation_token=? AND state='HELD' AND phase IS NULL`).bind(book,token),change(),seal,change()]);
        if(valid()&&result.length===5&&result.every(entry=>entry.success))return UAT_PAUSE_PREPARED;
      }catch{/* The pause can have committed with the same lease. */}
      if((await read())?.state==='PAUSE_RECORDED'&&await authorize('dispatch'))return UAT_PAUSE_PREPARED;
      throw Error('C_DAILY_PAUSE_UNVERIFIED');
    },job,undefined,budget,{job,lease:lease.token},undefined,{operationToken:operation,
      admitGuards:[guard(phase.lease,ownedArgs)],authorizeAdmission:()=>authorize('lease'),
      notice:{sheetId:ids.legacyDailyId,authorize:()=>authorize('notice'),authorizeMutation:()=>authorize('dispatch'),
        expectedReady:{stamp:root.notice_stamp,identity:root.notice_identity,style:root.notice_style}}});
  }catch{/* A retained intent can already own a provider pause. */}
  return await read()??unknown;
}
