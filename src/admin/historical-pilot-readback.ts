import type {SheetsSyncJob} from '../types';
import {parkedAuditAction,parkedPilotEnabled,parkedSourceJoins,serialAuditAction,type ParkedPilotEnv} from '../sheets/parked-notice-adoption';
import {readCompletedPilotExpenseSource} from '../sheets/stable-expense-source';
import {verifyStableExpenseProjections} from '../sheets/stable-expense-final-check';
import {historicalDailyReceiptDigest,parseHistoricalDailyReceipt,type HistoricalDailyReceipt} from '../sheets/exact-daily-historical-receipt';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {dailyIncidentScope,historicalDailySettlementDigest,verifiedHistoricalDailyAudit} from './exact-daily-settlement';
import {finishStatus} from './serial-expense-handover';

type Input={receipt:HistoricalDailyReceipt;preimageDigest:string};
type Reservation={id:string;jobId:string;entityKey:string;traceId:string;epochId:string;priorEntityId:string;priorClaim:string};
const digest=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const off=(value:string|undefined)=>value===undefined||value==='false';

export function parseHistoricalPilotReadback(body:unknown):Input|null{
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==5)return null;
 const v=body as Record<string,unknown>;
 if(v.action!=='FULL_READBACK'||v.externalWritersFenced!==true||v.ownerSupervising!==true||
   typeof v.preimageDigest!=='string'||!digest.test(v.preimageDigest))return null;
 const receipt=parseHistoricalDailyReceipt(v.historicalReceipt);
 return receipt?{receipt,preimageDigest:v.preimageDigest}:null;
}

/** Independently compare the completed, historically reserved B with the current workbook. */
export async function verifyHistoricalPilotReadback(env:ParkedPilotEnv,input:Input,version:string){
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,scope=dailyIncidentScope(env),deadline=Date.now()+210_000;
 const valid=()=>Date.now()<deadline&&env.DB===db&&dailyIncidentScope(env)===scope&&parkedPilotEnabled(env,version)&&
  env.EXACT_DAILY_SETTLEMENT_ENABLED==='true'&&[env.CONTINUOUS_REVIEW_CLOSE_ENABLED,env.CONTINUOUS_REVOKE_REVIEW_CLOSE_ENABLED,
   env.CONTINUOUS_NOTICE_DISPATCH_ENABLED,env.SERIAL_ATTESTED_HANDOFF_ENABLED].every(off);
 let stage='CONFIG';
 const unverified=()=>({ok:false,outcome:'UNVERIFIED' as const,stage});
 if(!book||!valid())return unverified();
 try{
  const {receipt,preimageDigest}=input,fingerprint=receipt.incidentFingerprint;
  const receiptDigest=await historicalDailyReceiptDigest(receipt);
  const settlementDigest=await historicalDailySettlementDigest(fingerprint,receiptDigest,preimageDigest);
  if(!valid()||receiptDigest!==env.EXACT_DAILY_HISTORICAL_RECEIPT_SHA256||
    settlementDigest!==env.EXACT_DAILY_HISTORICAL_SETTLEMENT_SHA256)return unverified();

  stage='INCIDENT';
  const reservation=async()=>{
   const result=await db.prepare(`SELECT a.id,j.job_id AS jobId,j.entity_key AS entityKey,j.trace_id AS traceId,ep.epoch_id AS epochId,
     old.entity_key AS priorEntityId,w.operation_token AS priorClaim FROM admin_audit a ${parkedSourceJoins}
     WHERE a.action=? AND a.reason=? AND w.spreadsheet_id=? AND a.id='issue296:parked:'||w.operation_token
      AND i.preimage_digest=? AND json_extract(a.before_json,'$.historicalSettlementDigest')=?
      AND json_extract(a.after_json,'$.version')=? AND json_type(a.after_json,'$.roundId') IS NULL
      AND ep.epoch_id GLOB 'normal_pilot296_*' AND ep.state='COMPLETE' AND j.status='COMPLETED'
      AND NOT EXISTS(SELECT 1 FROM admin_audit child WHERE child.action=? AND json_extract(child.before_json,'$.book')=w.spreadsheet_id)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=w.spreadsheet_id)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs active WHERE active.spreadsheet_id=w.spreadsheet_id AND active.state IN ('ARMED','REVIEW'))
     LIMIT 2`).bind(parkedAuditAction,fingerprint,book,preimageDigest,settlementDigest,version,serialAuditAction).all<Reservation>();
   const row=result.results?.[0];
   return result.success&&result.results?.length===1&&row&&uuid.test(row.jobId)?row:null;
  };
  const root=await reservation();
  if(!root||!valid())return unverified();
  const audit=verifiedHistoricalDailyAudit({spreadsheet_id:book,claim_token:root.priorClaim,entity_id:root.priorEntityId},
   preimageDigest,{receiptDigest,settlementDigest});
  if(!await db.prepare(`SELECT 1 AS ok WHERE ${audit.sql}`).bind(...audit.args).first()||!valid())return unverified();
  const identity={jobId:root.jobId,fingerprint};
  const before=await finishStatus(env,identity,version);
  if(typeof before==='string'||!valid())return unverified();

  stage='SOURCE';
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:root.entityKey,entityVersion:1,traceId:root.traceId};
  const readSource=()=>readCompletedPilotExpenseSource(env,job,root.jobId,root.epochId);
  const source=await readSource();
  if(!source||!valid())return unverified();
  const result=await db.prepare(`SELECT entity_id,projection,sheet_id,sheet_name,source_version,source_digest,state,operation_token
   FROM stable_projection_writes WHERE spreadsheet_id=? AND entity_type='EXPENSE'
   AND (entity_id=? OR substr(entity_id,1,length(?)+1)=?||'|') ORDER BY projection,entity_id LIMIT 503`)
   .bind(book,root.entityKey,root.entityKey,root.entityKey).all<Parameters<typeof verifyStableExpenseProjections>[3][number]>();
  const journals=result.results;
  if(!result.success||!journals||journals.length<2||journals.length>502||journals.some(j=>j.source_digest!==source.digest)||!valid())return unverified();

  stage='READBACK';
  await verifyStableExpenseProjections(env,job,source,journals,undefined,{kind:'continuous-expense',budget:new ReviewRequestBudget(26,'invocation')});
  if(!valid())return unverified();
  const latest=await readSource(),after=await finishStatus(env,identity,version),latestRoot=await reservation();
  if(!valid()||!latest||latest.revision!==source.revision||latest.digest!==source.digest||typeof after==='string'||
    after.proof!==before.proof||JSON.stringify(latestRoot)!==JSON.stringify(root)||
    !await db.prepare(`SELECT 1 AS ok WHERE ${audit.sql}`).bind(...audit.args).first()||!valid())return unverified();
  return {ok:true,outcome:'MATCHED_ALL' as const};
 }catch{return unverified();}
}
