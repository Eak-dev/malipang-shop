import {serialUatDigest,serialUatNamespace,type SerialUatExpense} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {insertDailyExpenseUnderClaim} from '../sheets/insert-daily-writer';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {readStableExpenseSource} from '../sheets/stable-expense-source';
import {holdStableSyncJob} from '../sheets/stable-phase1-dispatch';
import {retainForReview,withStableWorkbookClaim} from '../sheets/stable-workbook-claim';
import {claimSheetSyncJob} from '../sheets/sync';
import type {SheetsSyncJob} from '../types';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';
import {confirmedUatExpenseGuard,serialUatExpenseIdentity,serialUatExpenseProof} from './issue348-serial-seed';

export interface UatOriginDispatchEnv extends UatCutoverEnv {
  ISSUE348_UAT_ORIGIN_DISPATCH_ENABLED?:string;
}

export type UatOriginDispatchContext={db:D1Database;binding:string;workbook:string;roundId:string;
  namespace:string;expense:SerialUatExpense;version:string;readiness:D1PreparedStatement};
const unavailable={error:'ORIGIN_DISPATCH_NOT_READY'} as const;
const uncertain={error:'ORIGIN_DISPATCH_UNVERIFIED'} as const;
const witnessIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND
  ((tbl_name='issue348_uat_origin_dispatch_grants' AND name IN ('issue348_uat_origin_dispatch_grant_insert',
    'issue348_uat_origin_dispatch_grant_revoke','issue348_uat_origin_dispatch_grant_no_delete')) OR
   (tbl_name='issue348_uat_origin_dispatches' AND name IN ('issue348_uat_origin_dispatch_insert',
    'issue348_uat_origin_dispatch_accept','issue348_uat_origin_dispatch_no_delete'))))=6`;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";

export async function dispatchUatOrigin(action:'prepare'|'prepared'|'dispatch',env:UatOriginDispatchEnv,context:UatOriginDispatchContext){
  const {db,binding,workbook,roundId,namespace,expense,version,readiness}=context;
  const dbId=env.ISSUE348_UAT_D1_ID,tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const scope=()=>env.UAT_DB===db&&env.ISSUE348_UAT_D1_ID===dbId&&env.ISSUE348_UAT_SPREADSHEET_ID===workbook&&
    env.CF_VERSION_METADATA?.id===version&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&env.ISSUE348_UAT_ORIGIN_DISPATCH_ENABLED==='true'&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(expense.role!=='A')return unavailable;
  const origin=await serialUatExpenseIdentity(namespace,roundId,expense);
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:origin.expenseId,entityVersion:1,traceId:origin.traceId};
  const sourceGuard=confirmedUatExpenseGuard(db,serialUatExpenseProof(workbook,namespace,expense,origin));
  const preparedSql=`SELECT j.job_id,j.lease_token,d.operation_token,d.isolation_sha256,d.worker_version
    FROM issue348_uat_origin_dispatches d JOIN issue348_uat_origin_dispatch_grants g ON g.round_id=d.round_id
      AND g.job_id=d.job_id AND g.worker_version=d.worker_version AND g.isolation_sha256=d.isolation_sha256
    JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=g.binding_sha256
    JOIN stable_workbook_claims c ON c.operation_token=d.operation_token AND c.spreadsheet_id=? AND c.state='HELD'
      AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL
    JOIN sync_jobs j ON j.job_id=d.job_id AND j.status='PROCESSING' AND j.attempt_count=1
      AND j.serial_provenance_version=1 AND j.serial_lease_generation=1 AND j.lease_token IS NOT NULL
      AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE b.binding_sha256=? AND d.round_id=? AND j.entity_key=? AND j.entity_version=1 AND j.trace_id=?
      AND d.prepared_at IS NOT NULL AND d.sending_at IS NULL AND d.accepted_at IS NULL AND ${witnessIntegrity}`;
  const preparedArgs=[workbook,binding,roundId,origin.expenseId,origin.traceId];
  const prepared=()=>db.prepare(preparedSql).bind(...preparedArgs)
    .first<{job_id:string;lease_token:string;operation_token:string;isolation_sha256:string;worker_version:string}>();
  const pauseReceipt={paused:true as const};
  if(action==='prepared'){
    const observed=await prepared();
    return observed&&pilotUuid.test(observed.operation_token)&&env.UAT_DB===db&&env.CF_VERSION_METADATA?.id===version?
      pauseReceipt:unavailable;
  }
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!scope())return unavailable;
  const prior=action==='dispatch'?await prepared():null;
  if(action==='dispatch'&&(!prior||prior.worker_version!==version||!pilotUuid.test(prior.operation_token)))return unavailable;
  const initialJob=prior??await db.prepare(`SELECT job_id FROM sync_jobs WHERE entity_type='EXPENSE' AND entity_key=? AND entity_version=1
    AND trace_id=? AND status='PENDING' AND attempt_count=0 AND serial_provenance_version=1 AND serial_lease_generation=0
    AND lease_token IS NULL AND lease_until IS NULL`).bind(origin.expenseId,origin.traceId).first<{job_id:string}>();
  const jobId=initialJob?.job_id;
  if(!jobId||!pilotUuid.test(jobId)||!scope())return unavailable;
  const writerDigest=await serialUatDigest([serialUatNamespace,'origin-dispatch-writer',writer]);
  const grantSql=`SELECT g.isolation_sha256,g.expires_at FROM issue348_uat_origin_dispatch_grants g
    JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=g.binding_sha256
    WHERE g.round_id=? AND g.job_id=? AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=?
      AND g.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at AND ${witnessIntegrity}
      AND EXISTS(SELECT 1 FROM issue348_uat_provenance_receipt r
        JOIN issue348_uat_provenance_approvals a ON a.worker_version=r.worker_version AND a.claim_token=r.claim_token
          AND a.isolation_evidence_sha256=r.isolation_evidence_sha256 AND a.binding_sha256=g.binding_sha256
        JOIN continuous_cutover_operator o ON o.operation_token=r.claim_token AND o.spreadsheet_id=? AND o.state='COMPLETE'
        JOIN continuous_daily_cutovers c ON c.spreadsheet_id=o.spreadsheet_id AND c.claim_token=o.operation_token
          AND c.state='ACTIVE' AND c.legacy_sheet_id=? AND c.continuous_sheet_id=? AND c.raw_sheet_id=? AND c.detail_sheet_id=?
        JOIN continuous_cutover_notice_release n ON n.spreadsheet_id=o.spreadsheet_id AND n.operation_token=o.operation_token
          AND n.sheet_id=c.legacy_sheet_id AND n.state='VERIFIED'
        WHERE r.namespace=? AND EXISTS(SELECT 1 FROM stable_sync_cutover WHERE singleton=1 AND state='ACTIVE'))
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds WHERE state IN ('PREPARING','OPEN'))
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE state='ADMITTED')`;
  const args=[roundId,jobId,version,binding,writerDigest,workbook,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,namespace];
  const choices=await db.prepare(grantSql).bind(...args).all<{isolation_sha256:string;expires_at:string}>();
  const approve=choices.success&&choices.results?.length===1?choices.results[0]:null;
  if(!approve||!scope()||prior&&approve.isolation_sha256!==prior.isolation_sha256)return unavailable;
  const selected=`WITH active AS (${grantSql}) SELECT 1 FROM active WHERE (SELECT count(*) FROM active)=1
    AND isolation_sha256=? AND expires_at=?`;
  const approvedArgs=[...args,approve.isolation_sha256,approve.expires_at];
  const claim=prior?.operation_token??crypto.randomUUID();
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,workbook,writer,key,ids),{
    CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',SERIAL_JOB_PROVENANCE_ENABLED:'true',
    SERIAL_SOURCE_PROVENANCE_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'false',
  });
  let lease=prior?.lease_token;
  if(!prior){
    const claimAdmitted=db.prepare(`INSERT INTO issue348_uat_origin_dispatches(round_id,job_id,worker_version,isolation_sha256,operation_token,created_at)
      SELECT ?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE EXISTS(${selected})
        AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=? AND j.status='PENDING' AND j.attempt_count=0 AND j.serial_lease_generation=0)
        AND NOT EXISTS(SELECT 1 FROM issue348_uat_origin_dispatches)
        AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
        AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
        AND NOT EXISTS(SELECT 1 FROM stable_projection_writes WHERE state<>'VERIFIED')`)
      .bind(roundId,jobId,version,approve.isolation_sha256,claim,...approvedArgs,jobId);
    const admission=await db.batch([readiness,sourceGuard,claimAdmitted]);
    if(admission.length!==3||admission.some(row=>!row.success))return uncertain;
    if(admission[2]?.meta?.changes!==1)return unavailable;
    if(!scope())return uncertain;
    lease=await claimSheetSyncJob(sheets,job)??undefined;
  }
  if(!lease||!scope())return uncertain;
  const leaseId=lease;
  const owns=`SELECT 1 AS ok WHERE EXISTS(${selected})
    AND EXISTS(SELECT 1 FROM issue348_uat_origin_dispatches d JOIN sync_jobs j ON j.job_id=d.job_id
      WHERE d.round_id=? AND d.job_id=? AND d.operation_token=? AND d.accepted_at IS NULL
      AND j.lease_token=? AND j.status='PROCESSING' AND j.attempt_count=1 AND j.serial_lease_generation=1
      AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id!=? OR c.operation_token!=? OR c.state!='HELD')`;
  const ownsArgs=[...approvedArgs,roundId,jobId,claim,lease,workbook,claim];
  const authorize=async()=>scope()&&(await db.prepare(owns).bind(...ownsArgs).first<{ok:number}>())?.ok===1&&scope();
  const guard=()=>db.prepare(`SELECT CASE WHEN EXISTS(${owns}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...ownsArgs);
  const budget=new ReviewRequestBudget(48,'invocation');
  if(action==='prepare'){
    try{
      await withStableWorkbookClaim(sheets,async token=>{
        const proof=await db.batch([guard(),db.prepare(`UPDATE issue348_uat_origin_dispatches SET prepared_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE operation_token=? AND prepared_at IS NULL`).bind(token),db.prepare(requireChange)]);
        if(proof.length!==3||proof.some(row=>!row.success))throw Error('ORIGIN_DISPATCH_PAUSE_UNVERIFIED');
        return 'ORIGIN_PREPARED';
      },job,undefined,budget,{job,lease:leaseId},undefined,{operationToken:claim,admitGuard:guard(),notice:{sheetId:ids.legacyDailyId,authorize}});
      return scope()?pauseReceipt:uncertain;
    }catch{
      await holdStableSyncJob(sheets,job,leaseId,'STABLE_SYNC_REVIEW');
      return uncertain;
    }
  }
  const sending=db.prepare(`UPDATE issue348_uat_origin_dispatches SET sending_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE operation_token=? AND EXISTS(${selected})
      AND EXISTS(SELECT 1 FROM (${preparedSql}) WHERE operation_token=? AND lease_token=?)`)
    .bind(claim,...approvedArgs,...preparedArgs,claim,leaseId);
  const ready=await db.batch([readiness,sourceGuard,sending]);
  if(ready.length!==3||ready.some(row=>!row.success))return uncertain;
  if(ready[2]?.meta?.changes!==1)return unavailable;
  // Group concurrent reads of the fixed synthetic workbook. Transactions and
  // provider mutations still check current D1 authority at their boundaries.
  const readExpiry=Date.parse(approve.expires_at);
  let readUntil=0,refreshRead:Promise<boolean>|undefined;
  const authorizeRead=async()=>{
    if(!scope()||Date.now()>=readExpiry)return false;
    if(Date.now()<readUntil)return true;
    refreshRead??=authorize().then(ok=>{
      readUntil=ok?Math.min(Date.now()+2000,readExpiry):0;
      return ok;
    }).finally(()=>{refreshRead=undefined;});
    return await refreshRead&&scope()&&Date.now()<readExpiry;
  };
  let accepted=false;
  try{
      const source=await readStableExpenseSource(sheets,job,leaseId,claim);
      if(!source||!scope())throw Error('ORIGIN_DISPATCH_SOURCE_UNVERIFIED');
      await insertDailyExpenseUnderClaim(sheets,job,leaseId,claim,source,sheets.CONTINUOUS_DAILY_SHEET!,ids.dailyId,undefined,budget,{
        authorize,authorizeRead,intentGuard:guard(),accepted:async()=>{
          const result=await db.batch([guard(),db.prepare(`UPDATE issue348_uat_origin_dispatches
             SET accepted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE operation_token=? AND accepted_at IS NULL`).bind(claim),
            db.prepare(requireChange)]);
          if(result.length!==3||result.some(row=>!row.success))throw Error('ORIGIN_DISPATCH_ACK_UNVERIFIED');
          accepted=true;
        },
      });
  }catch(error){
    await retainForReview(db,workbook,claim,'OPERATION',error);
    if(!accepted||!(error instanceof Error)||error.message!=='INSERT_DAILY_SNAPSHOT_UNVERIFIED'){
      await holdStableSyncJob(sheets,job,leaseId,'STABLE_SYNC_REVIEW');
      return uncertain;
    }
  }
  if(!accepted)return uncertain;
  const held=await db.batch([
    db.prepare(`UPDATE sync_jobs SET status='REVIEW',last_error='STABLE_SYNC_REVIEW',next_attempt_at=NULL,
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),lease_token=NULL,lease_until=NULL WHERE job_id=? AND lease_token=?
       AND status='PROCESSING' AND attempt_count=1 AND EXISTS(SELECT 1 FROM stable_workbook_claims WHERE spreadsheet_id=?
         AND operation_token=? AND state='REVIEW' AND phase='OPERATION' AND review_reason='INSERT_DAILY_SNAPSHOT_UNVERIFIED')
       AND EXISTS(SELECT 1 FROM issue348_uat_origin_dispatches WHERE job_id=? AND operation_token=? AND accepted_at IS NOT NULL)`)
      .bind(jobId,lease,workbook,claim,jobId,claim),
    db.prepare(`INSERT INTO failed_jobs(id,queue_name,trace_id,job_key,payload_json,error,status,attempt_count,created_at,updated_at)
      SELECT ?,'malipang-jobs',trace_id,entity_type||':'||entity_key||':'||entity_version,?,
        'Error: STABLE_JOB_HOLD_UNCERTAIN','OPEN',1,updated_at,updated_at
      FROM sync_jobs WHERE job_id=? AND status='REVIEW' AND changes()=1
        AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.job_key='EXPENSE:'||sync_jobs.entity_key||':1')`)
      .bind(crypto.randomUUID(),JSON.stringify(job),jobId),
    db.prepare(requireChange),
  ]);
  return held.length===3&&held.every(row=>row.success)&&scope()?{ready:true as const}:uncertain;
}
