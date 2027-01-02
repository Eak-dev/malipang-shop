import {dailyNames} from './daily-names';
import type {Env} from '../types';
import type {ReviewRequestBudget} from './review-request-budget';
import type {GoogleOAuthLease} from './google-auth';
import {getGoogleAccessToken} from './google-auth';
import {batchWriteValues,batchWriteContinuousNoticeValues,batchUpdateSpreadsheetWithReply,parseRetryAfterSeconds,retryIdempotentRead,SheetsHttpError,SheetsReadNetworkError} from './client';
import {readSheetsBody} from './bounded-response';
import {fetchWithTimeout} from '../shared/async';
import {numberEnv} from '../shared/env';
import {stableFaultReason} from './stable-fault';

const names=['MLP_DAILY_STATUS','MLP_DAILY_STATUS_TIME'] as const;
type Range={namedRangeId:string;sheetId:number;row:number;column:number};
type Cell={value:unknown;note:unknown;validation:unknown;format:unknown;textRuns:unknown;chips:unknown};
type Snapshot={ranges:[Range,Range];cells:[Cell,Cell]};
const integer=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>=0;
const encode=(v:unknown)=>JSON.stringify(v);
const scope=(e:Env)=>encode([e.GOOGLE_SPREADSHEET_ID,e.SHEET_EXPENSE_DAILY,e.GOOGLE_SERVICE_ACCOUNT_EMAIL,e.GOOGLE_PRIVATE_KEY_BASE64,e.EXTERNAL_API_TIMEOUT_MS,e.STABLE_PHASE1_ENABLED,e.DAILY_TAB_MAPPING,e.CONTINUOUS_DAILY_SHEET_ID]);
function overlaps(a:Range,r:Record<string,unknown>):boolean{
 const sr=r.startRowIndex??0,sc=r.startColumnIndex??0,er=r.endRowIndex??Number.MAX_SAFE_INTEGER,ec=r.endColumnIndex??Number.MAX_SAFE_INTEGER;
 if(!integer(sr)||!integer(sc)||!integer(er)||!integer(ec)||sr>=er||sc>=ec)throw Error('STABLE_NOTICE_STRUCTURE');
 return a.row>=sr&&a.row<er&&a.column>=sc&&a.column<ec;
}
async function get(env:Env,path:string,budget?:ReviewRequestBudget,oauthLease?:GoogleOAuthLease,authorizeRead?:()=>Promise<boolean>):Promise<unknown>{
 const tabs=dailyNames(env);
 const token=await getGoogleAccessToken(env,budget,oauthLease),timeout=numberEnv(env.EXTERNAL_API_TIMEOUT_MS,15000);let deadline=0,res:Response;
 try{res=await retryIdempotentRead(async()=>{if(authorizeRead&&!await authorizeRead())throw Error('SHEETS_READ_AUTHORITY_EXPIRED');
  tabs.assertStable();oauthLease?.tokenFor(env);budget?.consumeRead();deadline=Date.now()+timeout;return fetchWithTimeout(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(env.GOOGLE_SPREADSHEET_ID)}${path}`,{headers:{authorization:`Bearer ${token}`},...(budget?{redirect:'manual' as RequestRedirect}:{})},timeout,'Stable notice read');},env.STABLE_SHEETS_PACING_ENABLED!=='true',true);}
 catch(error){if(error instanceof TypeError)throw new SheetsReadNetworkError();throw error;}
 // Keep the HTTP status for diagnostics; the message stays a stable code.
 if(!res.ok){try{await Promise.race([res.body?.cancel().catch(()=>{}),new Promise<void>(resolve=>setTimeout(resolve,0))]);}catch{}throw new SheetsHttpError(res.status,'STABLE_NOTICE_READ',parseRetryAfterSeconds(res.headers.get('Retry-After')));}
 try{return tabs.metadata(JSON.parse(new TextDecoder().decode(await readSheetsBody(res,deadline-Date.now(),'Stable notice read'))) as unknown,!path.includes('ranges='));}catch(error){if(error instanceof TypeError)throw new SheetsReadNetworkError();throw error;}
}
type Structure={spreadsheetId?:unknown;namedRanges?:Array<{namedRangeId?:unknown;name?:unknown;range?:Record<string,unknown>}>;sheets?:Array<{properties?:{sheetId?:unknown;title?:unknown;gridProperties?:{rowCount?:unknown;columnCount?:unknown;frozenRowCount?:unknown}};merges?:Array<Record<string,unknown>>;protectedRanges?:Array<{range?:Record<string,unknown>;unprotectedRanges?:unknown}>;data?:Array<{startRow?:unknown;startColumn?:unknown;rowData?:Array<{values?:Array<Record<string,unknown>>}>}>}>};
type NoticeSheetTarget={sheetId:number;title:string;ledger?:boolean;rows?:number;columns?:number};
const structureFields='spreadsheetId,namedRanges(namedRangeId,name,range),sheets(properties(sheetId,title,gridProperties(rowCount,columnCount,frozenRowCount)),merges,protectedRanges)';
function parseStructure(env:Env,x:Structure):[Range,Range]{
 if(x.spreadsheetId!==env.GOOGLE_SPREADSHEET_ID||!Array.isArray(x.sheets)||!Array.isArray(x.namedRanges))throw Error('STABLE_NOTICE_STRUCTURE');
 const sheets=x.sheets.filter(s=>s.properties?.title===env.SHEET_EXPENSE_DAILY);if(sheets.length!==1||x.sheets.some(s=>names.includes(s.properties?.title as typeof names[number])))throw Error('STABLE_NOTICE_STRUCTURE');
 const sheet=sheets[0]!,p=sheet.properties!,g=p.gridProperties;if(!integer(p.sheetId)||!g||!integer(g.rowCount)||!integer(g.columnCount)||!integer(g.frozenRowCount))throw Error('STABLE_NOTICE_STRUCTURE');
 const ranges=names.map(name=>{const matches=x.namedRanges!.filter(n=>n.name===name);if(matches.length!==1)throw Error('STABLE_NOTICE_STRUCTURE');const n=matches[0]!,r=n.range,row=r?.startRowIndex??0,column=r?.startColumnIndex??0;if(typeof n.namedRangeId!=='string'||!r||r.sheetId!==p.sheetId||!integer(row)||!integer(column)||r.endRowIndex!==row+1||r.endColumnIndex!==column+1||row>=Number(g.frozenRowCount)||row>=Number(g.rowCount)||column>=Number(g.columnCount))throw Error('STABLE_NOTICE_STRUCTURE');return{namedRangeId:n.namedRangeId,sheetId:p.sheetId as number,row,column};}) as [Range,Range];
 if(ranges[0].namedRangeId===ranges[1].namedRangeId||ranges.some((r,i)=>x.namedRanges!.filter(n=>n.namedRangeId===r.namedRangeId||typeof n.name==='string'&&n.name.toLowerCase()===names[i]!.toLowerCase()).length!==1)||ranges[0].row!==ranges[1].row||ranges[0].column+1!==ranges[1].column)throw Error('STABLE_NOTICE_STRUCTURE');
 for(const a of ranges){for(const r of sheet.merges||[])if(r.sheetId!==undefined&&r.sheetId!==p.sheetId||overlaps(a,r))throw Error('STABLE_NOTICE_STRUCTURE');for(const pRange of sheet.protectedRanges||[])if(!pRange.range||pRange.unprotectedRanges!==undefined||pRange.range.sheetId!==undefined&&pRange.range.sheetId!==p.sheetId||overlaps(a,pRange.range))throw Error('STABLE_NOTICE_STRUCTURE');}
 return ranges;
}
async function structure(env:Env,budget?:ReviewRequestBudget,oauthLease?:GoogleOAuthLease,authorizeRead?:()=>Promise<boolean>,
 targets?:readonly NoticeSheetTarget[]):Promise<[Range,Range]>{
 const query=new URLSearchParams({fields:structureFields});
 const snapshot=await get(env,`?${query}`,budget,oauthLease,authorizeRead) as Structure;
 const ranges=parseStructure(env,snapshot);
 for(const target of targets??[]){
  const matching=snapshot.sheets!.filter(({properties})=>properties?.sheetId===target.sheetId||properties?.title===target.title);
  const properties=matching[0]?.properties,grid=properties?.gridProperties;
  if(matching.length!==1||properties?.sheetId!==target.sheetId||properties.title!==target.title||
    (target.rows!==undefined&&grid?.rowCount!==target.rows)||(target.columns!==undefined&&grid?.columnCount!==target.columns)||
    target.ledger&&(!integer(grid?.rowCount)||grid.rowCount<2||grid.rowCount>5000||grid.columnCount!==26))
   throw Error('STABLE_NOTICE_TARGET_CHANGED');
 }
 return ranges;
}
async function snapshot(env:Env,budget?:ReviewRequestBudget,oauthLease?:GoogleOAuthLease,authorizeRead?:()=>Promise<boolean>,
 targets?:readonly NoticeSheetTarget[]):Promise<Snapshot>{
 const ranges=await structure(env,budget,oauthLease,authorizeRead,targets),query=new URLSearchParams({fields:'spreadsheetId,namedRanges(namedRangeId,name,range),sheets(properties(sheetId,title,gridProperties(rowCount,columnCount,frozenRowCount)),merges,protectedRanges,data(startRow,startColumn,rowData(values(userEnteredValue,userEnteredFormat,note,dataValidation,textFormatRuns,chipRuns))))'});for(const name of names)query.append('ranges',name);
 const x=await get(env,`?${query}`,budget,oauthLease,authorizeRead) as Structure;
 const sheets=(x.sheets||[]).filter(s=>s.properties?.sheetId===ranges[0].sheetId&&s.properties.title===env.SHEET_EXPENSE_DAILY);if(x.spreadsheetId!==env.GOOGLE_SPREADSHEET_ID||sheets.length!==1||!Array.isArray(sheets[0]!.data))throw Error('STABLE_NOTICE_READ');
 const cells=ranges.map(range=>{const found=sheets[0]!.data!.filter(d=>(d.startRow??0)===range.row&&(d.startColumn??0)===range.column);if(found.length!==1||found[0]!.rowData&&found[0]!.rowData!.length>1||found[0]!.rowData?.[0]?.values&&found[0]!.rowData![0]!.values!.length>1)throw Error('STABLE_NOTICE_READ');const c=found[0]!.rowData?.[0]?.values?.[0]??{};return{value:c.userEnteredValue??null,note:c.note??null,validation:c.dataValidation??null,format:c.userEnteredFormat??null,textRuns:c.textFormatRuns??null,chips:c.chipRuns??null};}) as [Cell,Cell];
 if(encode(ranges)!==encode(parseStructure(env,x))||cells.some(c=>c.note!==null||c.validation!==null||c.textRuns!==null&&encode(c.textRuns)!=='[]'||c.chips!==null&&encode(c.chips)!=='[]'))throw Error('STABLE_NOTICE_CHANGED');return{ranges,cells};
}
const syncingReady=(value:string|null):boolean=>typeof value==='string'&&/^พร้อมแก้ไข • กำลังซิงก์(?: • มีรายการรอตรวจ)? • รหัส [a-f0-9]{32}$/u.test(value);
function text(cell:Cell):string|null{if(cell.value===null)return null;const value=cell.value as {stringValue?:unknown};if(typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==1||typeof value.stringValue!=='string')throw Error('STABLE_NOTICE_CELL');return value.stringValue;}
function stamp():string{const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date()),value=(type:string)=>parts.find(p=>p.type===type)?.value;return `${value('year')}-${value('month')}-${value('day')} ${value('hour')}:${value('minute')}:${value('second')}`;}
export {stamp as stableNoticeTimestamp};

export function stableNoticeCompareAndSwapRequests(sheetId:number,previous:readonly [string,string],next:readonly [string,string]){
 return [1,2].map((column,index)=>({findReplace:{range:{sheetId,startRowIndex:0,endRowIndex:1,startColumnIndex:column,endColumnIndex:column+1},
  find:previous[index]!,replacement:next[index]!,matchCase:true,matchEntireCell:true,searchByRegex:false,includeFormulas:false}}));
}

export function stableNoticeCompareAndSwapAcknowledged(reply:unknown):boolean{
 const replies=reply&&typeof reply==='object'?(reply as {replies?:Array<{findReplace?:{valuesChanged?:unknown;occurrencesChanged?:unknown}}>}).replies:undefined;
 return Array.isArray(replies)&&replies.length===2&&replies.every(row=>row?.findReplace?.valuesChanged===1&&row.findReplace.occurrencesChanged===1);
}
const unchanged=(a:Snapshot,b:Snapshot)=>encode(a.ranges)===encode(b.ranges)&&a.cells.every((c,i)=>encode(c.format)===encode(b.cells[i]!.format)&&c.note===b.cells[i]!.note&&c.validation===b.cells[i]!.validation&&encode(c.textRuns)===encode(b.cells[i]!.textRuns)&&encode(c.chips)===encode(b.cells[i]!.chips));
const identity=(x:Snapshot)=>encode([x.ranges[0].sheetId,x.ranges[0].namedRangeId,x.ranges[1].namedRangeId]);
async function claim(env:Env,token:string):Promise<{notice_stamp:string|null;notice_identity:string|null}|null>{return env.DB.prepare("SELECT notice_stamp,notice_identity FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND state='HELD'").bind(env.GOOGLE_SPREADSHEET_ID,token).first<{notice_stamp:string|null;notice_identity:string|null}>();}

/** Read-only provider readiness; never grants permission to write. */
export async function stableNoticeReady(env:Env,budget?:ReviewRequestBudget):Promise<boolean>{try{const db=env.DB,initial=scope(env),x=await snapshot(env,budget),status=text(x.cells[0]),time=text(x.cells[1]);return env.DB===db&&scope(env)===initial&&(status===null&&time===null||status==='พร้อมแก้ไข'||status==='พร้อมแก้ไข • มีรายการรอตรวจ'||status==='พร้อมแก้ไข • กำลังซิงก์'||status==='พร้อมแก้ไข • กำลังซิงก์ • มีรายการรอตรวจ'||syncingReady(status));}catch{return false;}}
/** Read the paused notice without relying on a prior D1 snapshot. The caller
 * must bind these values to its current claim after this provider read. */
export async function readStablePausedNotice(env:Env,budget?:ReviewRequestBudget,oauthLease?:GoogleOAuthLease):Promise<{stamp:string;identity:string}|null>{
 try{const db=env.DB,initial=scope(env),x=await snapshot(env,budget,oauthLease),time=text(x.cells[1]);
  return env.DB===db&&scope(env)===initial&&text(x.cells[0])==='พักแก้ไฟล์'&&typeof time==='string'&&time.length>0?{stamp:time,identity:identity(x)}:null;
 }catch{return null;}
}
export async function stableNoticePaused(env:Env,stampValue:string,identityValue:string,budget?:ReviewRequestBudget,oauthLease?:GoogleOAuthLease,strict=false):Promise<boolean>{try{const db=env.DB,initial=scope(env),x=await snapshot(env,budget,oauthLease);return env.DB===db&&scope(env)===initial&&identity(x)===identityValue&&text(x.cells[0])==='พักแก้ไฟล์'&&text(x.cells[1])===stampValue;}catch(error){if(strict)throw error;return false;}}
async function noticeStyleDigest(x:Snapshot):Promise<string>{
 const styles=x.cells.map(c=>[c.format,c.note,c.validation,c.textRuns,c.chips]);
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(styles)));
 return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
const originalNoticeCells=(x:Snapshot,sheetId=1815870717)=>x.ranges[0].sheetId===sheetId&&x.ranges[0].row===0&&x.ranges[0].column===1&&
 x.ranges[1].sheetId===sheetId&&x.ranges[1].row===0&&x.ranges[1].column===2;

/** #437: observe only the original named cells. A visible READY alone proves nothing. */
export async function readEndNoticeReady(env:Env,expectedIdentity:string,budget:ReviewRequestBudget){
 const x=await snapshot(env,budget);
 const stamp=text(x.cells[1]);
 if(!originalNoticeCells(x)||identity(x)!==expectedIdentity||text(x.cells[0])!=='พร้อมแก้ไข • มีรายการรอตรวจ'||
    !stamp||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(stamp))return null;
 return {stamp,digest:await stableNoticePostimageDigest(x)};
}

/** Read an unrecorded pause only at the original cells and within the exact
 * claim/acquisition window. The caller still owns the D1 admission guard. */
export async function readOriginalPauseInWindow(env:Env,earliest:string,latest:string,budget?:ReviewRequestBudget):Promise<{stamp:string;identity:string;style:string}|null>{
 const db=env.DB,initial=scope(env),x=await snapshot(env,budget),time=text(x.cells[1]);
 const stable=()=>env.DB===db&&scope(env)===initial;
 if(!stable()||!originalNoticeCells(x)||text(x.cells[0])!=='พักแก้ไฟล์'||time===null||
   !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time)||time<earliest||time>latest)return null;
 const calendarText=time.replace(' ','T')+'.000Z',calendarTime=new Date(calendarText);
 if(!Number.isFinite(calendarTime.getTime())||calendarTime.toISOString()!==calendarText)return null;
 const style=await noticeStyleDigest(x);
 return stable()?{stamp:time,identity:identity(x),style}:null;
}

/** Sanitized read-only G6b evidence. Never returns sheet values or identifiers. */
export async function stableNoticeStyleFingerprint(env:Env,identityValue:string,expectedStatus:string,expectedTime:string,budget?:ReviewRequestBudget,strict=false,noticeSheetId?:number,authorizeRead?:()=>Promise<boolean>,oauthLease?:GoogleOAuthLease,
 targets?:readonly NoticeSheetTarget[]):Promise<string|null>{
 try{
  const db=env.DB,initial=scope(env),x=await snapshot(env,budget,oauthLease,authorizeRead,targets);
  // The G6b operator writes the existing รายวัน B1:C1 explicitly.  A named
  // range may move while retaining its ID; do not attest a different location.
  if(env.DB!==db||scope(env)!==initial||identity(x)!==identityValue||!originalNoticeCells(x,noticeSheetId)||text(x.cells[0])!==expectedStatus||text(x.cells[1])!==expectedTime)return null;
  const digest=await noticeStyleDigest(x);
  return env.DB===db&&scope(env)===initial?digest:null;
 }catch(error){if(strict)throw error;return null;}
}
export type StablePauseDispatch = {beforeDigest:string;postimageDigest:string;stamp:string;identity:string};
export type ScopedNoticeAuthority={sheetId:number;authorize:()=>Promise<boolean>;authorizeMutation?:()=>Promise<boolean>;
 expectedReady?:{stamp:string;identity:string;style:string}};
export type VerifiedPause={stamp:string;identity:string};
export async function beginStableNotice(env:Env,token:string,wait:(ms:number)=>Promise<void>=ms=>new Promise(resolve=>setTimeout(resolve,ms)),onMutationAuthorized:()=>void|Promise<void>=()=>{},boundedMutation=false,budget?:ReviewRequestBudget,authorityOrRetry?:ScopedNoticeAuthority|boolean,
 onPauseMutationAuthorized?:(observation:StablePauseDispatch)=>Promise<void>):Promise<VerifiedPause|void>{
 const authority=typeof authorityOrRetry==='object'?authorityOrRetry:undefined;
 const allowPacedReadbackRetry=authorityOrRetry===true;
 // The pre-image is read inside the dispatch fence, after authentication, so
 // a single read both proves the ready state and guards the write.
 const db=env.DB,initial=scope(env),stable=()=>env.DB===db&&scope(env)===initial,seen:{before?:Snapshot}={},time=stamp();
 const scoped=()=>stable()&&env.STABLE_SHEETS_PACING_ENABLED==='true';
 const allowed=async()=>scoped()&&await (authority?.authorize()??false)&&scoped();
 const verifyAuthority=async(mutation=false)=>{
  const permit=mutation?authority?.authorizeMutation:undefined;
  if(authority&&(!boundedMutation||env.STABLE_SHEETS_PACING_ENABLED!=='true'||!integer(authority.sheetId)||
    !(permit?scoped()&&await permit()&&scoped():await allowed())))throw Error('STABLE_NOTICE_AUTHORITY_EXPIRED');
 };
 const read=async()=>{
  if(authority)await verifyAuthority();
  return snapshot(env,budget,undefined,authority?allowed:undefined);
 };
 if(authority)await verifyAuthority();
 if(budget&&(!boundedMutation||budget.remaining<9||!budget.reservePost(5)))throw Error('STABLE_NOTICE_BUDGET');
 if(budget&&!budget.reserveMutation()){budget.releasePost();throw Error('STABLE_NOTICE_BUDGET');}
 const beforeDispatch=async()=>{const latest=await read(),prior=text(latest.cells[0]),priorTime=text(latest.cells[1]);if(!stable()||!await claim(env,token)||!stable()||authority&&!originalNoticeCells(latest,authority.sheetId)||!(prior===null||prior==='พร้อมแก้ไข'||prior==='พร้อมแก้ไข • มีรายการรอตรวจ'||prior==='พร้อมแก้ไข • กำลังซิงก์'||prior==='พร้อมแก้ไข • กำลังซิงก์ • มีรายการรอตรวจ'||syncingReady(prior))||prior===null&&priorTime!==null)throw Error('STABLE_NOTICE_PREIMAGE');const expected=authority?.expectedReady;
  if(expected&&(prior!=='พร้อมแก้ไข'||priorTime!==expected.stamp||identity(latest)!==expected.identity||
   await noticeStyleDigest(latest)!==expected.style))throw Error('STABLE_NOTICE_PREIMAGE');
  seen.before=latest;await onMutationAuthorized(); if(onPauseMutationAuthorized){
  await onPauseMutationAuthorized({
   beforeDigest:await stableNoticePostimageDigest(latest),postimageDigest:await plannedStableNoticeDigest(latest,'พักแก้ไฟล์',time),
   stamp:time,identity:identity(latest)
  });
  if(!stable())throw Error('STABLE_NOTICE_CHANGED');
 }
  if(authority)await verifyAuthority(true);};
 try{
  if(authority){
   // The provider resolves named ranges when executing a request. Give this
   // scoped mutation its original tab and cells even if an alias moves.
   const range={sheetId:authority.sheetId,startRowIndex:0,endRowIndex:1,startColumnIndex:1,endColumnIndex:3};
   const values=['พักแก้ไฟล์',time].map(stringValue=>({userEnteredValue:{stringValue}}));
   const result=await batchUpdateSpreadsheetWithReply(env,[{updateCells:{range,rows:[{values}],fields:'userEnteredValue'}}],beforeDispatch,budget);
   const replies=(result as {replies?:unknown[]}|null)?.replies;
   if(!Array.isArray(replies)||replies.length!==1)throw Error('STABLE_NOTICE_UNVERIFIED');
  }else if(boundedMutation)await batchWriteContinuousNoticeValues(env,[{range:names[0],values:[['พักแก้ไฟล์']]},{range:names[1],values:[[time]]}],beforeDispatch,budget);
  else await batchWriteValues(env,[{range:names[0],values:[['พักแก้ไฟล์']]},{range:names[1],values:[[time]]}],beforeDispatch);
 }finally{budget?.releaseMutation();budget?.releasePost();}
 // A successful pause POST may exhaust Google's read quota for this window.
 // Keep the same claim and retry only the post-write GET after one cooldown.
 const pacedReadback=()=>stable()&&env.STABLE_SHEETS_PACING_ENABLED==='true'&&env.STABLE_RECOVERY_GATE_ENABLED==='false';
 let after:Snapshot;
 try{after=await read();}
 catch(error){
  if(!allowPacedReadbackRetry||!boundedMutation||!pacedReadback()||
     !(error instanceof SheetsHttpError)||error.status!==429||(error.retryAfterSeconds??0)>65||
     (budget&&budget.remaining<5)||!await claim(env,token))throw error;
  await wait(65_000);
  if(!pacedReadback()||!await claim(env,token)||!pacedReadback())throw Error('STABLE_NOTICE_UNVERIFIED');
  after=await read();
 }
 const before=seen.before;if(!before||!stable()||!unchanged(before,after)||text(after.cells[0])!=='พักแก้ไฟล์'||text(after.cells[1])!==time)throw Error('STABLE_NOTICE_UNVERIFIED');
 if(authority)await verifyAuthority();
 const saved=await env.DB.prepare("UPDATE stable_workbook_claims SET notice_stamp=?,notice_identity=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE spreadsheet_id=? AND operation_token=? AND state='HELD' AND notice_stamp IS NULL AND notice_identity IS NULL").bind(time,identity(after),env.GOOGLE_SPREADSHEET_ID,token).run();if(saved.success!==true||Number(saved.meta?.changes)!==1)throw Error('STABLE_NOTICE_UNCERTAIN');
 await wait(15000);
 if(!stable()||!(await claim(env,token))||!stable())throw Error('STABLE_NOTICE_UNVERIFIED');
 let paused=false;
 try{
  if(authority){
   const quiet=await read();
   await verifyAuthority();
   paused=unchanged(after,quiet)&&text(quiet.cells[0])==='พักแก้ไฟล์'&&text(quiet.cells[1])===time;
  }else paused=await stableNoticePaused(env,time,identity(after),budget,undefined,true);
 }
 catch(error){
  console.error('stable-notice-quiet-check',{result:stableFaultReason(error)});
  throw Error('STABLE_NOTICE_UNVERIFIED');
 }
 if(!paused||!stable()){
  console.error('stable-notice-quiet-check',{result:paused?'SCOPE_CHANGED':'PAUSE_MISMATCH'});
  throw Error('STABLE_NOTICE_UNVERIFIED');
 }
 if(authority)return {stamp:time,identity:identity(after)};
}
async function stableNoticePostimageDigest(x:Snapshot):Promise<string>{
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['MALIPANG_NOTICE_POSTIMAGE_V1',x])));
 return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
}

function plannedStableNoticeDigest(before:Snapshot,status:string,time:string):Promise<string>{
 const cells:[Cell,Cell]=[{...before.cells[0],value:{stringValue:status}},{...before.cells[1],value:{stringValue:time}}];
 return stableNoticePostimageDigest({...before,cells});
}

/** Read only. A dispatch receipt pins both notice cells and their style. */
export async function readStableNoticePostimage(env:Env,budget?:ReviewRequestBudget):Promise<string|null>{
 const db=env.DB,initial=scope(env),current=await snapshot(env,budget),digest=await stableNoticePostimageDigest(current);
 return env.DB===db&&scope(env)===initial?digest:null;
}

export async function endStableNotice(env:Env,token:string,boundedMutation=false,beforeReady?:()=>Promise<void>,expectedStyle?:string,capturePostimage=false,
 onReadyMutationAuthorized?:(postimageDigest:string)=>Promise<void>,budget?:ReviewRequestBudget):Promise<{postimageDigest:string;observedAt:string}|void>{
 const db=env.DB,initial=scope(env),stable=()=>env.DB===db&&scope(env)===initial,current=await claim(env,token);if(!current?.notice_stamp||!current.notice_identity||!stable())throw Error('STABLE_NOTICE_UNVERIFIED');
 const reviews=await db.prepare("SELECT count(*) AS n FROM sync_jobs WHERE status='REVIEW'").first<{n:number}>();if(!reviews||!Number.isSafeInteger(reviews.n)||reviews.n<0||!stable())throw Error('STABLE_NOTICE_UNVERIFIED');
 // As in beginStableNotice, the paused pre-image is read inside the fence.
 const ready=reviews.n?'พร้อมแก้ไข • มีรายการรอตรวจ':'พร้อมแก้ไข',time=stamp(),seen:{before?:Snapshot}={};
 if(budget&&(!boundedMutation||!budget.reserveMutation()))throw Error('STABLE_NOTICE_BUDGET');
 try{await (boundedMutation?batchWriteContinuousNoticeValues:batchWriteValues)(env,[{range:names[0],values:[[ready]]},{range:names[1],values:[[time]]}],async()=>{const latest=await snapshot(env,budget),again=await claim(env,token);if(!stable()||!again||again.notice_stamp!==current.notice_stamp||again.notice_identity!==current.notice_identity||identity(latest)!==current.notice_identity||text(latest.cells[0])!=='พักแก้ไฟล์'||text(latest.cells[1])!==current.notice_stamp)throw Error('STABLE_NOTICE_CHANGED');if(expectedStyle&&(latest.ranges[0].sheetId!==1815870717||latest.ranges[0].row!==0||latest.ranges[0].column!==1||latest.ranges[1].row!==0||latest.ranges[1].column!==2||await noticeStyleDigest(latest)!==expectedStyle))throw Error('PILOT_NOTICE_STYLE_CHANGED');if(beforeReady)await beforeReady();seen.before=latest;
 if(onReadyMutationAuthorized){
  await onReadyMutationAuthorized(await plannedStableNoticeDigest(latest,ready,time));
  if(!stable())throw Error('STABLE_NOTICE_CHANGED');
 }},budget);}finally{budget?.releaseMutation();}
 const before=seen.before,after=await snapshot(env,budget);if(!before||!stable()||!unchanged(before,after)||text(after.cells[0])!==ready||text(after.cells[1])!==time)throw Error('STABLE_NOTICE_UNVERIFIED');
 if(!capturePostimage)return;
 const observedAt=new Date().toISOString();
 // Digest the complete validated readback without exposing its content. It is
 // an observation, not proof of a continuing external writer fence.
 const postimageDigest=await stableNoticePostimageDigest(after);
 if(!stable())throw Error('STABLE_NOTICE_UNVERIFIED');
 return {postimageDigest,observedAt};
}
