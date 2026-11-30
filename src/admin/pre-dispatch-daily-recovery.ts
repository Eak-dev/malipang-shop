import type {Env} from '../types';
import {batchUpdateSpreadsheetWithReply,continuousSheetsReadPolicy,getSheetGridInfo} from '../sheets/client';
import {columnName,legacySourceWallet} from '../sheets/daily-expense';
import {assertContinuousDailyActivated} from '../sheets/continuous-daily-route';
import {dailyPaddingStart,dailyPayloadDigest,dailySnapshotDigest} from '../sheets/continuous-daily-write-evidence';
import {encodeAtomicDailyPayload} from '../sheets/atomic-daily-template';
import {insertContinuousDailyRowRequests} from '../sheets/append-daily-template';
import {batchGetExactSheetValues} from '../sheets/exact-range-read';
import {proveDailyProviderPostimage} from '../sheets/exact-daily-provider-proof';
import {readVerifiedLegacyDailyIds,verifiedInsertDailyPayment} from '../sheets/insert-daily-writer';
import {readLegacyDailyCoverage} from '../sheets/legacy-daily-coverage';
import {verifyDailyCarrierEvidence} from '../sheets/daily-carrier-auth';
import {readContinuousReportHealth} from '../sheets/continuous-report-health';
import {verifyMixedDailyAccounting} from '../sheets/mixed-daily-accounting';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {planStableExpenseProjections} from '../sheets/stable-expense-projection-plan';
import {readObservedDailyIncidentSource} from '../sheets/stable-expense-source';
import {stableExpensePreimageDigest} from '../sheets/stable-expense-preimage';
import {paymentOptionForPair} from '../expense/document';
import {noticeReplace,noticeWasAccepted,stampedNonce} from './exact-pre-cutover-undo-operation';
import {digestPattern,markPreDispatchDailyVerified,pendingDailyJob,preDispatchDailyFingerprint,preDispatchDailyReason,preDispatchDailyReleased,
 readPreDispatchDailyEvidence,readPreDispatchReceipt,recordPreDispatchIntent,releasePreDispatchDaily} from './pre-dispatch-daily-evidence';

export const preDispatchDailyRecoveryPath='/admin/stable-sync/pre-dispatch-daily-recovery';
const actions=['PROBE','RESUME','SETTLE','WRITE_NOTICE','FINALIZE','INSPECT'] as const;
type Action=typeof actions[number];
const paused='พักแก้ไฟล์',ready='พร้อมแก้ไข • มีรายการรอตรวจ';

export async function operatePreDispatchDailyRecovery(env:Env,value:unknown,served:string):Promise<string>{
 if(!value||typeof value!=='object'||Array.isArray(value))return 'HELD';
 const input=value as Record<string,unknown>,action=input.action as Action,pin=env.PRE_DISPATCH_DAILY_INCIDENT_SHA256;
 if(!actions.includes(action)||!pin||!digestPattern.test(pin)||input.fingerprint!==pin||!served||
    input.externalWritersFenced!==true||input.ownerSupervising!==true)return 'HELD';
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const scope=()=>JSON.stringify([env.GOOGLE_SPREADSHEET_ID,env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,
  env.SHEET_EXPENSE_DAILY,env.SHEET_EXPENSE_RAW,env.SHEET_PURCHASE_DETAILS,env.CONTINUOUS_DAILY_SHEET,env.CONTINUOUS_DAILY_SHEET_ID,
  env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_RAW_SHEET_ID,env.CONTINUOUS_DETAIL_SHEET,env.CONTINUOUS_DETAIL_SHEET_ID]);
 const initial=scope();
 const stable=()=>env.DB===db&&scope()===initial&&env.PRE_DISPATCH_DAILY_INCIDENT_SHA256===pin&&env.CF_VERSION_METADATA?.id===served&&
  env.APP_ENV==='production'&&env.RUNTIME_MODE==='production'&&env.SHEETS_SYNC_ENABLED==='true'&&env.STABLE_PHASE1_ENABLED==='true'&&
  env.STABLE_SHEETS_PACING_ENABLED==='true'&&env.STABLE_CANCELLATION_PREIMAGE_ENABLED==='true'&&env.STABLE_RECOVERY_GATE_ENABLED==='false'&&
  env.STABLE_REDRIVE_HOLD_ENABLED==='true'&&env.CONTINUOUS_PUBLICATION_ENABLED!=='true'&&env.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED!=='true';
 if(!stable())return 'HELD';
 try{
  if(await preDispatchDailyReleased(env,pin)&&stable())return 'RELEASED';
  const evidence=await readPreDispatchDailyEvidence(env);
  if(!evidence||await preDispatchDailyFingerprint(evidence)!==pin||!stable())return 'HELD';
  const target=await assertContinuousDailyActivated(env);
  if(!target||target.sheet!==evidence.sheet_name||target.sheetId!==evidence.sheet_id||!stable())return 'HELD';
  const job=pendingDailyJob(evidence);
  const readSource=()=>readObservedDailyIncidentSource(env,job,evidence.operation_token,evidence.source_digest,evidence.marker,
    evidence.projection_state,preDispatchDailyReason);
  const source=await readSource();
  if(!source||source.revision!==evidence.source_revision||!stable())return 'HELD';
  const plan=planStableExpenseProjections(source),record=plan.record;
  const date=/^(\d{4})-(\d{2})-(\d{2})$/.exec(record.transactionDate);
  if(!date||!paymentOptionForPair(record.paymentKey,record.sourceWallet))return 'HELD';
  const dispatch=await readPreDispatchReceipt(env,pin,'DISPATCH');
  const notice=await readPreDispatchReceipt(env,pin,'NOTICE');
  if(dispatch&&dispatch.worker!==served||notice&&(!dispatch||notice.worker!==served||notice.style!==dispatch.style))return 'HELD';
  const budget=new ReviewRequestBudget(40),policy={...continuousSheetsReadPolicy,budget,exactRanges:true as const};
  const fresh=async()=>{
   const next=await readPreDispatchDailyEvidence(env);
   const latest=await readSource();
   return !!next&&next.identity===evidence.identity&&next.projection_state===evidence.projection_state&&
     next.source_revision===source.revision&&latest?.revision===source.revision&&latest.digest===source.digest&&stable();
  };
  const style=()=>stableNoticeStyleFingerprint(env,evidence.notice_identity,notice?ready:paused,notice?.stamp??evidence.notice_stamp,budget,true);
  const coords={sheetId:evidence.sheet_id,row:evidence.target_row,rowCount:evidence.before_rows,columnCount:evidence.before_columns};
  const before=async()=>{
   const grid=await getSheetGridInfo(env,target.sheet,policy);
   if(grid.sheetId!==coords.sheetId||grid.rowCount!==coords.rowCount||grid.columnCount!==coords.columnCount)return null;
   const range=`'${target.sheet.replace(/'/g,"''")}'!A1:${columnName(grid.columnCount)}${grid.rowCount}`;
   const formula=(await batchGetExactSheetValues(env,[range],'FORMULA',policy))[0]!;
   const effective=(await batchGetExactSheetValues(env,[range],'EFFECTIVE',policy))[0]!;
   const snapshot={formula,effective};
   if(JSON.stringify(await getSheetGridInfo(env,target.sheet,policy))!==JSON.stringify(grid)||
      await dailySnapshotDigest(snapshot,coords)!==evidence.before_digest)return null;
   const payment=verifiedInsertDailyPayment(formula,record.paymentKey,Number(date[1]),Number(date[2]),Number(date[3]));
   const legacy=await readLegacyDailyCoverage(env,payment.postingYear,payment.postingMonth,target.sheet,policy);
   const legacyIds=`'${env.SHEET_EXPENSE_DAILY.replace(/'/g,"''")}'!X1:X${legacy.grid.rowCount}`;
   if(!await readVerifiedLegacyDailyIds(env,legacyIds,legacy.grid.rowCount,job.entityKey,policy)||
      !verifyMixedDailyAccounting(snapshot,grid.rowCount,grid.columnCount,payment.postingYear,payment.postingMonth,legacy.coverage)||
      await readContinuousReportHealth(env,{expenseId:job.entityKey,absent:true,absentFromViews:true},undefined,policy)!=='OK')return null;
   const payload=encodeAtomicDailyPayload({expenseId:job.entityKey,postingYear:payment.postingYear,postingMonth:payment.postingMonth,
    postingDay:payment.postingDay,description:record.description.trim(),amountColumn:payment.amountColumn,amountSatang:Number(source.expense.amount_satang),
    category:record.category.trim(),wallet:legacySourceWallet(record.paymentKey,record.sourceWallet),operationMarker:evidence.marker});
   if(await dailyPayloadDigest(payload)!==evidence.payload_digest)return null;
   const noticeStyle=await style();
   if(!noticeStyle||!await verifyDailyCarrierEvidence(env,target.sheet,grid.sheetId,grid.columnCount,formula,
    {entityId:job.entityKey,operationToken:evidence.operation_token,absent:true})||!await fresh())return null;
   const blankTail=dailyPaddingStart(snapshot,grid.rowCount,25)<grid.rowCount;
   return {payload,blankTail,style:noticeStyle};
  };
  const postimage=async()=>{
   if(!dispatch)return null;
   const grid=await getSheetGridInfo(env,target.sheet,policy);
   const extra=grid.rowCount===evidence.before_rows+2;
   if(extra&&!dispatch.blankTail)return null;
   const matched=await proveDailyProviderPostimage(env,job,evidence.operation_token,evidence,source,target,policy,stable,
    readSource,async()=>await style()===dispatch.style,extra,()=>{});
   if(!matched||!await fresh())return null;
   const digest=await stableExpensePreimageDigest(matched.snapshot.formula[evidence.target_row-1]??[],evidence.before_columns);
   if(evidence.projection_state==='VERIFIED'){
    const saved=await db.prepare(`SELECT 1 AS ok FROM stable_expense_projection_preimages WHERE spreadsheet_id=? AND entity_type='EXPENSE'
     AND entity_id=? AND projection='DAILY' AND sheet_id=? AND sheet_name=? AND source_version=? AND source_digest=? AND preimage_width=? AND preimage_digest=?`)
     .bind(book,evidence.entity_id,evidence.sheet_id,evidence.sheet_name,evidence.source_version,evidence.source_digest,evidence.before_columns,digest).first<{ok:number}>();
    if(saved?.ok!==1)return null;
   }
   return digest;
  };

  if(action==='PROBE')return !dispatch&&!notice&&evidence.projection_state==='IN_FLIGHT'&&await before()?'READY':'HELD';
  if(action==='RESUME'){
   if(dispatch||notice||evidence.projection_state!=='IN_FLIGHT')return 'HELD';
   const first=await before();
   if(!first||!budget.reserveMutation())return 'HELD';
   let attempting=false;
   try{
    const requests=insertContinuousDailyRowRequests(target.sheetId,coords.row,coords.rowCount,first.payload,undefined,first.blankTail);
    const result=await batchUpdateSpreadsheetWithReply(env,requests,async()=>{
     const next=await before();
     if(!next||JSON.stringify(next)!==JSON.stringify(first)||!stable())throw Error('PRE_DISPATCH_DAILY_PREIMAGE_CHANGED');
     attempting=true;
     if(!await recordPreDispatchIntent(env,evidence,pin,'DISPATCH',{worker:served,style:first.style,blankTail:first.blankTail})||!stable())
      throw Error('PRE_DISPATCH_DAILY_RESERVATION_UNVERIFIED');
    },budget);
    const replies=(result as {replies?:unknown[]}|null)?.replies;
    return Array.isArray(replies)&&replies.length===requests.length&&stable()?'DAILY_SENT':'DISPATCH_UNKNOWN';
   }catch{return attempting?'DISPATCH_UNKNOWN':'HELD';}
   finally{budget.releaseMutation();}
  }

  const post=await postimage();
  if(!post)return dispatch?'KEEP_HELD':'HELD';
  if(action==='INSPECT')return notice?'NOTICE_MATCHED':evidence.projection_state==='VERIFIED'?'DAILY_VERIFIED':'DAILY_MATCHED';
  if(action==='SETTLE'&&!notice&&evidence.projection_state==='IN_FLIGHT'){
   if(!stable())return 'HELD';
   try{return await markPreDispatchDailyVerified(env,evidence,pin,post)&&stable()?'DAILY_VERIFIED':'SETTLEMENT_UNKNOWN';}
   catch{return 'SETTLEMENT_UNKNOWN';}
  }
  if(evidence.projection_state!=='VERIFIED'||!dispatch||!stable())return 'HELD';
  if(action==='WRITE_NOTICE'&&!notice){
   if(!budget.reserveMutation())return 'HELD';
   const stamp=stampedNonce(),receipt={worker:served,style:dispatch.style,stamp};
   let attempting=false;
   try{
    const reply=await batchUpdateSpreadsheetWithReply(env,[noticeReplace(1,paused,ready),noticeReplace(2,evidence.notice_stamp,stamp)],async()=>{
     if(await style()!==dispatch.style||!await fresh()||!stable())throw Error('PRE_DISPATCH_DAILY_NOTICE_CHANGED');
     attempting=true;
     if(!await recordPreDispatchIntent(env,evidence,pin,'NOTICE',receipt)||!stable())throw Error('PRE_DISPATCH_DAILY_NOTICE_UNVERIFIED');
    },budget);
    return noticeWasAccepted(reply)&&stable()?'NOTICE_SENT':'NOTICE_UNKNOWN';
   }catch{return attempting?'NOTICE_UNKNOWN':'HELD';}
   finally{budget.releaseMutation();}
  }
  if(action==='FINALIZE'&&notice){
   try{
    await releasePreDispatchDaily(env,evidence,pin,notice,post);
    return await preDispatchDailyReleased(env,pin)&&stable()?'RELEASED':'RELEASE_UNKNOWN';
   }catch{return 'RELEASE_UNKNOWN';}
  }
  return 'HELD';
 }catch{return 'HELD';}
}
