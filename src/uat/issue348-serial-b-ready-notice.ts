import {batchUpdateSpreadsheetWithReply} from '../sheets/client';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeCompareAndSwapAcknowledged,stableNoticeCompareAndSwapRequests,stableNoticeStyleFingerprint,stableNoticeTimestamp} from '../sheets/stable-edit-notice';
import type {Env} from '../types';

type Transition={sheets:Env;sheetId:number;kind:'write'|'recover';stamp:string|null;original:string;identity:string;style:string;
  authorize:(stamp:string|null)=>Promise<boolean>;reserve:(stamp:string)=>Promise<void>;finish:(stamp:string)=>Promise<void>};
const ready='พร้อมแก้ไข',paused='พักแก้ไฟล์';

export async function settleBReadyNotice({sheets,sheetId,kind,stamp,original,identity,style,authorize,reserve,finish}:Transition){
  const budget=new ReviewRequestBudget(28,'invocation');
  if(!await authorize(stamp))return 'BLOCKED' as const;
  const oauth=await createGoogleOAuthLease(sheets,budget,60000);
  const notice=(state:string,when:string,pin:string|null)=>
    stableNoticeStyleFingerprint(sheets,identity,state,when,budget,true,sheetId,()=>authorize(pin),oauth);
  if(kind==='write'){
    if(stamp)return 'RETAINED' as const;
    const next=stableNoticeTimestamp();
    if(next===original||await notice(paused,original,null)!==style)return 'BLOCKED' as const;
    await reserve(next);
    stamp=next;
    try{
      if(!budget.reservePost(4)||!budget.reserveMutation())return 'RETAINED' as const;
      const result=await batchUpdateSpreadsheetWithReply(sheets,stableNoticeCompareAndSwapRequests(sheetId,[paused,original],[ready,next]),async()=>{
        if(await notice(paused,original,next)!==style||!await authorize(next))throw Error('B_READY_NOTICE_CHANGED');
      },budget,oauth);
      if(!stableNoticeCompareAndSwapAcknowledged(result))return 'RETAINED' as const;
    }finally{budget.releaseMutation();budget.releasePost();}
  }
  if(stamp&&await notice(ready,stamp,stamp)===style&&await authorize(stamp))await finish(stamp);
  return 'RETAINED' as const;
}
