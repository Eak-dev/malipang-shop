import type {Env} from '../types';
import {getSpreadsheetSheetProperties} from '../sheets/client';
import {batchGetExactSheetValues} from '../sheets/exact-range-read';
import {dailyCancelTombstone} from '../sheets/continuous-daily-cancel-evidence';
import {assertContinuousDailyActivated} from '../sheets/continuous-daily-route';
import {readContinuousReportHealth,type ContinuousReportReadPolicy} from '../sheets/continuous-report-health';
import type {ReviewRequestBudget} from '../sheets/review-request-budget';
import type {ExactUndoPreimage} from './exact-pre-cutover-undo-claim';

const id=/^[A-Za-z0-9_-]{1,128}$/;
const providerError=/^#(?:REF!|N\/A|ERROR!|DIV\/0!|VALUE!|NUM!|NAME\?|NULL!)/i;
type SheetGrid={sheetId:number;title:string;rowCount:number;columnCount:number};
type LegacyProjection='DAILY'|'RAW'|'DETAIL';
type RangeSpec={from:string;to:string;first:number;width:number;lastColumn:number;legacy?:LegacyProjection};

const legacyDaily:RangeSpec={from:'A',to:'X',first:4,width:24,lastColumn:24,legacy:'DAILY'};
const dailyCarrier:RangeSpec={from:'X',to:'Y',first:4,width:2,lastColumn:25};
const rawId:RangeSpec={from:'A',to:'A',first:2,width:1,lastColumn:1};
const detailIds:RangeSpec={from:'B',to:'C',first:2,width:2,lastColumn:3};
const ledgerCarrier:RangeSpec={from:'Z',to:'Z',first:2,width:1,lastColumn:26};
const legacyRaw:RangeSpec={from:'A',to:'Q',first:2,width:17,lastColumn:17,legacy:'RAW'};
const legacyDetail:RangeSpec={from:'A',to:'T',first:2,width:20,lastColumn:20,legacy:'DETAIL'};
const wanted=[[legacyDaily],[dailyCarrier],[legacyRaw],[rawId,ledgerCarrier],[legacyDetail],[detailIds,ledgerCarrier]];

function providerDay(value:unknown):string|null{
 if(typeof value==='number'&&Number.isInteger(value)&&value>0&&value<=2_958_465){
  return new Date(Date.UTC(1899,11,30)+value*86_400_000).toISOString().slice(0,10);
 }
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const date=new Date(`${value}T00:00:00.000Z`);
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value?value:null;
}

const creditPayments=new Set(['kbank','firstchoice','aeon','citibank','ttb','homepro','t1']);
function plausibleDailyDates(sourceDate:string,payment:string):Set<string>|null{
 if(!providerDay(sourceDate))return null;
 if(payment==='cash'||payment==='transfer')return new Set([sourceDate]);
 if(!creditPayments.has(payment))return null;
 // The older copy need not retain its original credit cutoff. Both the
 // transaction day and the next-month posting day are possible.
 const [year,month,day]=sourceDate.split('-').map(Number);
 const lastNextMonthDay=new Date(Date.UTC(year!,month!+1,0)).getUTCDate();
 const possible=new Date(Date.UTC(year!,month!,Math.min(day!,lastNextMonthDay))).toISOString().slice(0,10);
 return new Set([sourceDate,possible]);
}

function ambiguousLegacyRow(projection:LegacyProjection,row:unknown[],sourceDate:string,dailyDates:Set<string>):boolean{
 const blank=(value:unknown)=>value===undefined||value===null||value==='';
 if(projection==='DAILY'){
  if(row[0]==='รวม'||row[3]==='รายรับทั้งหมดในบัญชี')return false;
  const money=[5,6,7,8,10,11,12,13,14,15,16].map(index=>row[index]);
  if(money.every(value=>blank(value)||value===0))return false;
  const date=providerDay(row[20]);
  if(date)return dailyDates.has(date);
  const month=Number(row[1]);
  return !Number.isInteger(month)||month<1||month>12||[...dailyDates].some(day=>month===Number(day.slice(5,7)));
 }
 if(row.every(blank))return false;
 // A distinct stable identifier excludes the exact target. Anonymous rows
 // need a dated basis for exclusion, even when the marker scan is clean.
 const identity=row[projection==='RAW'?0:1];
 if(typeof identity==='string'&&/^exp_[A-Za-z0-9_-]{1,128}$/.test(identity))return false;
 const date=providerDay(row[projection==='RAW'?1:3]);
 return !date||sourceDate===date;
}

/** A matching marker or an anonymous legacy row with conflicting dates is
 * enough to withhold release. The cancelled source and both jobs stay in D1. */
export async function verifyExactUndoProviderBoundary(env:Env,evidence:ExactUndoPreimage,budget:ReviewRequestBudget):Promise<boolean>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const scope=()=>JSON.stringify([env.GOOGLE_SPREADSHEET_ID,env.SHEET_EXPENSE_DAILY,env.CONTINUOUS_DAILY_SHEET,env.CONTINUOUS_DAILY_SHEET_ID,
  env.SHEET_EXPENSE_RAW,env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_RAW_SHEET_ID,env.SHEET_PURCHASE_DETAILS,env.CONTINUOUS_DETAIL_SHEET,env.CONTINUOUS_DETAIL_SHEET_ID]);
 const config=scope(),stable=()=>db===env.DB&&config===scope();
 if(!book||book!==evidence.spreadsheet_id||!id.test(evidence.expense_id))return false;
 const dailyDates=plausibleDailyDates(evidence.source_date,evidence.source_payment);
 if(!dailyDates)return false;
 const daily=await assertContinuousDailyActivated(env);
 if(!daily||!stable())return false;
 const names=[env.SHEET_EXPENSE_DAILY,daily.sheet,env.SHEET_EXPENSE_RAW,env.CONTINUOUS_RAW_SHEET,
  env.SHEET_PURCHASE_DETAILS||'รายละเอียดการซื้อ',env.CONTINUOUS_DETAIL_SHEET];
 if(names.some(name=>!name)||new Set(names).size!==wanted.length)return false;
 const policy:ContinuousReportReadPolicy={kind:'continuous-expense',budget,exactRanges:true};
 const legacy=await db.prepare("SELECT legacy_sheet_id FROM continuous_daily_cutovers WHERE spreadsheet_id=? AND state='ACTIVE'")
  .bind(book).first<{legacy_sheet_id:number}>();
 const select=(all:SheetGrid[])=>names.map(name=>{
  const matches=all.filter(grid=>grid.title===name);
  return matches.length===1?matches[0]:undefined;
 });
 const grids=select(await getSpreadsheetSheetProperties(env,policy));
 if(grids.some(grid=>!grid||!Number.isSafeInteger(grid.sheetId)||grid.sheetId<0||!Number.isSafeInteger(grid.rowCount)||grid.rowCount<4||grid.rowCount>5000||
   !Number.isSafeInteger(grid.columnCount)||grid.columnCount<1||grid.columnCount>100)||
   new Set(grids.map(grid=>grid?.sheetId)).size!==wanted.length||
   !legacy||grids[0]?.sheetId!==legacy.legacy_sheet_id||grids[1]?.sheetId!==daily.sheetId||
   grids[3]?.sheetId!==Number(env.CONTINUOUS_RAW_SHEET_ID)||grids[5]?.sheetId!==Number(env.CONTINUOUS_DETAIL_SHEET_ID))return false;
 const ranges=wanted.flatMap((items,index)=>{
  const grid=grids[index]!;
  return items.map(spec=>({spec,grid,range:`'${grid.title.replace(/'/g,"''")}'!${spec.from}${spec.first}:${spec.to}${grid.rowCount}`}));
 });
 if(ranges.some(({spec,grid})=>spec.lastColumn>grid.columnCount)||!stable())return false;

 const docs=await db.prepare(`SELECT document_id FROM expense_documents WHERE expense_id=?
  UNION SELECT document_id FROM expense_document_links WHERE expense_id=? LIMIT 51`).bind(evidence.expense_id,evidence.expense_id).all<{document_id:string}>();
 if(!stable()||docs.success!==true||!Array.isArray(docs.results)||docs.results.length>50||
    docs.results.some(row=>typeof row.document_id!=='string'||!id.test(row.document_id)))return false;
 const ids=[evidence.expense_id,...docs.results.map(row=>row.document_id)];
 const target=new RegExp(`(?:^|[^A-Za-z0-9_-])(?:${ids.join('|')})(?=$|[^A-Za-z0-9_-])`);
 const tombstone=await dailyCancelTombstone(evidence.claim_token);
 const a1=ranges.map(value=>value.range);
 const formula=await batchGetExactSheetValues(env,a1,'FORMULA',policy);
 const effective=await batchGetExactSheetValues(env,a1,'EFFECTIVE',policy);
 if(!stable()||formula.length!==ranges.length||effective.length!==ranges.length)return false;
 for(const [index,{spec,grid}] of ranges.entries()){
  for(const values of [formula[index],effective[index]]){
   if(!Array.isArray(values)||values.length>grid.rowCount-spec.first+1)return false;
   for(const row of values){
    if(!Array.isArray(row)||row.length>spec.width)return false;
    if(row.some(cell=>typeof cell==='string'?(providerError.test(cell)||cell===tombstone||target.test(cell)):
      cell!==null&&cell!==undefined&&typeof cell!=='boolean'&&(typeof cell!=='number'||!Number.isFinite(cell))))return false;
   }
  }
  if(spec.legacy&&effective[index]!.some(row=>ambiguousLegacyRow(spec.legacy!,row,evidence.source_date,dailyDates)))return false;
 }
 if(await readContinuousReportHealth(env,{expenseId:evidence.expense_id,absent:true,absentFromViews:true},undefined,policy)!=='OK'||!stable())return false;
 const after=select(await getSpreadsheetSheetProperties(env,policy));
 return stable()&&JSON.stringify(after)===JSON.stringify(grids);
}
