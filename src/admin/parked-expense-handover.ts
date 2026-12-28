import type {SheetsSyncJob} from '../types';
import {readFailedDailyIncidentEvidence,dailyFailedPayloadDigest} from './exact-daily-proof-evidence';
import {dailyIncidentScope,historicalDailySettlementDigest,verifiedHeldDailyGuard} from './exact-daily-settlement';
import {normalExpenseEpochStatements} from '../sheets/continuous-normal-recovery';
import {advancePilot,finishProgress,finishStatus,recordVerifiedPilot,type AdvancePilot,type RecordVerifiedPilot} from './serial-expense-handover';
import {parkedAuditAction,parkedPilotEnabled,parkedSourceJoins,pilotWriteJoins,type ParkedPilotEnv} from '../sheets/parked-notice-adoption';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {assertContinuousDailyActivated} from '../sheets/continuous-daily-route';
import {readObservedDailyIncidentSource} from '../sheets/stable-expense-source';
import {proveDailyProviderPostimage} from '../sheets/exact-daily-provider-proof';
import {historicalDailyReceiptDigest,parseHistoricalDailyReceipt,type HistoricalDailyReceipt} from '../sheets/exact-daily-historical-receipt';
import {proveHistoricalPilotReadback} from './historical-pilot-readback';
import {historicalPilotProfile,readHistoricalPilotRoot} from './historical-pilot-root';
import {isPilotJobId,pilotUuid} from './serial-pilot-identity';

const digest=/^[0-9a-f]{64}$/;
type Select={jobId:string;fingerprint:string;roundId?:string};
type HandoverProof={preimageDigest:string;ownerSupervising:true;externalWritersFenced:true};
type HistoricalAdvanceProof={historicalReceipt:HistoricalDailyReceipt;preimageDigest:string};
type Action=(AdvancePilot & {historical?:HistoricalAdvanceProof}) | RecordVerifiedPilot | Select & ({action:'INSPECT_HANDOVER'}|{action:'FINISH_STATUS'}|{action:'FINISH_PROGRESS'}|
 HandoverProof & ({action:'HANDOVER_ONE'}|{action:'HANDOVER_HISTORICAL_ONE';roundId?:never;historicalReceipt:HistoricalDailyReceipt}));
export function parseParkedPilot(value:unknown):Action|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const v=value as Record<string,unknown>,n=Object.keys(v).length;
 if(!isPilotJobId(v.jobId,v.roundId!==undefined)||typeof v.fingerprint!=='string'||!digest.test(v.fingerprint))return null;
 if(v.roundId!==undefined&&(typeof v.roundId!=='string'||!pilotUuid.test(v.roundId)))return null;
 const select={jobId:v.jobId,fingerprint:v.fingerprint,...(typeof v.roundId==='string'?{roundId:v.roundId}:{})};
 const base=v.roundId===undefined?0:1;
 if((v.action==='INSPECT_HANDOVER'||v.action==='FINISH_STATUS'||v.action==='FINISH_PROGRESS')&&n===3+base)return {...select,action:v.action};
 if(v.action==='RECORD_VERIFIED'&&n===7&&typeof v.roundId==='string'&&typeof v.proof==='string'&&digest.test(v.proof)&&v.externalWritersFenced===true&&v.ownerSupervising===true)
  return {jobId:v.jobId,fingerprint:v.fingerprint,roundId:v.roundId,action:v.action,proof:v.proof,externalWritersFenced:true,ownerSupervising:true};
 if(v.action==='ADVANCE_ONE'&&isPilotJobId(v.nextJobId,base===1)&&v.nextJobId!==v.jobId&&
   typeof v.proof==='string'&&digest.test(v.proof)&&v.externalWritersFenced===true&&v.ownerSupervising===true){
  const advance={...select,action:v.action,nextJobId:v.nextJobId,proof:v.proof,externalWritersFenced:true,ownerSupervising:true} as const;
  if(n===7+base)return advance;
  const historicalReceipt=parseHistoricalDailyReceipt(v.historicalReceipt);
  if(n===9&&base===0&&historicalReceipt?.incidentFingerprint===v.fingerprint&&
   typeof v.preimageDigest==='string'&&digest.test(v.preimageDigest))return {...advance,historical:{historicalReceipt,preimageDigest:v.preimageDigest}};
 }
 if(typeof v.preimageDigest==='string'&&digest.test(v.preimageDigest)&&v.externalWritersFenced===true&&v.ownerSupervising===true){
  const proof={preimageDigest:v.preimageDigest,externalWritersFenced:true,ownerSupervising:true} as const;
  if(v.action==='HANDOVER_ONE'&&n===6+base)return {...select,action:v.action,...proof};
  if(v.action==='HANDOVER_HISTORICAL_ONE'&&n===7&&base===0){
   const historicalReceipt=parseHistoricalDailyReceipt(v.historicalReceipt);
   if(historicalReceipt?.incidentFingerprint===v.fingerprint)return {jobId:v.jobId,fingerprint:v.fingerprint,action:v.action,...proof,historicalReceipt};
  }
 }
 return null;
}

async function inspect(env:ParkedPilotEnv,action:Select){
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,args=[parkedAuditAction,action.jobId,action.fingerprint,book];
 const any=await db.prepare("SELECT count(*) n FROM admin_audit WHERE action=? AND entity_key=? AND reason=? AND json_extract(before_json,'$.book')=?").bind(...args).first<{n:number}>();
 if(any?.n===0)return 'ABSENT';
 if(any?.n!==1)return 'HELD';
 const row=await db.prepare(`SELECT c.phase,c.state AS claim_state,o.state AS operation,ep.state epoch,j.status job,
 CASE WHEN j.lease_token IS NOT NULL AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 1 ELSE 0 END leased,
 CASE WHEN j.attempt_count=0 AND j.lease_token IS NULL AND j.lease_until IS NULL THEN 1 ELSE 0 END untouched,

 EXISTS(SELECT 1 FROM stable_projection_writes p ${pilotWriteJoins} JOIN stable_expense_projection_preimages pi ON pi.spreadsheet_id=p.spreadsheet_id AND pi.entity_type=p.entity_type AND pi.entity_id=p.entity_id AND pi.projection=p.projection AND pi.source_version=p.source_version AND pi.source_digest=p.source_digest AND pi.sheet_id=p.sheet_id AND pi.sheet_name=p.sheet_name
 WHERE p.spreadsheet_id=w.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=j.entity_key AND p.source_version=j.entity_version AND p.projection='DAILY' AND p.operation_token=json_extract(a.after_json,'$.token') AND p.state='VERIFIED') daily
 FROM admin_audit a ${parkedSourceJoins}
 LEFT JOIN stable_workbook_claims c ON c.spreadsheet_id=ep.spreadsheet_id AND c.operation_token=json_extract(a.after_json,'$.token')
 LEFT JOIN stable_recovery_operations o ON o.epoch_id=ep.epoch_id AND o.operation_token=json_extract(a.after_json,'$.token')
 WHERE a.action=? AND a.entity_key=? AND a.reason=? AND w.spreadsheet_id=?
 ${action.jobId.startsWith('sync_')?"AND json_type(a.after_json,'$.roundId') IS NULL":''}`).bind(...args).first<{phase:string|null;claim_state:string|null;operation:string|null;daily:number;epoch:string;job:string;leased:number;untouched:number}>();
 if(row?.operation==='VERIFIED'&&row.daily===1&&row.claim_state===null)return 'STAGE_VERIFIED';
 if(row?.claim_state==='HELD'&&row.phase==='PILOT_RESERVED'&&row.operation===null&&row.epoch==='ARMED'&&(row.job==='PENDING'&&row.untouched===1||row.job==='PROCESSING'&&row.leased===1))return 'RESERVED';
 if(row?.claim_state==='HELD'&&row.phase==='PILOT_ADOPTED'&&row.operation==='ADMITTED'&&row.epoch==='ARMED'&&row.job==='PROCESSING'&&row.leased===1)return 'ADOPTED';
 return 'HELD';
}

type ScopedUatReservation={noticeSheetId:number;valid:()=>boolean;authorize:()=>Promise<boolean>;
 authorizeRead:()=>Promise<boolean>;guards:readonly D1PreparedStatement[]};

export async function operateParkedPilot(env:ParkedPilotEnv,action:Action,version:string,restricted?:ScopedUatReservation){
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const prior=dailyIncidentScope(env),rootVersion=env.HISTORICAL_SERIAL_ROOT_WORKER_VERSION;
 const historicalHandover=action.action==='HANDOVER_HISTORICAL_ONE'||action.action==='ADVANCE_ONE'&&action.historical!==undefined;
 const valid=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&dailyIncidentScope(env)===prior&&parkedPilotEnabled(env,version)&&
  (!historicalHandover||historicalPilotProfile(env,version))&&(!restricted||restricted.valid());
 const held=()=>({ok:false,outcome:'HELD'});let submitted=false;
 if(restricted&&(env.APP_ENV!=='uat'||env.RUNTIME_MODE!=='shadow'||action.action!=='HANDOVER_ONE'||!action.roundId||
   !Number.isSafeInteger(restricted.noticeSheetId)||restricted.noticeSheetId<0||restricted.guards.length===0))return held();
 if(action.action==='ADVANCE_ONE'){
  if(!action.historical)return advancePilot(env,action,version,valid);
  if(action.roundId||!rootVersion||rootVersion===version||!valid())return held();
  const {historicalReceipt:receipt,preimageDigest}=action.historical;
  if(receipt.incidentFingerprint!==action.fingerprint)return held();
  const proof=await proveHistoricalPilotReadback(env,{receipt,preimageDigest},version);
  if(!proof.ok||proof.root.row.jobId!==action.jobId||proof.root.version!==rootVersion||proof.proof!==action.proof||!valid())return held();
  return advancePilot(env,action,version,valid,proof.root);
 }
 if(action.action==='RECORD_VERIFIED')return recordVerifiedPilot(env,action,version,valid);
 if(action.action==='FINISH_PROGRESS'){
  try{const progress=valid()?await finishProgress(env,action,version):null;if(progress&&valid())return progress;}catch{/* Evidence unavailable. */}
  return {ok:false,outcome:'UNVERIFIED'};
 }
 if(action.action==='FINISH_STATUS'){
  try{
   let outcome=valid()?await finishStatus(env,action,version):'UNVERIFIED';
   if(outcome==='UNVERIFIED'&&!action.roundId&&rootVersion&&rootVersion!==version&&valid()){
    const root=await readHistoricalPilotRoot(env,version,action.fingerprint,rootVersion,action.jobId);
    if(root){
     const completed=await finishStatus(env,action,rootVersion);
     if(typeof completed!=='string'&&await db.prepare(`SELECT 1 WHERE ${root.guard.sql}`).bind(...root.guard.args).first())outcome=completed;
    }
   }
   if(valid()&&outcome!=='UNVERIFIED')return typeof outcome==='string'?{ok:true,outcome}:outcome;
  }catch{/* Lack of D1 proof ends this read-only observation. */}
  return {ok:false,outcome:'UNVERIFIED'};
 }
 if(!valid()||!book)return held();
 try{
  if(action.action==='INSPECT_HANDOVER'){const outcome=await inspect(env,action);return valid()?{ok:true,outcome}:held();}
  const e=await readFailedDailyIncidentEvidence(env,action.fingerprint);
  if(!e||e.projection_state!=='VERIFIED'||!valid())return held();
  let historicalProof;
  if(action.action==='HANDOVER_HISTORICAL_ONE'){
   const receiptDigest=await historicalDailyReceiptDigest(action.historicalReceipt);
   const settlementDigest=await historicalDailySettlementDigest(action.fingerprint,receiptDigest,action.preimageDigest);
   if(action.historicalReceipt.incidentFingerprint!==action.fingerprint||receiptDigest!==env.EXACT_DAILY_HISTORICAL_RECEIPT_SHA256||
    settlementDigest!==env.EXACT_DAILY_HISTORICAL_SETTLEMENT_SHA256||!valid())return held();
   historicalProof={receiptDigest,settlementDigest};
  }
  const guard=verifiedHeldDailyGuard(e,action.preimageDigest,historicalProof);
  // Confirm the observation query is usable on this schema before giving B the claim.
  if(await finishStatus(env,action,version)!=='NOT_STARTED'||
   !await db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.args).first()||!valid())return held();
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:e.entity_id,entityVersion:e.source_version,traceId:e.trace_id};
  const readSource=()=>readObservedDailyIncidentSource(env,job,e.claim_token,e.source_digest,e.marker,'VERIFIED');
  const source=await readSource(),target=await assertContinuousDailyActivated(env);
  if(!source||source.revision!==e.source_revision||!target||target.sheetId!==e.sheet_id||target.sheet!==e.sheet_name||!valid())return held();
  const budget=new ReviewRequestBudget(48,'invocation');
  if(restricted&&(!await restricted.authorize()||!valid()))return held();
  const oauthLease=restricted?await createGoogleOAuthLease(env,budget,60000):undefined;
  if(restricted&&(!await restricted.authorize()||!valid()))return held();
  const policy={kind:'continuous-expense' as const,budget,
   ...(restricted?{authorizeRead:restricted.authorizeRead}:{}),...(oauthLease?{oauthLease}:{})};
  const notice=()=>stableNoticeStyleFingerprint(env,e.notice_identity,'พักแก้ไฟล์',e.notice_stamp,budget,true,
    restricted?.noticeSheetId,restricted?.authorize);
  const style=await notice();
  if(!style||!valid())return held();
  const proof=await proveDailyProviderPostimage(env,job,e.claim_token,{...e,operation_token:e.claim_token},source,target,policy,
   valid,readSource,async()=>await notice()===style,restricted?'either':true,()=>{},true,
   action.action==='HANDOVER_HISTORICAL_ONE'?{fingerprint:action.fingerprint,receipt:action.historicalReceipt}:undefined);
  const row=proof?.snapshot.formula[e.target_row-1];
  if(!row||row.length>e.before_columns||await dailyFailedPayloadDigest(JSON.stringify(Array.from({length:e.before_columns},(_,i)=>row[i]===''||row[i]===undefined?null:row[i])))!==action.preimageDigest||!valid())return held();

  const now=new Date().toISOString(),epoch='normal_pilot296_'+crypto.randomUUID(),token=crypto.randomUUID();
  const before=JSON.stringify({book,oldToken:e.claim_token,job:e.job_id,failed:e.failed_id,failedUpdated:e.failed_updated,
   stamp:e.notice_stamp,identity:e.notice_identity,style,revision:e.source_revision,preimage:action.preimageDigest,
   ...(historicalProof?{historicalSettlementDigest:historicalProof.settlementDigest}:{})});
  const auditId='issue296:parked:'+e.claim_token,after=JSON.stringify({version,epoch,token,...(action.roundId?{roundId:action.roundId}:{})});
  const advance=db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok");
  const [arm,admit]=normalExpenseEpochStatements(env,epoch,now,action.jobId);
  if(!arm||!admit||!valid()||restricted&&!await restricted.authorize())return held();
  // Each step is required. A zero-row delete, admission or reservation aborts
  // the entire D1 batch; a provider call is never made by this transaction.
  submitted=true;
  const guards=restricted?.guards??[];
  const result=await db.batch([...guards,
   db.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at) SELECT ?,?,?,?,?,?,? WHERE ${guard.sql}
    AND NOT EXISTS(SELECT 1 FROM admin_audit WHERE action=?)`).bind(auditId,parkedAuditAction,action.jobId,action.fingerprint,before,after,now,...guard.args,parkedAuditAction),advance,
   db.prepare("DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='REVIEW' AND phase='OPERATION' AND review_reason='INSERT_DAILY_SNAPSHOT_UNVERIFIED'").bind(book,e.claim_token),advance,
   arm,advance,admit,advance,
   db.prepare("INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,created_at,updated_at) VALUES(?,?,'HELD','PILOT_RESERVED',?,?)").bind(book,token,now,now),advance
  ]);
  if(result.length!==10+guards.length||result.some(x=>x.success!==true)||!valid())return {ok:false,outcome:'UNCERTAIN'};
  return {ok:true,outcome:'RESERVED'};
 }catch{return submitted?{ok:false,outcome:'UNCERTAIN'}:held();}
}
