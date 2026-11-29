import {parkedAuditAction,parkedPilotEnabled,parkedSourceJoins,serialAuditAction,type ParkedPilotEnv} from '../sheets/parked-notice-adoption';
import {dailyIncidentScope,historicalDailySettlementDigest,verifiedHistoricalDailyAudit} from './exact-daily-settlement';
import {isPilotJobId,pilotUuid} from './serial-pilot-identity';

type Reservation={id:string;jobId:string;entityKey:string;traceId:string;epochId:string;priorEntityId:string;priorClaim:string;preimageDigest:string};
export type HistoricalRoot={row:Reservation;version:string;guard:{sql:string;args:string[]}};
const digest=/^[0-9a-f]{64}$/;
const off=(value:string|undefined)=>value===undefined||value==='false';

export function historicalPilotProfile(env:ParkedPilotEnv,version:string):boolean{
 return parkedPilotEnabled(env,version)&&env.EXACT_DAILY_SETTLEMENT_ENABLED==='true'&&
  [env.CONTINUOUS_REVIEW_CLOSE_ENABLED,env.CONTINUOUS_REVOKE_REVIEW_CLOSE_ENABLED,
   env.CONTINUOUS_NOTICE_DISPATCH_ENABLED,env.SERIAL_ATTESTED_HANDOFF_ENABLED].every(off);
}

/** The immutable historical A audit identifies exactly one completed, idle root B. */
export async function readHistoricalPilotRoot(env:ParkedPilotEnv,servedVersion:string,fingerprint:string,
 observationVersion:string,jobId?:string):Promise<HistoricalRoot|null>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,scope=dailyIncidentScope(env);
 const receiptDigest=env.EXACT_DAILY_HISTORICAL_RECEIPT_SHA256,settlementDigest=env.EXACT_DAILY_HISTORICAL_SETTLEMENT_SHA256;
 const valid=()=>env.DB===db&&dailyIncidentScope(env)===scope&&historicalPilotProfile(env,servedVersion);
 if(!book||!receiptDigest||!digest.test(receiptDigest)||!settlementDigest||!digest.test(settlementDigest)||
  !digest.test(fingerprint)||!pilotUuid.test(observationVersion)||
  (observationVersion!==servedVersion&&observationVersion!==env.HISTORICAL_SERIAL_ROOT_WORKER_VERSION)||!valid())return null;
 const rootSql=`FROM admin_audit a ${parkedSourceJoins}
   WHERE a.action=? AND a.reason=? AND w.spreadsheet_id=? AND a.id='issue296:parked:'||w.operation_token
    AND json_extract(a.before_json,'$.historicalSettlementDigest')=?
    AND json_extract(a.after_json,'$.version')=? AND json_type(a.after_json,'$.roundId') IS NULL
    AND ep.epoch_id GLOB 'normal_pilot296_*' AND ep.state='COMPLETE' AND j.status='COMPLETED'
    AND j.lease_token IS NULL AND j.lease_until IS NULL
    AND NOT EXISTS(SELECT 1 FROM admin_audit child WHERE child.action=? AND json_extract(child.before_json,'$.book')=w.spreadsheet_id)
    AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=w.spreadsheet_id)
    AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs active WHERE active.spreadsheet_id=w.spreadsheet_id AND active.state IN ('ARMED','REVIEW'))
    ${observationVersion===servedVersion?'':`AND NOT EXISTS(SELECT 1 FROM sync_jobs active_job WHERE active_job.status='PROCESSING')
     AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox staff WHERE staff.status='PROCESSING')
     AND EXISTS(SELECT 1 FROM expense_events source WHERE source.expense_id=j.entity_key AND source.version=j.entity_version
      AND source.status='CONFIRMED' AND length(source.transaction_date)=10 AND date(source.transaction_date,'+0 days')=source.transaction_date
      AND substr(source.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours'))`}`;
 const args=[parkedAuditAction,fingerprint,book,settlementDigest,observationVersion,serialAuditAction];
 const result=await db.prepare(`SELECT a.id,j.job_id AS jobId,j.entity_key AS entityKey,j.trace_id AS traceId,ep.epoch_id AS epochId,
   old.entity_key AS priorEntityId,w.operation_token AS priorClaim,i.preimage_digest AS preimageDigest ${rootSql} LIMIT 2`)
  .bind(...args).all<Reservation>();
 const row=result.results?.[0];
 if(result.success!==true||result.results?.length!==1||!row||!isPilotJobId(row.jobId,false)||
   (jobId!==undefined&&jobId!==row.jobId)||!digest.test(row.preimageDigest)||
   await historicalDailySettlementDigest(fingerprint,receiptDigest,row.preimageDigest)!==settlementDigest||!valid())return null;
 const audit=verifiedHistoricalDailyAudit({spreadsheet_id:book,claim_token:row.priorClaim,entity_id:row.priorEntityId},
  row.preimageDigest,{receiptDigest,settlementDigest});
 if(!await db.prepare(`SELECT 1 AS ok WHERE ${audit.sql}`).bind(...audit.args).first()||!valid())return null;
 const guard={sql:`EXISTS(SELECT 1 ${rootSql} AND a.id=? AND j.job_id=? AND ep.epoch_id=? AND old.entity_key=?
   AND w.operation_token=? AND i.preimage_digest=?) AND ${audit.sql}`,
  args:[...args,row.id,row.jobId,row.epochId,row.priorEntityId,row.priorClaim,row.preimageDigest,...audit.args]};
 return {row,version:observationVersion,guard};
}
