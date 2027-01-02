import type {Env,SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {readEndNoticeReady} from '../sheets/stable-edit-notice';
import {stablePacingValid} from '../sheets/stable-sheet-pacing';
import {assertContinuousNoticeActivation} from '../sheets/continuous-notice-activation';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {readHistoricalExpenseItemIds,readVerifiedExpenseNeighbor} from '../sheets/stable-expense-source';
import {verifyAbsentLedgers,verifyDaily} from './normal-notice-429-recovery';
import {endNoticeSql,type EndNoticeEvidence} from './end-notice-evidence';

const digest=(s:string)=>sha256Hex(new TextEncoder().encode(s).buffer);
const hex=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const held={ok:false,outcome:'HELD'} as const;
const release='END_NOTICE_437_RELEASED';
const grant='END_NOTICE_437_GRANT';
const receiptId=(pin:string)=>'end-notice-437:'+pin;
const guard="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('end notice guard','$') END AS ok";
const permission=`SELECT 1 FROM admin_audit WHERE id=? AND action='${grant}' AND entity_key=? AND reason=?
 AND json_extract(after_json,'$.worker')=? AND json_extract(after_json,'$.proof')=?
 AND julianday(created_at) BETWEEN julianday('now','-120 seconds') AND julianday('now')
 AND julianday(json_extract(after_json,'$.expires'))>julianday('now')`;
type Permit={id:string;secretHash:string;pin:string;version:string;proof:string};
const args=(p:Permit)=>[p.id,p.pin,p.secretHash,p.version,p.proof];

export function matchesReadyWindow(e:EndNoticeEvidence,stamp:string){
 const ready=Date.parse(stamp.replace(' ','T')+'+07:00');
 const paused=Date.parse(e.notice_stamp.replace(' ','T')+'+07:00');
 const start=Date.parse(e.created_at),end=Date.parse(e.reviewed_at);
 // The provider timestamp is precise only to whole seconds.
 return paused>=start-1000&&paused<ready&&ready<=end&&end-ready<3000&&end-start<120000;
}

async function observe(env:Env,e:EndNoticeEvidence) {
 const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:e.entity_id,entityVersion:e.version,traceId:e.trace_id};
 const budget=new ReviewRequestBudget(40);
 await assertContinuousNoticeActivation(env,job);
 const before=await readEndNoticeReady(env,e.notice_identity,budget);
 if(!before||!matchesReadyWindow(e,before.stamp))return null;
 const source=await readVerifiedExpenseNeighbor(env,job,e.source_digest);
 if(!source||source.revision!==e.revision||!await verifyDaily(env,e,job,source,budget,true))return null;
 const ids=await readHistoricalExpenseItemIds(env,source);
 if(ids.some(id=>!/^item_[A-Za-z0-9_-]{1,128}$/.test(id))||!await verifyAbsentLedgers(env,e,budget,false,ids))return null;
 const after=await readEndNoticeReady(env,e.notice_identity,budget);
 if(after?.digest!==before.digest)return null;
 return digest(JSON.stringify(['437-ready-daily-v1',e.identity,before.digest]));
}

// Re-evaluate the entire candidate and permission inside the write transaction.
// Never update the expense, job, journal, Sheets or queue. Reserve a full pacing
// interval so ordinary writers cannot race the receipt readback on release.
export async function releaseEndNotice(db:D1Database,e:EndNoticeEvidence,p:Permit){
 const receipt=receiptId(p.pin);
 const result=await db.batch([
  db.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
   SELECT ?,'${release}',job_id,?,json_object('claim',claim,'identity',identity),
    json_object('grant',?,'worker',?,'proof',?,'revision',revision),strftime('%Y-%m-%dT%H:%M:%fZ','now')
   FROM (${endNoticeSql}) WHERE identity=? AND revision=? AND EXISTS(${permission})
    AND NOT EXISTS(SELECT 1 FROM admin_audit WHERE action='${release}')`)
   .bind(receipt,p.pin,p.id,p.version,p.proof,e.book,e.identity,e.revision,...args(p)),
  db.prepare(guard),
  db.prepare(`UPDATE stable_sheet_pacing SET last_admission_ms=unixepoch('now')*1000+999
   WHERE spreadsheet_id=? AND last_admission_ms<unixepoch('now')*1000-75000`).bind(e.book),
  db.prepare(guard),
  db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='REVIEW'
   AND phase='END_NOTICE' AND review_reason='STABLE_NOTICE_READ:HTTP_429' AND notice_stamp=? AND notice_identity=?`)
   .bind(e.book,e.claim,e.notice_stamp,e.notice_identity),
  db.prepare(guard),
  db.prepare(`SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
   AND EXISTS(SELECT 1 FROM sync_alert_incidents WHERE incident_id=? AND state='CLOSED')
   AND EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action='${release}' AND reason=?)
   THEN 1 ELSE json_extract('end notice readback','$') END AS ok`).bind(e.alert,receipt,p.pin)
 ]);
 // D1 meta.changes may include alert triggers. The in-transaction SQL guards
 // use SQLite changes() for the directly affected row and verify the receipt.
 return result.length===7&&result.every(r=>r.success===true)&&[1,3,5,6].every(i=>(result[i]?.results?.[0] as {ok?:number}|undefined)?.ok===1);
}

export async function operateEndNotice(env:Env,body:unknown,version:string){
 if(!body||typeof body!=='object'||Array.isArray(body))return held;
 const {action,pin,proof,nonce,grantId}=body as Record<string,unknown>;
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const valid=()=>env.DB===db&&book&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===version&&
  env.APP_ENV==='production'&&env.RUNTIME_MODE==='production'&&env.ISSUE348_ROUND_ORIGIN_ENABLED==='true'&&
  env.STABLE_RECOVERY_GATE_ENABLED==='false'&&env.STABLE_REDRIVE_HOLD_ENABLED==='true'&&env.SHEETS_SYNC_ENABLED==='true'&&
  env.CONTINUOUS_DAILY_ENABLED==='true'&&env.STABLE_CANCELLATION_PREIMAGE_ENABLED==='true'&&stablePacingValid(env);
 if(!valid()||!hex(pin)||typeof action!=='string'||!['INSPECT','RELEASE','READBACK'].includes(action)||
    Object.keys(body).sort().join(',')!==(action==='RELEASE'?'action,grantId,nonce,pin,proof':'action,pin'))return held;
 const prior=await db.prepare(`SELECT reason FROM admin_audit WHERE id=? AND action='${release}'`)
  .bind(receiptId(pin)).first<{reason:string}>();
 if(prior)return prior.reason===pin&&valid()?{ok:true,outcome:'RECEIPT'}:held;
 if(action==='READBACK')return {ok:true,outcome:'NO_RECEIPT'};
 let permit:Permit|undefined;
 if(action==='RELEASE'){
  if(!hex(proof)||!hex(nonce)||typeof grantId!=='string'||!/^end-notice-437-grant:[0-9a-f-]{36}$/.test(grantId))return held;
  permit={id:grantId,secretHash:await digest(nonce),pin,version,proof};
  if(!await db.prepare(permission).bind(...args(permit)).first())return held;
 }
 const read=async()=>{
  const rows=await db.prepare(endNoticeSql).bind(book).all<EndNoticeEvidence>();
  if(!rows.success||rows.results?.length!==1)return null;
  const e=rows.results[0]!;
  return await digest(e.identity)===pin&&valid()?e:null;
 };
 const e=await read();
 if(!e)return held;
 const verified=await observe(env,e);
 if(!verified||e.revision!==(await read())?.revision||!valid())return held;
 if(action==='INSPECT')return {ok:true,outcome:'PROVED',proof:verified};
 if(!permit||verified!==permit.proof)return held;
 return await releaseEndNotice(db,e,permit)&&valid()?{ok:true,outcome:'RELEASED'}:held;
}
