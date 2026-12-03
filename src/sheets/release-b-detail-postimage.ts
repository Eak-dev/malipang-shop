import type { Env } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { authenticateCarrierLedgerSnapshot } from './atomic-expense-ledger-auth';
import { encodeLedgerCarrier, ledgerCarrierAppendFormulas, ledgerCarrierFormulas, type CarrierLedgerRow } from './atomic-expense-ledger-template';
import { resolveCarrierLedgerTarget, verifyCarrierLedgerSnapshot } from './atomic-expense-ledger-writer';
import { getSpreadsheetSheetProperties } from './client';
import { matchesCommittedLedgerMutation, type LedgerEvidenceCoordinates } from './continuous-ledger-write-evidence';
import { verifyInstalledReportFormulas } from './continuous-report-health';
import { batchGetExactSheetValues } from './exact-range-read';
import { createGoogleOAuthLease, type GoogleOAuthLease } from './google-auth';
import { releaseBDetailPlanDigest } from './release-b-detail-admission';
import type { ReviewRequestBudget } from './review-request-budget';
import { releaseBDetailLedgerRequestDigest, scopedLedgerConfirmationRequest, scopedLedgerGridDigest } from './scoped-ledger-preparation';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { stableExpensePreimageDigest } from './stable-expense-preimage';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import type { StableExpenseSource } from './stable-expense-source';

export type ReleaseBDetailProviderScope = {
  expense_id:string; source_revision:number; source_digest:string; plan_json:string; plan_digest:string; item_id:string;
  stage_index:number; plan_ready_digest:string; lease_token:string; pause_digest:string; pause_stamp:string;
  origin_notice_identity:string; notice_style_digest:string;
  notice_sheet_id:number; notice_sheet_name:string; daily_sheet_id:number; daily_sheet_name:string;
  raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string; raw_rows:number;
  ledger_target_row:number; ledger_before_rows:number; ledger_write_mode:'REPLACE'|'APPEND'; ledger_marker:string;
  ledger_reservation_marker:string; ledger_before_digest:string; ledger_payload_digest:string; grid_digest:string; request_body:string;
};
type ReadAuthority = {
  roundId:string; operationToken:string; requestDigest:string; notice:{status:string;stamp:string};
  budget:ReviewRequestBudget; oauthLease?:GoogleOAuthLease; stable:()=>boolean; allow:()=>Promise<boolean>;
  readSource:()=>Promise<StableExpenseSource|null>;
};
type Snapshot = {formula:unknown[][];effective:unknown[][]};
const projection='DETAIL';

function originalGrid(after:Snapshot,scope:DetailLedgerPostimagePins) {
  const formula=after.formula.slice(0,scope.ledger_before_rows),effective=after.effective.slice(0,scope.ledger_before_rows);
  if (scope.ledger_write_mode==='REPLACE') {
    const index=scope.ledger_target_row-1;
    formula[index]=[...formula[index]!];
    effective[index]=[...effective[index]!];
    formula[index]![25]=effective[index]![25]=scope.ledger_reservation_marker;
    // Cell Z is nonempty, so Sheets includes the preceding empty display cells in this row.
    effective[index]!.fill('',0,20);
  }
  return {formula,effective};
}

type DetailLedgerPostimagePins = Pick<ReleaseBDetailProviderScope,'expense_id'|'item_id'|'detail_sheet_id'|'detail_sheet_name'|
  'ledger_target_row'|'ledger_before_rows'|'ledger_write_mode'|'ledger_marker'|'ledger_reservation_marker'|
  'ledger_before_digest'|'ledger_payload_digest'|'grid_digest'>;

/** Reconstruct the canonical one-cell replace or one-row append from immutable pins and current source values. */
export function releaseDetailLedgerPostimagePlan(scope:DetailLedgerPostimagePins,values:CarrierLedgerRow['values']) {
  const coordinates:LedgerEvidenceCoordinates={sheetId:scope.detail_sheet_id,row:scope.ledger_target_row,
    beforeRows:scope.ledger_before_rows,projection,kind:'CONFIRM',mode:scope.ledger_write_mode};
  const rowCount=coordinates.beforeRows+(coordinates.mode==='APPEND'?1:0);
  const carrier:CarrierLedgerRow={projection,expenseId:scope.expense_id,itemId:scope.item_id,confirmedVersion:1,status:'CONFIRMED',
    cancelVersion:null,cancelledAt:'',values,writeMarker:scope.ledger_marker};
  const payload=encodeLedgerCarrier(carrier);
  const body=JSON.stringify({requests:[scopedLedgerConfirmationRequest(coordinates,payload,scope.ledger_reservation_marker)]});
  return {coordinates,rowCount,carrier,payload,body};
}

/** Verify the exact full-grid transform and authenticate the one pending DETAIL carrier. */
export async function verifyDetailLedgerPostimage(sheets:Env,scope:DetailLedgerPostimagePins,operationToken:string,after:Snapshot,
  plan:ReturnType<typeof releaseDetailLedgerPostimagePlan>) {
  const {coordinates,rowCount,carrier,payload}=plan;
  if (!await matchesCommittedLedgerMutation(after,coordinates,payload,scope.ledger_before_digest,scope.ledger_payload_digest)||
      verifyCarrierLedgerSnapshot(after,rowCount,26,projection,carrier)!==coordinates.row) return null;
  const postimage=after.formula[coordinates.row-1]!;
  const templates=coordinates.mode==='APPEND'?ledgerCarrierAppendFormulas(projection):ledgerCarrierFormulas(projection,coordinates.row);
  if (Object.entries(templates).some(([column,formula])=>postimage[Number(column)]!==formula)||
      await scopedLedgerGridDigest(coordinates,originalGrid(after,scope))!==scope.grid_digest) return null;
  await authenticateCarrierLedgerSnapshot(sheets,after,rowCount,projection,scope.detail_sheet_name,scope.detail_sheet_id,
    {entityId:`${scope.expense_id}|${scope.item_id}`,version:1,claim:operationToken,payload,kind:'CONFIRMED'});
  return stableExpensePreimageDigest(postimage,26);
}

/** Prove the same DETAIL carrier and unaffected cells under the caller's
 * current read grant and continuous physical writer exclusion. */
export async function proveReleaseBDetailProvider(sheets:Env,scope:ReleaseBDetailProviderScope,authority:ReadAuthority) {
  const book=sheets.GOOGLE_SPREADSHEET_ID;
  const {roundId,operationToken,requestDigest,notice,budget,oauthLease,stable,allow,readSource}=authority;
  const target=resolveCarrierLedgerTarget(sheets,projection);
  if (target.sheetId!==scope.detail_sheet_id||target.sheet!==scope.detail_sheet_name) return null;
  const source=await readSource();
  if (!source||source.digest!==scope.source_digest||source.revision!==scope.source_revision||!stable()) return null;
  const details=planStableExpenseProjections(source).details;
  const item=details[scope.stage_index-1],ordered=details.map(row=>row.itemId);
  if (item?.itemId!==scope.item_id||JSON.stringify(ordered)!==scope.plan_json||
      await releaseBDetailPlanDigest(book,roundId,scope.plan_ready_digest,source.revision,source.digest,ordered)!==scope.plan_digest||
      !stable()) return null;
  const plan=releaseDetailLedgerPostimagePlan(scope,item.values);
  const {coordinates,rowCount,body}=plan;
  if (body!==scope.request_body||await releaseBDetailLedgerRequestDigest(book,roundId,operationToken,scope.lease_token,
    scope.plan_digest,scope.pause_digest,scope.stage_index,scope.item_id,body)!==requestDigest||!await allow()) return null;

  const oauth=oauthLease??await createGoogleOAuthLease(sheets,budget,60000);
  const policy={kind:'continuous-expense',budget,oauthLease:oauth,authorizeRead:allow,authorizeOnceWithOAuthLease:true,exactRanges:true} as const;
  const range=`'${target.sheet.replaceAll("'","''")}'!A1:Z${rowCount}`;
  const read=<T>(call:(approved:typeof policy)=>Promise<T>)=>withProviderReadAuthority(sheets,policy,call);
  const snapshot=async()=>{
    const [formula]=await read(p=>batchGetExactSheetValues(sheets,[range],'FORMULA',p));
    const [effective]=await read(p=>batchGetExactSheetValues(sheets,[range],'EFFECTIVE',p));
    if (!formula||!effective||!stable()) throw Error('RELEASE_B_DETAIL_PROOF_SCOPE_CHANGED');
    return {formula,effective};
  };
  const physical:{sheetId:number;title:string;ledger?:boolean;rows?:number}[]=[
    {sheetId:scope.notice_sheet_id,title:scope.notice_sheet_name},
    {sheetId:scope.daily_sheet_id,title:scope.daily_sheet_name},
    {sheetId:scope.raw_sheet_id,title:scope.raw_sheet_name,ledger:true,rows:scope.raw_rows},
    {sheetId:target.sheetId,title:target.sheet,ledger:true,rows:rowCount},
  ];
  const noticeMatches=async()=>await stableNoticeStyleFingerprint(sheets,scope.origin_notice_identity,notice.status,
    notice.stamp,budget,true,scope.notice_sheet_id,allow,oauth,physical)===scope.notice_style_digest;
  if (!await noticeMatches()) return null;
  const properties=await read(p=>getSpreadsheetSheetProperties(sheets,p));
  if (!physical.every(tab=>properties.filter(p=>p.sheetId===tab.sheetId||p.title===tab.title).length===1 &&
      properties.some(p=>p.sheetId===tab.sheetId&&p.title===tab.title&&(tab.rows===undefined||p.rowCount===tab.rows)&&
        (!tab.ledger||p.columnCount===26)))) return null;
  const pin=(tab:{sheetId:number;title:string;rowCount:number})=>{
    if (!physical.some(known=>known.sheetId===tab.sheetId)) physical.push({sheetId:tab.sheetId,title:tab.title,rows:tab.rowCount});
  };
  if (coordinates.mode==='APPEND') {
    const views=properties.filter(tab=>tab.title==='V52_PURCHASE_DETAIL_ALL');
    const legacy=properties.filter(tab=>tab.title===(sheets.SHEET_PURCHASE_DETAILS||'รายละเอียดการซื้อ'));
    if (views.length!==1||legacy.length!==1||views[0]!.rowCount<legacy[0]!.rowCount+coordinates.beforeRows) return null;
    pin(views[0]!);
    pin(legacy[0]!);
  }

  const after=await snapshot();
  const preimage=await verifyDetailLedgerPostimage(sheets,scope,operationToken,after,plan);
  if (!preimage) return null;
  (await verifyInstalledReportFormulas(sheets,properties,policy)).forEach(pin);
  const latest=await readSource();
  if (!latest||latest.revision!==source.revision||latest.digest!==source.digest||latest.fingerprint!==source.fingerprint||!stable()) return null;
  if (JSON.stringify(await snapshot())!==JSON.stringify(after)||!await noticeMatches()||!stable()) return null;
  oauth.tokenFor(sheets);
  return {preimage,oauth};
}
