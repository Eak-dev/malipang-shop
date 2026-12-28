import { sha256Hex } from '../shared/ids';
import type { Env } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { authenticateCarrierLedgerSnapshot } from './atomic-expense-ledger-auth';
import { encodeLedgerCarrier, ledgerCarrierAppendFormulas, ledgerCarrierAppendRequest, type CarrierLedgerRow } from './atomic-expense-ledger-template';
import { resolveCarrierLedgerTarget, verifyCarrierLedgerSnapshot } from './atomic-expense-ledger-writer';
import { getSpreadsheetSheetProperties } from './client';
import { matchesCommittedLedgerMutation, type LedgerEvidenceCoordinates } from './continuous-ledger-write-evidence';
import { verifyInstalledReportFormulas } from './continuous-report-health';
import { batchGetExactSheetValues } from './exact-range-read';
import { createGoogleOAuthLease, type GoogleOAuthLease } from './google-auth';
import type { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { stableExpensePreimageDigest } from './stable-expense-preimage';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import type { StableExpenseSource } from './stable-expense-source';

export type ReleaseBRawProviderScope = {
  expense_id:string; source_revision:number; source_digest:string; pause_stamp:string; origin_notice_identity:string; notice_style_digest:string;
  notice_sheet_id:number; notice_sheet_name:string; daily_sheet_id:number; daily_sheet_name:string;
  raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string;
  ledger_target_row:number; ledger_before_rows:number; ledger_write_mode:'REPLACE'|'APPEND'; ledger_marker:string;
  ledger_reservation_marker:string; ledger_before_digest:string; ledger_payload_digest:string; grid_digest:string; request_body:string;
};
type Snapshot = { formula:unknown[][]; effective:unknown[][] };

const projection='EXPENSE_RAW';
const hash=(value:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(value)).buffer);

function originalRequest(scope:ReleaseBRawProviderScope,payload:string) {
  const sheetId=scope.raw_sheet_id,row=scope.ledger_target_row;
  return JSON.stringify({requests:[scope.ledger_write_mode==='APPEND'?ledgerCarrierAppendRequest(projection,sheetId,payload):{
    findReplace:{range:{sheetId,startRowIndex:row-1,endRowIndex:row,startColumnIndex:25,endColumnIndex:26},
      find:scope.ledger_reservation_marker,replacement:payload,matchCase:true,matchEntireCell:true,searchByRegex:false,includeFormulas:false},
  }]});
}

function restoreOriginalGrid(after:Snapshot,scope:ReleaseBRawProviderScope) {
  const rows=scope.ledger_before_rows,index=scope.ledger_target_row-1;
  const formula=after.formula.slice(0,rows),effective=after.effective.slice(0,rows);
  if (scope.ledger_write_mode==='REPLACE') {
    formula[index]=[...formula[index]!];
    effective[index]=[...effective[index]!];
    formula[index]![25]=effective[index]![25]=scope.ledger_reservation_marker;
    // Google values:batchGet represents each of the preceding empty display cells as an empty string.
    effective[index]!.fill('',0,17);
  }
  return {formula,effective};
}

/** Reconstruct a canonical RAW request from the exact versioned expense. */
export function releaseRawLedgerPostimagePlan(scope:ReleaseBRawProviderScope,source:StableExpenseSource) {
  const coordinates:LedgerEvidenceCoordinates={sheetId:scope.raw_sheet_id,row:scope.ledger_target_row,
    beforeRows:scope.ledger_before_rows,projection,kind:'CONFIRM',mode:scope.ledger_write_mode};
  const rowCount=coordinates.beforeRows+(coordinates.mode==='APPEND'?1:0);
  const carrier:CarrierLedgerRow={projection,expenseId:scope.expense_id,itemId:'',confirmedVersion:1,status:'CONFIRMED',
    cancelVersion:null,cancelledAt:'',values:planStableExpenseProjections(source).raw,writeMarker:scope.ledger_marker};
  const payload=encodeLedgerCarrier(carrier);
  return {coordinates,rowCount,carrier,payload,body:originalRequest(scope,payload)};
}

/** Verify the exact full-grid transform and authenticate its one pending carrier. */
export async function verifyRawLedgerPostimage(sheets:Env,scope:ReleaseBRawProviderScope,operationToken:string,after:Snapshot,
  plan:ReturnType<typeof releaseRawLedgerPostimagePlan>) {
  const {coordinates,rowCount,carrier,payload}=plan;
  if (!await matchesCommittedLedgerMutation(after,coordinates,payload,scope.ledger_before_digest,scope.ledger_payload_digest)||
      verifyCarrierLedgerSnapshot(after,rowCount,26,projection,carrier)!==coordinates.row) return null;
  const postimage=after.formula[coordinates.row-1]!;
  if (coordinates.mode==='APPEND'&&Object.entries(ledgerCarrierAppendFormulas(projection))
      .some(([column,formula])=>postimage[Number(column)]!==formula)) return null;
  const original=restoreOriginalGrid(after,scope);
  if (await hash(['MP348_B_RAW_GRID_V1',scope.raw_sheet_id,coordinates.beforeRows,original.formula,original.effective])!==scope.grid_digest) return null;
  await authenticateCarrierLedgerSnapshot(sheets,after,rowCount,projection,scope.raw_sheet_name,scope.raw_sheet_id,
    {entityId:scope.expense_id,version:1,claim:operationToken,payload,kind:'CONFIRMED'});
  return stableExpensePreimageDigest(postimage,26);
}

type Authority = {
  roundId:string; operationToken:string; requestDigest:string; notice:{status:string;stamp:string};
  budget:ReviewRequestBudget; oauthLease?:GoogleOAuthLease; stable:()=>boolean; allow:()=>Promise<boolean>;
  readSource:()=>Promise<StableExpenseSource|null>;
};

/** Re-prove the same RAW postimage and notice under the caller's current
 * D1 read authority. The physical writer fence spans all provider reads.
 */
export async function proveReleaseBRawProvider(sheets:Env,scope:ReleaseBRawProviderScope,authority:Authority) {
  const {GOOGLE_SPREADSHEET_ID:book}=sheets;
  const {roundId,operationToken,requestDigest,notice,budget,oauthLease,stable,allow,readSource}=authority;
  const target=resolveCarrierLedgerTarget(sheets,projection);
  if (target.sheetId!==scope.raw_sheet_id||target.sheet!==scope.raw_sheet_name) return null;
  const source=await readSource();
  if (!source||source.digest!==scope.source_digest||source.revision!==scope.source_revision||!stable()) return null;
  const plan=releaseRawLedgerPostimagePlan(scope,source);
  const {coordinates,rowCount,body}=plan;
  if (body!==scope.request_body||await hash(['MP348_B_RAW_LEDGER_POST_V1',book,roundId,operationToken,body])!==requestDigest) return null;

  const oauth=oauthLease??await createGoogleOAuthLease(sheets,budget,60000);
  const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:allow,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
  const range=`'${target.sheet.replaceAll("'","''")}'!A1:Z${rowCount}`;
  const read=<T>(call:(approved:typeof policy)=>Promise<T>)=>withProviderReadAuthority(sheets,policy,call);
  const snapshot=async()=>{
    const [formula]=await read(approved=>batchGetExactSheetValues(sheets,[range],'FORMULA',approved));
    const [effective]=await read(approved=>batchGetExactSheetValues(sheets,[range],'EFFECTIVE',approved));
    if (!formula||!effective||!stable()) throw Error('RELEASE_B_RAW_PROOF_SCOPE_CHANGED');
    return {formula,effective};
  };
  const physical:{sheetId:number;title:string;ledger?:boolean;rows?:number}[]=[
    {sheetId:scope.notice_sheet_id,title:scope.notice_sheet_name},
    {sheetId:scope.daily_sheet_id,title:scope.daily_sheet_name},
    {sheetId:scope.raw_sheet_id,title:scope.raw_sheet_name,ledger:true,rows:rowCount},
    {sheetId:scope.detail_sheet_id,title:scope.detail_sheet_name,ledger:true},
  ];
  const noticeMatches=async()=>await stableNoticeStyleFingerprint(sheets,scope.origin_notice_identity,notice.status,
    notice.stamp,budget,true,scope.notice_sheet_id,allow,oauth,physical)===scope.notice_style_digest;
  if (!await noticeMatches()) return null;
  const properties=await read(approved=>getSpreadsheetSheetProperties(sheets,approved));
  if (!physical.every(tab=>properties.filter(p=>p.sheetId===tab.sheetId||p.title===tab.title).length===1 &&
      properties.some(p=>p.sheetId===tab.sheetId&&p.title===tab.title&&(tab.rows===undefined||p.rowCount===tab.rows)&&
        (!tab.ledger||p.columnCount===26&&p.rowCount>=2&&p.rowCount<=5000)))) return null;
  if (coordinates.mode==='APPEND') {
    const views=properties.filter(tab=>tab.title==='V52_EXPENSE_RAW_ALL');
    const legacy=properties.filter(tab=>tab.title===sheets.SHEET_EXPENSE_RAW);
    if (views.length!==1||legacy.length!==1||views[0]!.rowCount<legacy[0]!.rowCount+coordinates.beforeRows) return null;
    for (const tab of [views[0]!,legacy[0]!]) physical.push({sheetId:tab.sheetId,title:tab.title,rows:tab.rowCount});
  }

  const after=await snapshot();
  const preimage=await verifyRawLedgerPostimage(sheets,scope,operationToken,after,plan);
  if (!preimage) return null;
  await verifyInstalledReportFormulas(sheets,properties,policy);
  const latest=await readSource();
  if (!latest||latest.revision!==source.revision||latest.digest!==source.digest||latest.fingerprint!==source.fingerprint||!stable()) return null;
  if (JSON.stringify(await snapshot())!==JSON.stringify(after)||!await noticeMatches()||!stable()) return null;
  oauth.tokenFor(sheets);
  return {preimage,sourceRevision:source.revision,sourceDigest:source.digest,oauth};
}

export function releaseBRawPostimageDigest(book:string,scope:ReleaseBRawProviderScope,
  receipt:{roundId:string;grantDigest:string;externalFenceDigest:string;prepareToken:string;dispatchToken:string;requestDigest:string},
  verified:{sourceRevision:number;sourceDigest:string;preimage:string}) {
  const {roundId,grantDigest,externalFenceDigest,prepareToken,dispatchToken,requestDigest}=receipt;
  return hash(['MP348_RELEASE_B_RAW_PROOF_V1',book,roundId,grantDigest,externalFenceDigest,prepareToken,dispatchToken,requestDigest,
    verified.sourceRevision,verified.sourceDigest,scope.grid_digest,scope.ledger_before_digest,scope.ledger_payload_digest,
    scope.pause_stamp,scope.origin_notice_identity,scope.notice_style_digest,verified.preimage]);
}
