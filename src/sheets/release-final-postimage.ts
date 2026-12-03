import type { Env, SheetsSyncJob } from '../types';
import { sha256Hex } from '../shared/ids';
import { withProviderReadAuthority } from './approved-sheet-read';
import { decodeAtomicDailyPayload } from './atomic-daily-template';
import { decodeLedgerCarrier, type CarrierLedgerRow } from './atomic-expense-ledger-template';
import { indexCarrierLedgerSnapshot } from './atomic-expense-ledger-writer';
import { getSpreadsheetSheetProperties } from './client';
import { dailyPayloadDigest } from './continuous-daily-write-evidence';
import { stableDailyExpenseKey } from './daily-stable-row-plan';
import { ledgerPayloadDigest } from './continuous-ledger-write-evidence';
import { planInstalledReportFormulas, readContinuousReportHealth, type SheetProperty } from './continuous-report-health';
import { createGoogleOAuthLease } from './google-auth';
import { readVerifiedLegacyDailyIds, verifiedInsertDailyPayment, verifyInsertedDailyFinalSnapshot, verifyInsertedNumberFormats } from './insert-daily-writer';
import { readLegacyDailyCoverage } from './legacy-daily-coverage';
import { capturePublicationBatchSnapshot, publicationSnapshotRange, type PublicationBatchSnapshot, type PublicationSnapshotSpec } from './publication-batch-snapshot';
import { pilotUuid } from '../admin/serial-pilot-identity';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { assertFinalSnapshotWithinBudget } from './stable-expense-final-check';
import { stableExpensePreimageDigest } from './stable-expense-preimage';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import type { StableExpenseSource } from './stable-expense-source';

type FinalProviderScope = {
  notice_sheet_id:number;notice_sheet_name:string;daily_sheet_id:number;daily_sheet_name:string;
  raw_sheet_id:number;raw_sheet_name:string;detail_sheet_id:number;detail_sheet_name:string;
  raw_rows:number;detail_rows:number|null;pause_stamp:string;origin_notice_identity:string;notice_style_digest:string;
};
type FinalManifestScope = Pick<FinalProviderScope,'daily_sheet_id'|'daily_sheet_name'|'raw_sheet_id'|
  'raw_sheet_name'|'detail_sheet_id'|'detail_sheet_name'>&{
  expense_id:string;item_count:number;source_revision:number;source_digest:string;
};
type FinalRole = 'B'|'C';

export type FinalProjection={
  ordinal:number;entity_id:string;projection:'DAILY'|'EXPENSE_RAW'|'DETAIL';sheet_id:number;sheet_name:string;
  source_version:number;source_revision:number;source_digest:string;operation_token:string;target_row:number;
  before_rows:number;width:number;marker:string;payload_digest:string;prepare_token:string;dispatch_token:string;
  request_digest:string;preimage_digest:string;proof_digest:string;
};
type Authority={
  stable:()=>boolean;allow:()=>Promise<boolean>;readSource:()=>Promise<StableExpenseSource|null>;
};
type Notice={status:string;stamp:string};
type Reproof={notice:Notice;budget:ReviewRequestBudget;oauth:Awaited<ReturnType<typeof createGoogleOAuthLease>>;
  absent?:{expenseId:string;itemIds:string[]}};
const digest=/^[a-f0-9]{64}$/;
const paused='พักแก้ไฟล์';
const hash=(text:string)=>sha256Hex(new TextEncoder().encode(text).buffer);

export function readProjectionManifest(text:string,scope:FinalManifestScope,ordered:readonly string[]):FinalProjection[]|null {
  const rows:unknown=JSON.parse(text);
  if(!Array.isArray(rows)||rows.length!==ordered.length+2||ordered.length!==scope.item_count||ordered.length>500) return null;
  const projections:FinalProjection[]=[];
  const operations=new Set<string>();
  for(const [index,row] of rows.entries()) {
    if(!Array.isArray(row)||row.length!==19) return null;
    const [ordinal,entity_id,projection,sheet_id,sheet_name,source_version,source_revision,source_digest,operation_token,
      target_row,before_rows,width,marker,payload_digest,prepare_token,dispatch_token,request_digest,preimage_digest,proof_digest]=row;
    const expected=index===0?['DAILY',scope.daily_sheet_id,scope.daily_sheet_name]:index===1?
      ['EXPENSE_RAW',scope.raw_sheet_id,scope.raw_sheet_name]:['DETAIL',scope.detail_sheet_id,scope.detail_sheet_name];
    const entity=index<2?scope.expense_id:`${scope.expense_id}|${ordered[index-2]}`;
    if(ordinal!==index||entity_id!==entity||projection!==expected[0]||sheet_id!==expected[1]||sheet_name!==expected[2]||
      source_version!==1||source_revision!==scope.source_revision||source_digest!==scope.source_digest||operations.has(operation_token)||
      ![operation_token,prepare_token,dispatch_token].every(value=>typeof value==='string'&&pilotUuid.test(value))||
      ![payload_digest,request_digest,preimage_digest,proof_digest].every(value=>typeof value==='string'&&digest.test(value))||
      typeof marker!=='string'||marker.length<1||marker.length>512||![target_row,before_rows,width].every(Number.isSafeInteger)||
      before_rows<2||before_rows>5000||target_row<2||target_row>before_rows+1||(index===0?width<29||width>100:width!==26)) return null;
    operations.add(operation_token);
    projections.push({ordinal,entity_id,projection,sheet_id,sheet_name,source_version,source_revision,source_digest,operation_token,
      target_row,before_rows,width,marker,payload_digest,prepare_token,dispatch_token,request_digest,preimage_digest,proof_digest});
  }
  return projections;
}

function sheet(all:SheetProperty[],title:string,id?:number) {
  const found=all.filter(s=>s.title===title||s.sheetId===id);
  if(found.length!==1||found[0]!.title!==title||id!==undefined&&found[0]!.sheetId!==id) throw Error('FINAL_SHEET_TARGET');
  return found[0]!;
}

async function planCapture(env:Env,metadata:SheetProperty[],scope:FinalProviderScope,projections:FinalProjection[]) {
  const daily=sheet(metadata,scope.daily_sheet_name,scope.daily_sheet_id),legacy=sheet(metadata,scope.notice_sheet_name,scope.notice_sheet_id);
  const raw=sheet(metadata,scope.raw_sheet_name,scope.raw_sheet_id),detail=sheet(metadata,scope.detail_sheet_name,scope.detail_sheet_id);
  const rawView=sheet(metadata,'V52_EXPENSE_RAW_ALL'),detailView=sheet(metadata,'V52_PURCHASE_DETAIL_ALL'),clean=sheet(metadata,'97_EXPENSE_CLEAN');
  const physical=[daily,legacy,raw,detail,rawView,detailView,clean],originalDaily=projections[0]!;
  if(new Set(physical.map(p=>p.sheetId)).size!==physical.length||legacy.columnCount<24||
      daily.columnCount!==originalDaily.width||![1,2].includes(daily.rowCount-originalDaily.before_rows)||
      raw.columnCount!==26||detail.columnCount!==26||raw.rowCount!==scope.raw_rows||
      scope.detail_rows!==null&&detail.rowCount!==scope.detail_rows||
      [daily,legacy,raw,detail].some(p=>p.rowCount>5000)||
      physical.some(p=>p.rowCount<2||p.rowCount>10_000||p.columnCount>100)) throw Error('FINAL_GRID_TARGET');
  const full=(p:SheetProperty):PublicationSnapshotSpec=>({sheetId:p.sheetId,sheetName:p.title,rows:p.rowCount,columns:p.columnCount});
  const range=(p:SheetProperty,startRow:number,endRow:number,startColumn:number,endColumn:number):PublicationSnapshotSpec=>
    ({...full(p),startRow,endRow,startColumn,endColumn});
  const targets=[full(daily),range(legacy,1,legacy.rowCount,1,24),full(raw),full(detail),
    range(rawView,1,rawView.rowCount,1,1),range(detailView,1,detailView.rowCount,1,2),range(clean,1,4500,1,8)];
  const reports=await planInstalledReportFormulas(env,metadata);
  for(const g of reports) targets.push(range(g.sheet,g.minRow,g.maxRow,g.minColumn,g.maxColumn));
  const unique=new Map(targets.map(s=>[JSON.stringify([s.sheetId,s.startRow??1,s.endRow??s.rows,s.startColumn??1,s.endColumn??s.columns]),s]));
  const specs=[...unique.values()];
  const cells=specs.reduce((total,s)=>total+((s.endRow??s.rows)-(s.startRow??1)+1)*((s.endColumn??s.columns)-(s.startColumn??1)+1),0);
  if(cells*2>300_000) throw Error('FINAL_GRID_BUDGET');
  return {specs,daily,legacy,raw,detail,physical:[...new Map([...physical,...reports.map(g=>g.sheet)].map(s=>[s.sheetId,s])).values()]};
}

function gridSnapshot(snapshot:PublicationBatchSnapshot,grid:SheetProperty) {
  return {formula:publicationSnapshotRange(snapshot,grid.sheetId,1,grid.rowCount,1,grid.columnCount,'FORMULA'),
    effective:publicationSnapshotRange(snapshot,grid.sheetId,1,grid.rowCount,1,grid.columnCount,'EFFECTIVE')};
}

async function snapshotDigest(role:FinalRole,snapshot:PublicationBatchSnapshot,noticeId:number,notice:Notice,pauseStamp:string) {
  assertFinalSnapshotWithinBudget([snapshot.formula,snapshot.effective]);
  const pair=[notice.status,notice.stamp],original=[paused,pauseStamp];
  const normalized=(matrices:unknown[][][])=>matrices.map((rows,index)=>{
    const spec=snapshot.specs[index]!,start=spec.startColumn??1,end=spec.endColumn??spec.columns;
    if(spec.sheetId!==noticeId||(spec.startRow??1)!==1||end<2||start>3) return rows;
    const first=rows[0]?.slice()??[];
    for(const col of [2,3]){
      if(col<start||col>end) continue;
      if(first[col-start]!==pair[col-2]) throw Error('FINAL_SNAPSHOT_NOTICE_CHANGED');
      first[col-start]=original[col-2];
    }
    return [first,...rows.slice(1)];
  });
  for(const render of ['FORMULA','EFFECTIVE'] as const){
    const [first]=publicationSnapshotRange(snapshot,noticeId,1,1,2,3,render);
    if(first?.[0]!==pair[0]||first?.[1]!==pair[1]) throw Error('FINAL_SNAPSHOT_NOTICE_CHANGED');
  }
  const json=JSON.stringify([`MP348_RELEASE_${role}_FINAL_PROVIDER_V1`,snapshot.specs,snapshot.metadata,
    normalized(snapshot.formula),normalized(snapshot.effective)]);
  if(json.length>4_000_000) throw Error('FINAL_SNAPSHOT_BUDGET');
  return hash(json);
}

export async function proveScopedFinalProvider(role:FinalRole,env:Env,job:SheetsSyncJob,scope:FinalProviderScope,
  source:StableExpenseSource,journals:FinalProjection[],authority:Authority,reproof?:Reproof) {
  const {allow,stable,readSource}=authority;
  if(!await allow()) return null;
  const budget=reproof?.budget??new ReviewRequestBudget(30,'invocation');
  const oauth=reproof?.oauth??await createGoogleOAuthLease(env,budget,60_000);
  const notice=reproof?.notice??{status:paused,stamp:scope.pause_stamp};
  const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:allow,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
  const metadata=await withProviderReadAuthority(env,policy,approved=>getSpreadsheetSheetProperties(env,approved));
  const {specs,daily,legacy,raw,detail,physical}=await planCapture(env,metadata,scope,journals);
  const noticeTargets=physical.map(s=>({sheetId:s.sheetId,title:s.title,rows:s.rowCount,
    ledger:s.sheetId===raw.sheetId||s.sheetId===detail.sheetId}));
  const noticeMatches=async()=>await stableNoticeStyleFingerprint(env,scope.origin_notice_identity,notice.status,notice.stamp,
    budget,true,legacy.sheetId,allow,oauth,noticeTargets)===scope.notice_style_digest&&stable();
  const capture=()=>capturePublicationBatchSnapshot(env,specs,budget,oauth,allow);
  if(!await noticeMatches()) return null;
  const captured=await capture();
  const observedDigest=(snapshot:PublicationBatchSnapshot)=>snapshotDigest(role,snapshot,legacy.sheetId,notice,scope.pause_stamp);
  const providerDigest=await observedDigest(captured);

  const plan=planStableExpenseProjections(source),dailyWrite=journals[0]!;
  const dailyGrid=gridSnapshot(captured,daily);
  const form=dailyGrid.formula[dailyWrite.target_row-1],dailyValue=form?.[24];
  if(!form||typeof dailyValue!=='string'||decodeAtomicDailyPayload(dailyValue)?.operationMarker!==dailyWrite.marker||
    await dailyPayloadDigest(dailyValue)!==dailyWrite.payload_digest||await stableExpensePreimageDigest(form,daily.columnCount)!==dailyWrite.preimage_digest) return null;
  const date=/^(\d{4})-(\d{2})-(\d{2})$/.exec(plan.record.transactionDate);
  if(!date) return null;
  const payment=verifiedInsertDailyPayment(dailyGrid.formula,plan.record.paymentKey,Number(date[1]),Number(date[2]),Number(date[3]));
  const coverage=await readLegacyDailyCoverage(env,payment.postingYear,payment.postingMonth,daily.title,policy,captured);
  if(coverage.grid.sheetId!==legacy.sheetId||!await readVerifiedLegacyDailyIds(env,'',legacy.rowCount,job.entityKey,policy,
    {snapshot:captured,sheetId:legacy.sheetId})) return null;
  await verifyInsertedDailyFinalSnapshot(env,job,source,daily.title,daily.sheetId,
    {sheetId:daily.sheetId,rowCount:daily.rowCount,columnCount:daily.columnCount},dailyGrid,{...dailyWrite,state:'VERIFIED'},
    coverage.coverage,undefined,policy);

  const snapshots={EXPENSE_RAW:gridSnapshot(captured,raw),DETAIL:gridSnapshot(captured,detail)};
  const indexes={EXPENSE_RAW:indexCarrierLedgerSnapshot(snapshots.EXPENSE_RAW,raw.rowCount,raw.columnCount,'EXPENSE_RAW'),
    DETAIL:indexCarrierLedgerSnapshot(snapshots.DETAIL,detail.rowCount,detail.columnCount,'DETAIL')};
  const detailIds=new Set(plan.details.map(item=>item.itemId));
  for(const row of snapshots.DETAIL.formula) {
    const carrier=decodeLedgerCarrier(row[25]);
    if(carrier?.expenseId===job.entityKey&&!detailIds.has(carrier.itemId)) return null;
  }
  for(const journal of journals.slice(1)) {
    const projection=journal.projection==='EXPENSE_RAW'?'EXPENSE_RAW':'DETAIL';
    const item=projection==='DETAIL'?plan.details[journal.ordinal-2]:null;
    if(projection==='DETAIL'&&!item) return null;
    const expected:CarrierLedgerRow={projection,expenseId:job.entityKey,itemId:item?.itemId??'',confirmedVersion:job.entityVersion,
      status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values:item?.values??plan.raw,writeMarker:journal.marker};
    const row=indexes[projection].find(expected),cells=snapshots[projection].formula[row-1],value=cells?.[25];
    if(row!==journal.target_row||typeof value!=='string'||!cells||await ledgerPayloadDigest(value,'CONFIRM')!==journal.payload_digest||
      await stableExpensePreimageDigest(cells,26)!==journal.preimage_digest) return null;
  }

  if(await readContinuousReportHealth(env,{expenseId:job.entityKey,transactionDate:plan.record.transactionDate,
    amountSatang:Number(source.expense.amount_satang),wallet:plan.record.sourceWallet,category:plan.record.category,
    itemIds:[...detailIds],canonicalRawDescription:plan.record.description.trim(),requireUniqueItemIdsAcrossView:true},
    undefined,policy,captured)!=='OK') return null;
  if(reproof?.absent){
    const {expenseId,itemIds}=reproof.absent;
    const expectedIds=new Set(itemIds);
    const key=stableDailyExpenseKey(expenseId);
    if(dailyGrid.formula.some(row=>row[23]===key||decodeAtomicDailyPayload(row[24])?.expenseId===expenseId)||
      dailyGrid.effective.some(row=>row[23]===key||decodeAtomicDailyPayload(row[24])?.expenseId===expenseId)||
      snapshots.EXPENSE_RAW.formula.some(row=>decodeLedgerCarrier(row[25])?.expenseId===expenseId)||
      snapshots.DETAIL.formula.some(row=>{
        const carrier=decodeLedgerCarrier(row[25]);
        return !!carrier&&(carrier.expenseId===expenseId||expectedIds.has(carrier.itemId));
      })||!await readVerifiedLegacyDailyIds(env,'',legacy.rowCount,expenseId,policy,{snapshot:captured,sheetId:legacy.sheetId})||
      await readContinuousReportHealth(env,{expenseId,itemIds,absent:true,absentFromViews:true},undefined,policy,captured)!=='OK') return null;
  }
  const latest=await readSource();
  if(!latest||latest.revision!==source.revision||latest.digest!==source.digest||latest.fingerprint!==source.fingerprint||!stable()) return null;
  if(await observedDigest(await capture())!==providerDigest||
    !await verifyInsertedNumberFormats(env,daily.title,daily.sheetId,dailyWrite.target_row,policy)||!await noticeMatches()) return null;
  oauth.tokenFor(env);
  return stable()?{providerDigest,oauth}:null;
}
