import type {SheetsSyncJob} from '../types';
import type {ParkedPilotEnv} from '../sheets/parked-notice-adoption';
import {readCompletedPilotExpenseSource} from '../sheets/stable-expense-source';
import {verifyStableExpenseProjections} from '../sheets/stable-expense-final-check';
import {historicalDailyReceiptDigest,parseHistoricalDailyReceipt,type HistoricalDailyReceipt} from '../sheets/exact-daily-historical-receipt';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {dailyIncidentScope} from './exact-daily-settlement';
import {finishStatus} from './serial-expense-handover';
import {historicalPilotProfile,readHistoricalPilotRoot} from './historical-pilot-root';
import {verifyNormalPilotRow,type PilotReadbackIdentity} from './normal-pilot-readback';

type Input={receipt:HistoricalDailyReceipt;preimageDigest:string};
const digest=/^[0-9a-f]{64}$/;

export function parseHistoricalPilotReadback(body:unknown):Input|null{
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==5)return null;
 const v=body as Record<string,unknown>;
 if(v.action!=='FULL_READBACK'||v.externalWritersFenced!==true||v.ownerSupervising!==true||
   typeof v.preimageDigest!=='string'||!digest.test(v.preimageDigest))return null;
 const receipt=parseHistoricalDailyReceipt(v.historicalReceipt);
 return receipt?{receipt,preimageDigest:v.preimageDigest}:null;
}

/** Independently compare the completed, historically reserved B with the current workbook. */
export async function proveHistoricalPilotReadback(env:ParkedPilotEnv,input:Input,version:string){
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,scope=dailyIncidentScope(env),deadline=Date.now()+210_000;
 const rootVersion=env.HISTORICAL_SERIAL_ROOT_WORKER_VERSION??version;
 const valid=()=>Date.now()<deadline&&env.DB===db&&dailyIncidentScope(env)===scope&&historicalPilotProfile(env,version);
 let stage='CONFIG';
 const unverified=()=>({ok:false as const,outcome:'UNVERIFIED' as const,stage});
 if(!book||!valid())return unverified();
 try{
  const {receipt,preimageDigest}=input,fingerprint=receipt.incidentFingerprint;
  const receiptDigest=await historicalDailyReceiptDigest(receipt);
  if(!valid()||receiptDigest!==env.EXACT_DAILY_HISTORICAL_RECEIPT_SHA256)return unverified();

  stage='INCIDENT';
  const reservation=()=>readHistoricalPilotRoot(env,version,fingerprint,rootVersion);
  const historical=await reservation();
  if(!historical||historical.row.preimageDigest!==preimageDigest||!valid())return unverified();
  const {row:root}=historical;
  const identity={jobId:root.jobId,fingerprint};
  const before=await finishStatus(env,identity,rootVersion);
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
  const latest=await readSource(),after=await finishStatus(env,identity,rootVersion),latestRoot=await reservation();
  if(!valid()||!latest||latest.revision!==source.revision||latest.digest!==source.digest||typeof after==='string'||
    after.proof!==before.proof||JSON.stringify(latestRoot?.row)!==JSON.stringify(root))return unverified();
  return {ok:true as const,outcome:'MATCHED_ALL' as const,proof:after.proof,root:historical};
 }catch{return unverified();}
}

export async function verifyHistoricalPilotReadback(env:ParkedPilotEnv,input:Input,version:string){
 const result=await proveHistoricalPilotReadback(env,input,version);
 return result.ok?{ok:true,outcome:result.outcome}:result;
}

export async function verifyHistoricalRootDailyReadback(env:ParkedPilotEnv,identity:PilotReadbackIdentity,version:string){
 const db=env.DB,prior=env.HISTORICAL_SERIAL_ROOT_WORKER_VERSION,scope=dailyIncidentScope(env);
 if(!prior||prior===version)return false;
 const root=await readHistoricalPilotRoot(env,version,identity.fingerprint,prior,identity.jobId);
 if(!root)return false;
 const before=await finishStatus(env,identity,prior);
 if(typeof before==='string'||!await verifyNormalPilotRow(env,identity,false,prior))return false;
 const after=await finishStatus(env,identity,prior);
 return typeof after!=='string'&&before.proof===after.proof&&
  !!await db.prepare(`SELECT 1 WHERE ${root.guard.sql}`).bind(...root.guard.args).first()&&
  env.DB===db&&dailyIncidentScope(env)===scope&&historicalPilotProfile(env,version);
}
