import type {Env} from '../types';
import {batchUpdateSpreadsheetWithReply} from '../sheets/client';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {beginExactUndoNotice,finalizeExactUndoClaim,readExactUndoCompletion,readExactUndoNotice,readExactUndoPostimage,type UndoNoticeReceipt} from './exact-pre-cutover-undo-audit';
import {exactUndoClaimFingerprint,exactUndoClaimJson,readExactUndoClaim} from './exact-pre-cutover-undo-claim';
import {verifyExactUndoProviderBoundary} from './exact-pre-cutover-undo-provider';

export const exactUndoRecoveryPath='/admin/stable-sync/pre-cutover-undo-recovery';
type Action='PROBE'|'WRITE_NOTICE'|'INSPECT'|'COMMIT';
type Input={action:Action;fingerprint:string;externalWritersFenced?:boolean;ownerSupervising?:boolean};
type Outcome='HELD'|'READY'|'NOTICE_SENT'|'NOTICE_UNKNOWN'|'NOTICE_MATCHED'|'COMMIT_UNKNOWN'|'COMPLETE';
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const paused='พักแก้ไฟล์';
const ready='พร้อมแก้ไข • มีรายการรอตรวจ';
const originalNoticeSheetId=1815870717;
const mutating=(action:Action)=>action==='WRITE_NOTICE'||action==='COMMIT';

export function parseExactUndoRecovery(value:unknown):Input|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const input=value as Partial<Input>;
 if((input.action!=='PROBE'&&input.action!=='WRITE_NOTICE'&&input.action!=='INSPECT'&&input.action!=='COMMIT')||
    typeof input.fingerprint!=='string'||!hex.test(input.fingerprint))return null;
 if(mutating(input.action)){
  if(Object.keys(input).length!==4||input.externalWritersFenced!==true||input.ownerSupervising!==true)return null;
 }else if(Object.keys(input).length!==2)return null;
 return input as Input;
}

export function stampedNonce():string{
 const parts=new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
 }).formatToParts(new Date());
 const value=(part:string)=>parts.find(x=>x.type===part)?.value;
 const nonce=crypto.randomUUID().replaceAll('-','');
 return `${value('year')}-${value('month')}-${value('day')} ${value('hour')}:${value('minute')}:${value('second')} • ${nonce}`;
}

export function noticeReplace(column:1|2,find:string,replacement:string){
 return {findReplace:{range:{sheetId:originalNoticeSheetId,startRowIndex:0,endRowIndex:1,startColumnIndex:column,endColumnIndex:column+1},
  find,replacement,matchCase:true,matchEntireCell:true,searchByRegex:false,includeFormulas:false}};
}

export function noticeWasAccepted(result:unknown):boolean{
 const reply=(result as {replies?:Array<{findReplace?:{valuesChanged?:number;occurrencesChanged?:number;formulasChanged?:number}}>}|null)?.replies;
 return Array.isArray(reply)&&reply.length===2&&reply.every(item=>item.findReplace?.valuesChanged===1&&
  item.findReplace.occurrencesChanged===1&&(item.findReplace.formulasChanged??0)===0);
}

/** All writes belong to one historical hold. An uncertain notice is inspected
 * by its unpredictable stamp. There is no route that re-sends it. */
export async function operateExactUndoRecovery(env:Env,input:Input,served:string):Promise<Outcome>{
 const {action,fingerprint}=input,db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const scope=()=>JSON.stringify([env.GOOGLE_SPREADSHEET_ID,env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,
  env.SHEET_EXPENSE_DAILY,env.CONTINUOUS_DAILY_SHEET,env.CONTINUOUS_DAILY_SHEET_ID,env.SHEET_EXPENSE_RAW,env.SHEET_PURCHASE_DETAILS,
  env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_RAW_SHEET_ID,env.CONTINUOUS_DETAIL_SHEET,env.CONTINUOUS_DETAIL_SHEET_ID]);
 const initial=scope(),stable=()=>env.DB===db&&scope()===initial&&env.APP_ENV==='production'&&env.RUNTIME_MODE==='production'&&
  env.CF_VERSION_METADATA?.id===served&&env.PRE_CUTOVER_UNDO_RECOVERY_SHA256===fingerprint&&env.STABLE_RECOVERY_GATE_ENABLED==='true'&&
  env.MONTHLY_REPORT_OPERATOR_ENABLED==='false'&&
  env.STABLE_PHASE1_ENABLED==='true'&&env.STABLE_SCOPED_REVIEW_ENABLED==='true'&&env.STABLE_SHEETS_PACING_ENABLED==='true'&&
  env.SHEETS_SYNC_ENABLED==='true'&&env.CONTINUOUS_DAILY_ENABLED==='true'&&
  env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED!=='true'&&env.CONTINUOUS_PUBLICATION_ENABLED!=='true'&&env.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED!=='true';
 if(!parseExactUndoRecovery(input)||!book||!uuid.test(served)||!stable())return 'HELD';

 try{
  const budget=new ReviewRequestBudget(40);
  const verifyCompleted=async(receipt:UndoNoticeReceipt)=>{
   if(receipt.workerVersion!==served||!stable())return false;
   const prior=await readExactUndoPostimage(env,receipt);
   return !!(prior&&await verifyExactUndoProviderBoundary(env,prior,budget)&&
    await stableNoticeStyleFingerprint(env,prior.notice_identity,ready,receipt.stamp,budget,true)===receipt.style&&
    await readExactUndoPostimage(env,receipt)&&stable());
  };
  const completion=await readExactUndoCompletion(env,fingerprint);
  if(completion)return action==='INSPECT'&&await verifyCompleted(completion)?'COMPLETE':'HELD';
  const evidence=await readExactUndoClaim(env);
  if(!evidence||await exactUndoClaimFingerprint(evidence)!==fingerprint||!stable())return 'HELD';
  const intent=await readExactUndoNotice(env,fingerprint);
  if(intent&&(intent.undoJob!==evidence.undo_job||intent.workerVersion!==served)||!stable())return 'HELD';
  const verify=async(status:string,stamp:string,style?:string)=>{
   if(!await verifyExactUndoProviderBoundary(env,evidence,budget)||!stable())return null;
   const observed=await stableNoticeStyleFingerprint(env,evidence.notice_identity,status,stamp,budget,true);
   const fresh=await readExactUndoClaim(env);
   return observed&&(!style||observed===style)&&fresh&&fresh.source_revision===evidence.source_revision&&
    exactUndoClaimJson(fresh)===exactUndoClaimJson(evidence)&&stable()?observed:null;
  };

  if(action==='PROBE')return !intent&&await verify(paused,evidence.notice_stamp)?'READY':'HELD';
  if(action==='WRITE_NOTICE'){
   if(intent)return 'HELD';
   const style=await verify(paused,evidence.notice_stamp);
   if(!style||!budget.reserveMutation())return 'HELD';
   const stamp=stampedNonce();
   let reserved:UndoNoticeReceipt|null=null;
   let reserving=false;
   try{
    const response=await batchUpdateSpreadsheetWithReply(env,[noticeReplace(1,paused,ready),noticeReplace(2,evidence.notice_stamp,stamp)],async()=>{
     if(reserved||await verify(paused,evidence.notice_stamp,style)!==style||!stable())throw Error('UNDO_NOTICE_PREIMAGE_UNVERIFIED');
     reserving=true;
     reserved=await beginExactUndoNotice(env,evidence,fingerprint,{workerVersion:served,style,stamp});
     reserving=false;
     if(!reserved||!stable())throw Error('UNDO_NOTICE_INTENT_UNVERIFIED');
    },budget);
    return reserved&&noticeWasAccepted(response)&&stable()?'NOTICE_SENT':'NOTICE_UNKNOWN';
   }catch{return reserved||reserving?'NOTICE_UNKNOWN':'HELD';}
   finally{budget.releaseMutation();}
  }

  if(!intent||!await verify(ready,intent.stamp,intent.style))return 'HELD';
  if(action==='INSPECT')return 'NOTICE_MATCHED';
  if(action!=='COMMIT'||!stable())return 'HELD';
  try{
   if(!await finalizeExactUndoClaim(env,evidence,intent))return 'COMMIT_UNKNOWN';
   const receipt=await readExactUndoCompletion(env,fingerprint);
   return receipt&&JSON.stringify(receipt)===JSON.stringify(intent)&&await verifyCompleted(receipt)?'COMPLETE':'COMMIT_UNKNOWN';
  }catch{return 'COMMIT_UNKNOWN';}
 }catch{return 'HELD';}
}
