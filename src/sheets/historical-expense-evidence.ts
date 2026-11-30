import type {Env,SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {paymentOptionForPair} from '../expense/document';
import {admissionDate,admissionProjectionKey,inspectUnwrittenPreCutover,type AdmissionSnapshot} from './continuous-daily-admission';
import {continuousSheetsReadPolicy,getSpreadsheetSheetProperties} from './client';
import {batchGetExactSheetValues} from './exact-range-read';
import {columnName,legacySourceWallet,resolvePayment} from './daily-expense';
import {assertContinuousDailyActivated} from './continuous-daily-route';
import {readContinuousReportHealth,type ContinuousReportReadPolicy} from './continuous-report-health';
import {assertDailyInsertOpening,inspectLegacyDailyIds,planDailyInsertPlacement,verifiedInsertDailyPayment} from './insert-daily-writer';
import {ReviewRequestBudget} from './review-request-budget';
import {planStableExpenseProjections} from './stable-expense-projection-plan';
import {readHistoricalExpenseItemIds,readVerifiedExpenseNeighbor,type StableExpenseSource} from './stable-expense-source';
import {decodeAtomicDailyPayload} from './atomic-daily-template';
import {decodeLedgerCarrier} from './atomic-expense-ledger-template';
import {stableExpensePreimageDigest} from './stable-expense-preimage';
import {verifyDailyCarrierEvidence} from './daily-carrier-auth';
import {verifyDailyRecoveryAccounting} from './daily-recovery-accounting';
import {planStableDailyExpenseRow,stableDailyExpenseKey} from './daily-stable-row-plan';
import {planStableLedgerRow} from './stable-ledger-row-plan';
import {verifyLegacyMonthCoverage} from './legacy-month-coverage';
import {verifyMixedDailyAccounting} from './mixed-daily-accounting';

type Snapshot=AdmissionSnapshot&{sheetId:number;title:string};
type Neighbor={slot:number;id:string;source_version:number;source_digest:string;preimage_width:number|null;preimage_digest:string|null;marker:string|null};
const projections=['DAILY','DAILY','EXPENSE_RAW','EXPENSE_RAW','DETAIL','DETAIL'] as const;
const blank=(v:unknown)=>v===undefined||v===null||v==='';
const postingDate=(p:ReturnType<typeof resolvePayment>)=>[p.postingYear,String(p.postingMonth).padStart(2,'0'),String(p.postingDay).padStart(2,'0')].join('-');

function matchesLegacyDaily(sheet:Snapshot,row:number,plan:ReturnType<typeof planStableExpenseProjections>):boolean{
 const {expenseId,transactionDate,paymentKey,sourceWallet,description,category,amountBaht}=plan.record;
 if(!admissionDate(transactionDate)||!paymentOptionForPair(paymentKey,sourceWallet))return false;
 const [year,month,day]=transactionDate.split('-').map(Number);
 const p=resolvePayment(sheet.formula,paymentKey,year!,month!,day!),column=p.amountColumn.charCodeAt(0)-65;
 if(![5,6,7,10,11,12,13,14,15,16].includes(column))return false;
 const expected=Array<unknown>(25).fill(null);
 expected[1]=p.postingMonth;
 expected[2]=p.postingDay;
 expected[3]=description.trim();
 expected[column]=amountBaht;
 expected[21]=category;
 expected[22]=legacySourceWallet(paymentKey,sourceWallet);
 expected[23]=stableDailyExpenseKey(expenseId);
 for(const rows of [sheet.formula,sheet.effective]){
  const verified=planStableDailyExpenseRow(rows,{expenseId,postingMonth:p.postingMonth,expectedPrevious:expected,allowCreate:false});
  if(verified.status!=='FOUND'||verified.observedRow!==row||rows[row-1]!.slice(25).some(v=>!blank(v)))return false;
 }
 return verifyDailyRecoveryAccounting(sheet.formula,sheet.effective,row,p.postingMonth,p.postingYear,p.postingDay);
}

/** Authenticate each same-day neighbor using its exact journal, together with
 * the retained carrier evidence or a full legacy projection from D1. */
async function verifiedNeighbors(env:Env,snapshots:Snapshot[],dates:Set<string>):Promise<Set<string>>{
 const candidates:Array<{slot:number;id:string;row:number}>= [];
 for(const [slot,sheet] of snapshots.entries()){
  for(const [i,row] of sheet.effective.entries()){
   const d=admissionDate(row[slot<2?20:slot<4?1:3]);
   if(!d||!dates.has(d))continue;
   const id=admissionProjectionKey(slot,sheet.formula[i]??[],row);
   if(id)candidates.push({slot,id,row:i+1});
  }
 }
 if(!candidates.length)return new Set();
 if(candidates.length>250)throw Error('HISTORICAL_NEIGHBOR_LIMIT');
 const keys=JSON.stringify(candidates.map(({slot,id})=>[slot,id,projections[slot],snapshots[slot]!.sheetId,snapshots[slot]!.title]));
 const result=await env.DB.prepare(`WITH requested AS (
   SELECT DISTINCT json_extract(value,'$[0]') slot,json_extract(value,'$[1]') id,json_extract(value,'$[2]') stage,
    json_extract(value,'$[3]') sheet_id,json_extract(value,'$[4]') title FROM json_each(?)
  ) SELECT t.slot,t.id,p.source_version,p.source_digest,i.preimage_width,i.preimage_digest,coalesce(w.marker,l.marker) marker
  FROM requested t JOIN stable_projection_writes p ON p.spreadsheet_id=? AND p.entity_type='EXPENSE' AND p.entity_id=t.id
   AND p.projection=t.stage AND p.sheet_id=t.sheet_id AND p.sheet_name=t.title AND p.state='VERIFIED'
  JOIN expense_events e ON e.expense_id=CASE WHEN t.stage='DETAIL' THEN substr(t.id,1,instr(t.id,'|')-1) ELSE t.id END
   AND e.version=p.source_version AND e.status='CONFIRMED'
  LEFT JOIN stable_expense_projection_preimages i USING(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,source_digest)
  LEFT JOIN continuous_daily_write_evidence w ON p.projection='DAILY' AND w.spreadsheet_id=p.spreadsheet_id AND w.entity_id=p.entity_id
   AND w.sheet_id=p.sheet_id AND w.sheet_name=p.sheet_name AND w.source_version=p.source_version AND w.source_digest=p.source_digest AND w.operation_token=p.operation_token
  LEFT JOIN continuous_ledger_write_evidence l ON l.spreadsheet_id=p.spreadsheet_id AND l.entity_id=p.entity_id AND l.projection=p.projection AND l.operation_kind='CONFIRM'
   AND l.sheet_id=p.sheet_id AND l.sheet_name=p.sheet_name AND l.source_version=p.source_version AND l.operation_token=p.operation_token`).bind(keys,env.GOOGLE_SPREADSHEET_ID).all<Neighbor>();
 if(result.success!==true||!Array.isArray(result.results))throw Error('HISTORICAL_NEIGHBOR_READ');
 const byRow=new Map<string,Neighbor>();
 for(const x of result.results){
  const key=x.slot+':'+x.id;
  if(byRow.has(key))throw Error('HISTORICAL_NEIGHBOR_READ');
  byRow.set(key,x);
 }
 const proven=new Set<string>(),legacyPlans=new Map<string,StableExpenseSource|null>();
 for(const {slot,id,row} of candidates){
  const rowKey=slot+':'+id,journal=byRow.get(rowKey),sheet=snapshots[slot]!,formula=sheet.formula[row-1]??[];
  if(!journal)continue;
  if(slot%2===1){
   const width=slot===1?sheet.columnCount:26;
   const marker=slot===1?decodeAtomicDailyPayload(formula[24])?.operationMarker:decodeLedgerCarrier(formula[25])?.writeMarker;
   if(!marker||marker!==journal.marker||journal.preimage_width!==width||await stableExpensePreimageDigest(formula.slice(0,width),width)!==journal.preimage_digest)continue;
  }else{
   const [expenseId,itemId]=id.split('|'),key=[expenseId,journal.source_version,journal.source_digest].join(':');
   if(!legacyPlans.has(key)){
    if(legacyPlans.size>=25)throw Error('HISTORICAL_NEIGHBOR_LIMIT');
    legacyPlans.set(key,await readVerifiedExpenseNeighbor(env,{kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:expenseId!,entityVersion:journal.source_version,traceId:''},journal.source_digest));
   }
   const source=legacyPlans.get(key);
   if(!source)continue;
   const plan=planStableExpenseProjections(source);
   if(slot===0){
    if(!matchesLegacyDaily(sheet,row,plan))continue;
   }else{
    const expected=slot===2?plan.raw:plan.details.find(d=>d.itemId===itemId)?.values;
    if(!expected||[sheet.formula,sheet.effective].some(rows=>{
     const verified=planStableLedgerRow(rows,slot===2?id:itemId!,expected,false);
     return verified.status!=='PRESENT'||verified.observedRow!==row;
    }))continue;
   }
  }
  proven.add(rowKey);
 }
 return proven;
}

/** Read all six bounded grids through the exact-range reader. The external
 * writer fence is independent of this snapshot and must already be in place. */
export async function historicalExpenseEvidenceDigest(env:Env,job:SheetsSyncJob,source:StableExpenseSource):Promise<string>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,budget=new ReviewRequestBudget(24);
 const policy:ContinuousReportReadPolicy={...continuousSheetsReadPolicy,budget,exactRanges:true};
 const target=await assertContinuousDailyActivated(env);
 if(!target)throw Error('HISTORICAL_DAILY_TARGET');
 const plan=planStableExpenseProjections(source);
 const names=[env.SHEET_EXPENSE_DAILY,target.sheet,env.SHEET_EXPENSE_RAW,env.CONTINUOUS_RAW_SHEET!,env.SHEET_PURCHASE_DETAILS||'รายละเอียดการซื้อ',env.CONTINUOUS_DETAIL_SHEET!];
 const boundary=await db.prepare("SELECT legacy_sheet_id FROM continuous_daily_cutovers WHERE spreadsheet_id=? AND state='ACTIVE'").bind(book).first<{legacy_sheet_id:number}>();
 const expected=[boundary?.legacy_sheet_id,target.sheetId,null,Number(env.CONTINUOUS_RAW_SHEET_ID),null,Number(env.CONTINUOUS_DETAIL_SHEET_ID)];
 const grid=async()=>{
  const all=await getSpreadsheetSheetProperties(env,policy);
  const selected=names.map(name=>{const matches=all.filter(x=>x.title===name);return matches.length===1?matches[0]:undefined;});
  if(new Set(names).size!==6||selected.some((x,i)=>!x||x.rowCount>5000||x.columnCount>100||(expected[i]!==null&&x.sheetId!==expected[i]))||
    new Set(selected.map(x=>x?.sheetId)).size!==6)throw Error('HISTORICAL_DAILY_GRID');
  return selected as NonNullable<typeof selected[number]>[];
 };
 const before=await grid();
 const ranges=before.map(g=>`'${g.title.replace(/'/g,"''")}'!A1:${columnName(g.columnCount)}${g.rowCount}`);
 const formula=await batchGetExactSheetValues(env,ranges,'FORMULA',policy),effective=await batchGetExactSheetValues(env,ranges,'EFFECTIVE',policy);
 if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book||JSON.stringify(await grid())!==JSON.stringify(before))throw Error('HISTORICAL_DAILY_GRID');
 const snapshots=before.map((g,i)=>({...g,formula:formula[i]!,effective:effective[i]!}));
 const {transactionDate:raw,paymentKey:payment,sourceWallet:wallet}=plan.record;
 if(admissionDate(raw)!==raw||!paymentOptionForPair(payment,wallet)||env.SHEET_EXPENSE_DAILY!=='รายวัน')
  throw Error('HISTORICAL_EXPENSE_SOURCE');
 const [year,month,date]=raw.split('-').map(Number),legacy=snapshots[0]!,daily=snapshots[1]!;
 const p=verifiedInsertDailyPayment(daily.formula,payment,year!,month!,date!);
 const posting=postingDate(p),legacyPosting=postingDate(resolvePayment(legacy.formula,payment,year!,month!,date!));
 const dates=new Set([raw,posting,legacyPosting]);
 const verifiedNeighborRows=await verifiedNeighbors(env,snapshots,dates);
 const itemIds=await readHistoricalExpenseItemIds(env,source);
 const observation=inspectUnwrittenPreCutover({expenseId:job.entityKey,sourceDate:raw,postingDate:posting,legacyPostingDate:legacyPosting,
  documentIds:source.documents.map(d=>String(d.document_id??'')).filter(Boolean),itemIds,snapshots,verifiedNeighborRows});
 if(observation.status!=='CLEAR')throw Error('HISTORICAL_DAILY_UNVERIFIED');
 const yearMonth={year:p.postingYear,month:p.postingMonth};
 const legacyCoverage=verifyLegacyMonthCoverage({...legacy,...yearMonth,complete:true});
 const ids=(rows:unknown[][])=>[rows.map(row=>row.slice(23,24))];
 if(legacyCoverage.status!=='VERIFIED'||!inspectLegacyDailyIds(ids(legacy.formula),ids(legacy.effective),legacy.rowCount,job.entityKey))
  throw Error('HISTORICAL_LEGACY_UNVERIFIED');
 const coverage={...legacyCoverage,...yearMonth};
 assertDailyInsertOpening(daily.formula,p.postingYear,p.postingMonth,coverage);
 if(!verifyMixedDailyAccounting(daily,daily.rowCount,daily.columnCount,p.postingYear,p.postingMonth,coverage)||
    !await verifyDailyCarrierEvidence(env,daily.title,daily.sheetId,daily.columnCount,daily.formula))
  throw Error('HISTORICAL_DAILY_ACCOUNTING');
 planDailyInsertPlacement(daily,daily,job.entityKey);
 if(await readContinuousReportHealth(env,{expenseId:job.entityKey,absent:true,absentFromViews:true,itemIds},undefined,policy)!=='OK')
  throw Error('HISTORICAL_REPORT_UNVERIFIED');
 // The exact-range reader already bounds each provider response. Hash one
 // range at a time so the workbook need not be serialized a second time.
 const encoder=new TextEncoder();
 const rangeDigests:string[]=[];
 for(const rows of [...formula,...effective])rangeDigests.push(await sha256Hex(encoder.encode(JSON.stringify(rows)).buffer));
 return sha256Hex(encoder.encode(JSON.stringify([book,job.entityKey,job.entityVersion,source.digest,itemIds,before,rangeDigests])).buffer);
}
