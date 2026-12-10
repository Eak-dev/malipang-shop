import type {Env,SheetsSyncJob} from '../types';
import {withProviderReadAuthority} from './approved-sheet-read';
import {getSheetCellNumberFormats,getSheetGridInfo,getSpreadsheetSheetProperties} from './client';
import {readEvidenceRange,type EvidenceRangeReadPolicy} from './exact-range-read';
import {columnName,legacySourceWallet} from './daily-expense';
import {encodeAtomicDailyPayload} from './atomic-daily-template';
import {matchesCommittedDailyInsert} from './continuous-daily-write-evidence';
import {matchesPinnedHistoricalDailyReadback,type HistoricalDailyReceipt} from './exact-daily-historical-receipt';
import {type StableExpenseSource} from './stable-expense-source';
import {planStableExpenseProjections} from './stable-expense-projection-plan';
import {readVerifiedLegacyDailyIds,verifiedInsertDailyPayment} from './insert-daily-writer';
import {readLegacyDailyCoverage} from './legacy-daily-coverage';
import {verifyMixedDailyAccounting} from './mixed-daily-accounting';
import {verifyDailyCarrierEvidence} from './daily-carrier-auth';
import {planInstalledReportFormulas,publicationReportSnapshotSpecs,readContinuousReportHealth,type ReportExpectation} from './continuous-report-health';
import {paymentOptionForPair} from '../expense/document';
import {capturePublicationBatchSnapshot,type PublicationBatchSnapshot,type PublicationSnapshotSpec} from './publication-batch-snapshot';

type Evidence={sheet_id:number;sheet_name:string;source_version:number;source_digest:string;operation_token:string;marker:string;target_row:number;before_rows:number;before_columns:number;before_digest:string;payload_digest:string;notice_stamp:string;notice_identity:string;projection_state:string};
type HistoricalDailyReadback=Readonly<{fingerprint:string;receipt:HistoricalDailyReceipt}>;
type ScopedDailyReadback={
 legacySheetId:number;
 verifyRequest?:(payload:string,growth:number)=>Promise<boolean>;
 recheckPostimageAfterReports?:true;
 verifyNoticeBeforeFinalPostimage?:true;
 verifyMetadata?:(metadata:PublicationBatchSnapshot['metadata'])=>boolean;
 verifySnapshot?:(snapshot:PublicationBatchSnapshot)=>boolean;
 extraSnapshotSpecs?:(metadata:PublicationBatchSnapshot['metadata'])=>readonly PublicationSnapshotSpec[];
 reportExpectation?:ReportExpectation;
 verifyGroupedReports?:true;
 retainFinalSnapshot?:(snapshot:PublicationBatchSnapshot)=>void;
};
/** Read-only formula/effective and scoped target-format proof, not full CellData.
 * Notes, validation, protection and comment anchors are outside this proof.
 * Caller authenticates source and notice; success never grants mutation authority. */
export async function proveDailyProviderPostimage(env:Env,job:SheetsSyncJob,operationToken:string,row:Evidence,source:StableExpenseSource,target:{sheet:string;sheetId:number},policy:EvidenceRangeReadPolicy,stable:()=>boolean,readSource:()=>Promise<StableExpenseSource|null>,verifyNotice:()=>Promise<boolean>,allowExtraBlankTail:boolean|'either',mark:(stage:string)=>void,repeatFormatAndReports=false,historical?:HistoricalDailyReadback,scoped?:ScopedDailyReadback):Promise<{snapshot:{formula:unknown[][];effective:unknown[][]}}|null>{
 const book=env.GOOGLE_SPREADSHEET_ID,db=env.DB,pin=env.EXACT_DAILY_HISTORICAL_RECEIPT_SHA256;
 const sameScope=historical?()=>stable()&&env.GOOGLE_SPREADSHEET_ID===book&&env.DB===db&&env.EXACT_DAILY_HISTORICAL_RECEIPT_SHA256===pin:stable;
 if(historical&&(!pin||allowExtraBlankTail!==true||
  row.source_version!==job.entityVersion||row.source_digest!==source.digest||row.operation_token!==operationToken||
  row.sheet_id!==target.sheetId||row.sheet_name!==target.sheet||!sameScope()))return null;
 if(scoped&&(historical||!policy.budget||!policy.oauthLease||!policy.authorizeRead))return null;
 const record=planStableExpenseProjections(source).record,date=/^(\d{4})-(\d{2})-(\d{2})$/.exec(record.transactionDate);if(!date||!paymentOptionForPair(record.paymentKey,record.sourceWallet))return null;
 const read=<T>(operation:(policy:EvidenceRangeReadPolicy)=>Promise<T>)=>withProviderReadAuthority(env,policy,operation);
 const readGrid=()=>read(p=>getSheetGridInfo(env,target.sheet,p));
 const readFormat=()=>read(p=>getSheetCellNumberFormats(env,target.sheet,row.sheet_id,row.target_row,p));
 mark('GRID');
 const metadata=scoped?await read(p=>getSpreadsheetSheetProperties(env,p)):undefined;
 if(metadata&&scoped?.verifyMetadata&&!scoped.verifyMetadata(metadata))return null;
 const current=metadata?.find(sheet=>sheet.title===target.sheet);
 const legacyGrid=metadata?.find(sheet=>sheet.title===env.SHEET_EXPENSE_DAILY&&sheet.sheetId===scoped?.legacySheetId);
 if(scoped&&(!current||!legacyGrid||legacyGrid.columnCount<24||legacyGrid.rowCount>5000))return null;
 const grid=current?{sheetId:current.sheetId,rowCount:current.rowCount,columnCount:current.columnCount}:await readGrid();
 const coords={sheetId:row.sheet_id,row:row.target_row,rowCount:row.before_rows,columnCount:row.before_columns};
 const growth=grid.rowCount-row.before_rows;
 const validGrowth=allowExtraBlankTail==='either'?(growth===1||growth===2):growth===(allowExtraBlankTail?2:1);
 if(grid.sheetId!==row.sheet_id||grid.columnCount!==row.before_columns||!validGrowth||!sameScope())return null;
 const range=`'${target.sheet.replace(/'/g,"''")}'!A1:${columnName(grid.columnCount)}${grid.rowCount}`;
 const specs:PublicationSnapshotSpec[]=scoped&&metadata&&current&&legacyGrid?[
  {sheetId:current.sheetId,sheetName:current.title,rows:current.rowCount,columns:current.columnCount},
  {sheetId:legacyGrid.sheetId,sheetName:legacyGrid.title,rows:legacyGrid.rowCount,columns:legacyGrid.columnCount,endColumn:21},
  {sheetId:legacyGrid.sheetId,sheetName:legacyGrid.title,rows:legacyGrid.rowCount,columns:legacyGrid.columnCount,startColumn:24,endColumn:24},
  ...(scoped.extraSnapshotSpecs?.(metadata)??[]),
 ]:[];
 if(scoped?.verifyGroupedReports&&metadata)specs.push(...publicationReportSnapshotSpecs(specs,await planInstalledReportFormulas(env,metadata)));
 const batch=specs.length?()=>capturePublicationBatchSnapshot(env,specs,policy.budget!,policy.oauthLease,policy.authorizeRead):undefined;
 const take=async(captured?:PublicationBatchSnapshot)=>{
  if(captured){
   if(!sameScope())throw Error('DAILY_POSITIVE_READ_UNVERIFIED');
   return {formula:captured.formula[0]!,effective:captured.effective[0]!};
  }
  const a=await readGrid(),f=await read(p=>readEvidenceRange(env,[range],'FORMULA',p)),
   e=await read(p=>readEvidenceRange(env,[range],'EFFECTIVE',p)),b=await readGrid();
  if(!sameScope()||JSON.stringify(a)!==JSON.stringify(grid)||JSON.stringify(b)!==JSON.stringify(grid)||f.length!==1||e.length!==1||f[0]!.length>grid.rowCount||e[0]!.length>grid.rowCount)throw Error('DAILY_POSITIVE_READ_UNVERIFIED');
  return {formula:f[0]!,effective:e[0]!};
 };
 mark('SNAPSHOT');const captured=await batch?.();
 if(captured&&scoped?.verifySnapshot&&!scoped.verifySnapshot(captured))return null;
 const snapshot=await take(captured),payment=verifiedInsertDailyPayment(snapshot.formula,record.paymentKey,Number(date[1]),Number(date[2]),Number(date[3]));
 // This opt-in is reserved for a separately pinned incident where the old
 // append+insert batch left one extra blank row. Verify every cell before
 // omitting that row from the original preimage proof.
 const extra=grid.rowCount===row.before_rows+2,blank=(v:unknown)=>v===undefined||v===null||v==='';
 if(extra&&[snapshot.formula[row.before_rows+1],snapshot.effective[row.before_rows+1]].some(r=>r!==undefined&&(!Array.isArray(r)||r.length>grid.columnCount||r.some(v=>!blank(v)))))return null;
 const insertSnapshot=extra?{formula:snapshot.formula.slice(0,row.before_rows+1),effective:snapshot.effective.slice(0,row.before_rows+1)}:snapshot;
 const payload=encodeAtomicDailyPayload({expenseId:job.entityKey,postingYear:payment.postingYear,postingMonth:payment.postingMonth,postingDay:payment.postingDay,description:record.description.trim(),amountColumn:payment.amountColumn,amountSatang:Number(source.expense.amount_satang),category:record.category.trim(),wallet:legacySourceWallet(record.paymentKey,record.sourceWallet),operationMarker:row.marker});
 if(scoped?.verifyRequest&&!await scoped.verifyRequest(payload,growth))return null;
 mark('LEGACY');const legacy=await readLegacyDailyCoverage(env,payment.postingYear,payment.postingMonth,target.sheet,policy,captured);
 const legacyIdRange=`'${env.SHEET_EXPENSE_DAILY.replace(/'/g,"''")}'!X1:X${legacy.grid.rowCount}`;
 const readIds=(saved?:PublicationBatchSnapshot)=>readVerifiedLegacyDailyIds(env,legacyIdRange,legacy.grid.rowCount,job.entityKey,policy,
  saved?{snapshot:saved,sheetId:legacy.grid.sheetId}:undefined);
 const legacyIds=await readIds(captured);
 // This is an additional duplicate guard for positive verification only;
 // absence from the legacy tab can never justify dispatch or retry.
 if(!legacyIds)return null;
 mark('FORMAT');const formats=await readFormat();
 mark('NOTICE');if(!await verifyNotice())return null;
 mark('POSTIMAGE');
 const matches=historical
  ?await matchesPinnedHistoricalDailyReadback(historical.receipt,pin,historical.fingerprint,
   {spreadsheetId:book,sheetId:grid.sheetId,sheetName:target.sheet,
    rowCount:grid.rowCount,columnCount:grid.columnCount,values:snapshot})
  :await matchesCommittedDailyInsert(insertSnapshot,coords,payload,row.before_digest,row.payload_digest);
 if(!matches)return null;
 mark('ACCOUNTING');if(!verifyMixedDailyAccounting(snapshot,grid.rowCount,grid.columnCount,payment.postingYear,payment.postingMonth,legacy.coverage))return null;
 mark('CARRIER');if(!await verifyDailyCarrierEvidence(env,target.sheet,row.sheet_id,grid.columnCount,snapshot.formula,{entityId:job.entityKey,operationToken,payload}))return null;
 mark('FORMAT');if(formats.length!==17||!formats.slice(0,15).every(f=>f?.type==='NUMBER'&&f.pattern==='#,##0.00')||formats[16]?.type!=='DATE'||formats[16]?.pattern!=='dd/MM/yyyy')return null;
 const report=()=>readContinuousReportHealth(env,scoped?.reportExpectation,undefined,policy);
 mark('REPORT');if(await report()!=='OK')return null;
 mark(historical?'FINAL_SOURCE':'FINAL_READS');const latest=await readSource();
 if(!latest||latest.revision!==source.revision||latest.digest!==source.digest||latest.fingerprint!==source.fingerprint||historical&&!sameScope())return null;
 const recheckFormatAndReports=async()=>{
  if(historical)mark('FINAL_FORMAT');
  if(JSON.stringify(await readFormat())!==JSON.stringify(formats))return false;
  if(historical)mark('FINAL_REPORT');
  return await report()==='OK';
 };
 // Verify the committed carrier after the report sweep can no longer obscure later edits.
 const postimageLast=scoped?.recheckPostimageAfterReports===true;
 if(postimageLast&&!await recheckFormatAndReports())return null;
 // READY requires the notice checked before the last exact grid/legacy sweep.
 const noticeBeforeFinalPostimage=scoped?.verifyNoticeBeforeFinalPostimage===true;
 if(noticeBeforeFinalPostimage&&!await verifyNotice())return null;
 if(historical)mark('FINAL_DAILY_GRID');
 const finalCapture=await batch?.();
 if(finalCapture&&scoped?.verifySnapshot&&!scoped.verifySnapshot(finalCapture))return null;
 if(scoped?.verifyGroupedReports&&(!finalCapture||await readContinuousReportHealth(env,scoped.reportExpectation,undefined,policy,finalCapture)!=='OK'))return null;
 if(JSON.stringify(await take(finalCapture))!==JSON.stringify(snapshot))return null;
 if(historical)mark('FINAL_LEGACY_COVERAGE');
 if(JSON.stringify(await readLegacyDailyCoverage(env,payment.postingYear,payment.postingMonth,target.sheet,policy,finalCapture))!==JSON.stringify(legacy))return null;
 if(historical)mark('FINAL_LEGACY_IDS');
 if(JSON.stringify(await readIds(finalCapture))!==JSON.stringify(legacyIds))return null;
 if(!postimageLast&&(repeatFormatAndReports||historical)&&!await recheckFormatAndReports())return null;
 if(historical)mark('FINAL_NOTICE');
 if((!noticeBeforeFinalPostimage&&!await verifyNotice())||!sameScope())return null;
 if(finalCapture)scoped?.retainFinalSnapshot?.(finalCapture);
 return {snapshot};
}
