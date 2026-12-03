import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { authenticateCarrierLedgerSnapshot } from './atomic-expense-ledger-auth';
import { encodeLedgerCarrier, ledgerCarrierAppendFormulas, ledgerCarrierAppendRequest, type CarrierLedgerRow } from './atomic-expense-ledger-template';
import { resolveCarrierLedgerTarget, verifyCarrierLedgerSnapshot } from './atomic-expense-ledger-writer';
import { getSpreadsheetSheetProperties } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { matchesCommittedLedgerMutation, type LedgerEvidenceCoordinates } from './continuous-ledger-write-evidence';
import { verifyInstalledReportFormulas } from './continuous-report-health';
import { batchGetExactSheetValues } from './exact-range-read';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { stableExpensePreimageDigest } from './stable-expense-preimage';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseBRawProofSource } from './stable-expense-source';

type RawProofEnv = Env & { ISSUE348_ROUND_B_RAW_PROOF_ENABLED?: string };
type Selection = {
  roundId:string; fingerprint:string; jobId:string; operationToken:string; leaseToken:string; pauseDigest:string;
  grantDigest:string; externalFenceDigest:string; prepareToken:string; dispatchToken:string; requestDigest:string;
};
type Scope = {
  expense_id:string; source_revision:number; source_digest:string; pause_stamp:string; origin_notice_identity:string; notice_style_digest:string;
  notice_sheet_id:number; notice_sheet_name:string; daily_sheet_id:number; daily_sheet_name:string;
  raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string;
  ledger_target_row:number; ledger_before_rows:number; ledger_write_mode:'REPLACE'|'APPEND'; ledger_marker:string;
  ledger_reservation_marker:string; ledger_before_digest:string; ledger_payload_digest:string; grid_digest:string; request_body:string;
  ledger_state:'IN_FLIGHT'|'VERIFIED';
};
type Snapshot = { formula:unknown[][]; effective:unknown[][] };

const reconcile={outcome:'RECONCILE'} as const;
const recorded={outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'} as const;
const projection='EXPENSE_RAW';
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const scopePredicate=`p.spreadsheet_id=? AND p.proof_worker=? AND p.proof_reader=? AND p.expense_id=? AND p.trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
  AND p.raw_operation_token=? AND p.raw_lease_token=? AND p.pause_digest=? AND p.proof_grant_digest=? AND p.proof_fence=?
  AND p.ledger_prepare_token=? AND p.ledger_dispatch_token=? AND p.ledger_request_digest=?
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity)`;
const authority=`FROM serial_pilot_release_b_raw_proof_authority p WHERE ${scopePredicate}`;
const hash=(value:readonly unknown[])=>sha256Hex(new TextEncoder().encode(JSON.stringify(value)).buffer);

export function releaseBRawProofReaderDigest(email:string) {
  return hash(['MP348_RELEASE_B_RAW_PROOF_READER_V1',email]);
}

function originalRequest(scope:Scope,payload:string) {
  const sheetId=scope.raw_sheet_id,row=scope.ledger_target_row;
  return JSON.stringify({requests:[scope.ledger_write_mode==='APPEND'?ledgerCarrierAppendRequest(projection,sheetId,payload):{
    findReplace:{range:{sheetId,startRowIndex:row-1,endRowIndex:row,startColumnIndex:25,endColumnIndex:26},
      find:scope.ledger_reservation_marker,replacement:payload,matchCase:true,matchEntireCell:true,searchByRegex:false,includeFormulas:false},
  }]});
}

function restoreOriginalGrid(after:Snapshot,scope:Scope) {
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

async function readReceipt(db:D1Database,book:string,key:Selection) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,grantDigest,
    externalFenceDigest,prepareToken,dispatchToken,requestDigest}=key;
  const row=await db.prepare(`SELECT r.proof_digest,g.worker_version
    FROM serial_pilot_release_b_raw_proofs r
    JOIN serial_pilot_release_b_raw_ledger_retained d ON d.round_id=r.round_id AND d.ledger_prepare_token=r.prepare_token
      AND d.ledger_request_digest=r.request_digest AND d.ledger_state='VERIFIED'
    JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
      AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest AND s.started_at<=r.verified_at
    JOIN serial_pilot_release_b_raw_proof_grants g ON g.grant_digest=r.grant_digest AND g.round_id=r.round_id
      AND g.prepare_token=r.prepare_token AND g.dispatch_token=r.dispatch_token AND g.request_digest=r.request_digest
      AND g.owner_grant_digest=d.owner_grant_digest AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at
      AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
    JOIN stable_projection_writes j ON j.rowid=d.ledger_journal_rowid AND j.updated_at=r.verified_at
    JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=d.spreadsheet_id AND i.entity_type='EXPENSE'
      AND i.entity_id=d.expense_id AND i.projection='EXPENSE_RAW' AND i.sheet_id=d.raw_sheet_id AND i.sheet_name=d.raw_sheet_name
      AND i.source_version=d.source_version AND i.source_digest=d.source_digest AND i.preimage_width=26
      AND i.preimage_digest=r.preimage_digest AND i.created_at=r.verified_at
    WHERE d.spreadsheet_id=? AND d.round_id=? AND d.incident_fingerprint=? AND d.job_id=? AND d.raw_operation_token=?
      AND d.raw_lease_token=? AND d.pause_digest=? AND r.grant_digest=? AND g.external_fence_digest=?
      AND r.prepare_token=? AND r.dispatch_token=? AND r.request_digest=?
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity)`)
    .bind(book,roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,grantDigest,externalFenceDigest,
      prepareToken,dispatchToken,requestDigest).first<{proof_digest:string;worker_version:string}>();
  return row&&digest.test(row.proof_digest)&&pilotUuid.test(row.worker_version)
    ? {...recorded,proofDigest:row.proof_digest,verifiedByVersion:row.worker_version}
    : reconcile;
}

/** Read historical RAW proof from D1 without live observation authority. */
export async function readReleaseBRawProof(env:Env,selection:Selection,servedVersion:string) {
  const key={...selection};
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const {roundId,operationToken,leaseToken,prepareToken,dispatchToken,jobId,fingerprint,pauseDigest,
    grantDigest,externalFenceDigest,requestDigest}=key;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if (!book||!stable()||![roundId,operationToken,leaseToken,prepareToken,dispatchToken,servedVersion].every(value=>pilotUuid.test(value))||
      !isPilotJobId(jobId,false)||![fingerprint,pauseDigest,grantDigest,externalFenceDigest,requestDigest].every(value=>digest.test(value))) return reconcile;
  try {
    const receipt=await readReceipt(db,book,key);
    return stable()?receipt:reconcile;
  } catch {
    return reconcile;
  }
}

/** Verify an original RAW spend from independent provider readback. The
 * current read grant requires physical writer exclusion across the Sheets
 * calls. This capability cannot write Sheets or release the retained claim.
 */
export async function observeReleaseBRawProof(env:RawProofEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const {roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,grantDigest,
      externalFenceDigest,prepareToken,dispatchToken,requestDigest}=selection;
    const {DB:dbBinding,GOOGLE_SERVICE_ACCOUNT_EMAIL:email}=env;
    if (job.kind!=='SHEETS_SYNC'||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
        ![roundId,operationToken,leaseToken,prepareToken,dispatchToken,env.CF_VERSION_METADATA?.id??''].every(x=>pilotUuid.test(x))||
        !isPilotJobId(jobId,false)||![fingerprint,pauseDigest,grantDigest,externalFenceDigest,requestDigest].every(x=>digest.test(x))) return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if (!profile||env.ISSUE348_ROUND_B_RAW_PROOF_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if (!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.ISSUE348_ROUND_B_RAW_PROOF_ENABLED==='true';
    const [book,worker,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(dbBinding)};
    const db=sheets.DB;
    const reader=await releaseBRawProofReaderDigest(email);
    const pins=[book,worker,reader,entity,trace,...tabs,roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,
      grantDigest,externalFenceDigest,prepareToken,dispatchToken,requestDigest];
    const scope=await db.prepare(`SELECT p.* ${authority}`).bind(...pins).first<Scope>();
    if (!scope||!stable()||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;

    const readApplied=async (expected?:string)=>{
      const receipt=await readReceipt(db,String(book),{roundId,fingerprint,jobId,operationToken,leaseToken,pauseDigest,
        grantDigest,externalFenceDigest,prepareToken,dispatchToken,requestDigest});
      return receipt.outcome==='PROOF_RECORDED'&&(expected===undefined||receipt.proofDigest===expected)&&stable();
    };
    if (scope.ledger_state!=='IN_FLIGHT') return await readApplied()?recorded:reconcile;
    const target=resolveCarrierLedgerTarget(sheets,projection);
    if (target.sheetId!==scope.raw_sheet_id||target.sheet!==scope.raw_sheet_name) return reconcile;
    const coordinates:LedgerEvidenceCoordinates={sheetId:scope.raw_sheet_id,row:scope.ledger_target_row,
      beforeRows:scope.ledger_before_rows,projection,kind:'CONFIRM',mode:scope.ledger_write_mode};
    const rowCount=coordinates.beforeRows+(coordinates.mode==='APPEND'?1:0);
    const sourceKey={roundId,grantDigest,requestDigest,dispatchToken,worker:String(worker),reader,externalFenceDigest};
    const readSource=()=>readReleaseBRawProofSource(sheets,job,operationToken,sourceKey);
    const source=await readSource();
    if (!source||source.digest!==scope.source_digest||source.revision!==scope.source_revision||!stable()) return reconcile;
    const carrier:CarrierLedgerRow={projection,expenseId:scope.expense_id,itemId:'',confirmedVersion:1,status:'CONFIRMED',
      cancelVersion:null,cancelledAt:'',values:planStableExpenseProjections(source).raw,writeMarker:scope.ledger_marker};
    const payload=encodeLedgerCarrier(carrier),body=originalRequest(scope,payload);
    if (body!==scope.request_body||await hash(['MP348_B_RAW_LEDGER_POST_V1',book,roundId,operationToken,body])!==requestDigest) return reconcile;

    const budget=new ReviewRequestBudget(24,'invocation');
    const oauth=await createGoogleOAuthLease(sheets,budget,60000);
    const allow=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${authority} AND p.ledger_state='IN_FLIGHT'`)
      .bind(...pins).first<{ok:number}>())?.ok===1&&stable();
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
    const paused=async()=>await stableNoticeStyleFingerprint(sheets,scope.origin_notice_identity,'พักแก้ไฟล์',
      scope.pause_stamp,budget,true,scope.notice_sheet_id,allow,oauth,physical)===scope.notice_style_digest;
    if (!await paused()) return reconcile;
    const properties=await read(approved=>getSpreadsheetSheetProperties(sheets,approved));
    if (!physical.every(tab=>properties.filter(p=>p.sheetId===tab.sheetId||p.title===tab.title).length===1 &&
        properties.some(p=>p.sheetId===tab.sheetId&&p.title===tab.title&&(tab.rows===undefined||p.rowCount===tab.rows)&&
          (!tab.ledger||p.columnCount===26&&p.rowCount>=2&&p.rowCount<=5000)))) return reconcile;
    if (coordinates.mode==='APPEND') {
      const views=properties.filter(tab=>tab.title==='V52_EXPENSE_RAW_ALL');
      const legacy=properties.filter(tab=>tab.title===sheets.SHEET_EXPENSE_RAW);
      if (views.length!==1||legacy.length!==1||views[0]!.rowCount<legacy[0]!.rowCount+coordinates.beforeRows) return reconcile;
      for (const tab of [views[0]!,legacy[0]!]) physical.push({sheetId:tab.sheetId,title:tab.title,rows:tab.rowCount});
    }

    const after=await snapshot();
    if (!await matchesCommittedLedgerMutation(after,coordinates,payload,scope.ledger_before_digest,scope.ledger_payload_digest)||
        verifyCarrierLedgerSnapshot(after,rowCount,26,projection,carrier)!==coordinates.row) return reconcile;
    const postimage=after.formula[coordinates.row-1]!;
    if (coordinates.mode==='APPEND'&&Object.entries(ledgerCarrierAppendFormulas(projection))
        .some(([column,formula])=>postimage[Number(column)]!==formula)) return reconcile;
    const original=restoreOriginalGrid(after,scope);
    if (await hash(['MP348_B_RAW_GRID_V1',target.sheetId,coordinates.beforeRows,original.formula,original.effective])!==scope.grid_digest) return reconcile;
    await authenticateCarrierLedgerSnapshot(sheets,after,rowCount,projection,target.sheet,target.sheetId,
      {entityId:scope.expense_id,version:1,claim:operationToken,payload,kind:'CONFIRMED'});
    await verifyInstalledReportFormulas(sheets,properties,policy);
    const latest=await readSource();
    if (!latest||latest.revision!==source.revision||latest.digest!==source.digest||latest.fingerprint!==source.fingerprint||!stable()) return reconcile;
    const preimage=await stableExpensePreimageDigest(postimage,26);
    const proof=await hash(['MP348_RELEASE_B_RAW_PROOF_V1',book,roundId,grantDigest,externalFenceDigest,
      prepareToken,dispatchToken,requestDigest,source.revision,source.digest,scope.grid_digest,scope.ledger_before_digest,
      scope.ledger_payload_digest,scope.pause_stamp,scope.origin_notice_identity,scope.notice_style_digest,preimage]);
    const apply=db.prepare(`INSERT INTO serial_pilot_release_b_raw_proofs
      (round_id,grant_digest,prepare_token,dispatch_token,request_digest,preimage_digest,proof_digest,verified_at)
      SELECT p.round_id,p.proof_grant_digest,p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,?,?,${now}
      ${authority} AND p.ledger_state='IN_FLIGHT'`).bind(preimage,proof,...pins);
    if (JSON.stringify(await snapshot())!==JSON.stringify(after)||!await paused()||!stable()) return reconcile;
    oauth.tokenFor(sheets);
    try { await apply.run(); } catch { /* Only the exact applied receipt resolves an uncertain D1 reply. */ }
    return await readApplied(proof)?recorded:reconcile;
  } catch {
    return reconcile;
  }
}
