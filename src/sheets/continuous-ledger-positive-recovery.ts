import {reviewedJobState,reviewedClaimState,type NormalNoticeAuthority} from './normal-notice-authority';
import type {Env,SheetsSyncJob} from '../types';
import type {ContinuousSheetsReadPolicy} from './client';
import {withProviderReadAuthority} from './approved-sheet-read';
import {batchGetSheetEffectiveSerialValues,batchGetSheetFormulaValues,continuousSheetsReadPolicy,getSheetGridInfo} from './client';
import {columnName} from './daily-expense';
import {assertContinuousDailyActivated} from './continuous-daily-route';
import {continuousAdmissionIntegrity,continuousDailyCutoverIntegrity,continuousReportCutoverIntegrity} from './continuous-daily-cutover';
import {stableSourceIntegrity} from './stable-source-cutover';
import {readReviewedLedgerExpenseSource} from './stable-expense-source';
import {readCancelledExpenseSource} from './cancelled-expense-source';
import {planStableExpenseProjections} from './stable-expense-projection-plan';
import {stableExpensePreimageStatement} from './stable-expense-preimage';
import {reviewedNoticeMatches,type ReviewedNoticeMode} from './continuous-reviewed-notice';
import {readContinuousReportHealth} from './continuous-report-health';
import {matchesCommittedLedgerMutation,type LedgerEvidenceCoordinates} from './continuous-ledger-write-evidence';
import {decodeLedgerCarrier,encodeLedgerCarrier,type CarrierLedger,type CarrierLedgerRow} from './atomic-expense-ledger-template';
import {resolveCarrierLedgerTarget,verifyCarrierLedgerSnapshot} from './atomic-expense-ledger-writer';
import {authenticateCarrierLedgerSnapshot} from './atomic-expense-ledger-auth';

type Evidence={sheet_id:number;sheet_name:string;source_version:number;operation_token:string;cancel_source_fingerprint:string|null;marker:string;target_row:number;before_rows:number;write_mode:'REPLACE'|'APPEND';before_digest:string;payload_digest:string;confirmed_version:number;source_digest:string;projection_state:string;cancel_state:string|null;cancel_previous_version:number|null;cancel_preimage_digest:string|null;expense_status:string;expense_version:number;expense_updated_at:string;revision:number;notice_stamp:string;notice_identity:string};
export interface ScopedLedgerProof {
 kind?:'CONFIRM'|'CANCEL';
 sourceRevision:number;
 authorize:()=>Promise<boolean>;
 paused:()=>Promise<boolean>;
 guards:()=>D1PreparedStatement[];
 receipt:()=>D1PreparedStatement[];
}
const integrity="(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND ((tbl_name='continuous_ledger_write_evidence' AND name IN ('continuous_ledger_evidence_source','continuous_ledger_evidence_no_update','continuous_ledger_evidence_no_delete','continuous_ledger_evidence_no_replace')) OR (tbl_name='stable_expense_projection_preimages' AND name IN ('stable_expense_preimage_verified_source','stable_expense_preimage_no_update','stable_expense_preimage_no_delete','stable_expense_preimage_no_replace')) OR (tbl_name='stable_expense_cancellation_writes' AND name IN ('stable_expense_cancel_preimage_required','stable_expense_cancel_no_delete','stable_expense_cancel_no_replace','stable_expense_cancel_transition')) OR (tbl_name='atomic_daily_marker_reservations' AND name IN ('atomic_daily_marker_no_delete','atomic_daily_marker_no_update','atomic_daily_marker_no_replace'))))=15";

/** Proves one confirmed or cancelled helper-ledger mutation from its unique
 * marker, immutable pre-dispatch digest and exact full-grid readback. This
 * only changes the exact journal to VERIFIED; job, claim and epoch remain
 * fenced. It never resends a missing or uncertain provider request. */
export async function verifyReviewedLedgerProjection(env:Env,job:SheetsSyncJob,operationToken:string,projection:CarrierLedger,kind:'CONFIRM'|'CANCEL',itemId?:string,noticeMode:ReviewedNoticeMode='PAUSED',policy:ContinuousSheetsReadPolicy=continuousSheetsReadPolicy,authority:NormalNoticeAuthority='REVIEW',scoped?:ScopedLedgerProof):Promise<boolean>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const scope=()=>JSON.stringify([env.GOOGLE_SPREADSHEET_ID,env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,env.STABLE_PHASE1_ENABLED,env.STABLE_CANCELLATION_PREIMAGE_ENABLED,env.STABLE_RECOVERY_GATE_ENABLED,env.CONTINUOUS_DAILY_ENABLED,env.CONTINUOUS_DAILY_SHEET,env.CONTINUOUS_DAILY_SHEET_ID,env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_RAW_SHEET_ID,env.CONTINUOUS_DETAIL_SHEET,env.CONTINUOUS_DETAIL_SHEET_ID,env.SHEET_EXPENSE_DAILY,env.SHEET_EXPENSE_RAW,env.SHEET_PURCHASE_DETAILS,env.APP_ENV,env.RUNTIME_MODE]);
 const initial=scope(),stable=()=>env.DB===db&&scope()===initial;
 if(scoped&&(env.APP_ENV!=='uat'||env.RUNTIME_MODE!=='shadow'||kind!==(scoped.kind??'CANCEL')||noticeMode!=='PAUSED'||authority!=='REVIEW'||
   !Number.isSafeInteger(scoped.sourceRevision)||!policy.oauthLease||!policy.authorizeRead||!policy.authorizeOnceWithOAuthLease||
   !await scoped.authorize()||!stable()))throw Error('LEDGER_POSITIVE_SCOPE');
 const paused=async(evidence:Evidence)=>scoped
   ?stable()&&await scoped.authorize()&&await scoped.paused()&&stable()
   :reviewedNoticeMatches(env,operationToken,evidence.notice_stamp,evidence.notice_identity,noticeMode,policy,authority);
 if(!book||!operationToken||job.kind!=='SHEETS_SYNC'||job.entityType!=='EXPENSE'||!/^exp_[A-Za-z0-9_-]{1,128}$/.test(job.entityKey)||!Number.isSafeInteger(job.entityVersion)||job.entityVersion<1||!['EXPENSE_RAW','DETAIL'].includes(projection)||!['CONFIRM','CANCEL'].includes(kind)||projection==='DETAIL'&&!/^item_[A-Za-z0-9_-]{1,128}$/.test(itemId||'')||projection==='EXPENSE_RAW'&&itemId!==undefined||env.STABLE_RECOVERY_GATE_ENABLED!=='true'||env.STABLE_CANCELLATION_PREIMAGE_ENABLED!=='true')return false;
 const daily=await assertContinuousDailyActivated(env);if(!daily||!stable())return false;
 const target=resolveCarrierLedgerTarget(env,projection),entity=projection==='DETAIL'?`${job.entityKey}|${itemId}`:job.entityKey;
 const evidence=await db.prepare(`SELECT w.sheet_id,w.sheet_name,w.source_version,w.operation_token,w.cancel_source_fingerprint,w.marker,w.target_row,w.before_rows,w.write_mode,w.before_digest,w.payload_digest,p.source_version confirmed_version,p.source_digest,p.state projection_state,cancel.state cancel_state,cancel.previous_version cancel_previous_version,cancel.preimage_digest cancel_preimage_digest,e.status expense_status,e.version expense_version,e.updated_at expense_updated_at,revision.revision,claim.notice_stamp,claim.notice_identity
  FROM continuous_ledger_write_evidence w JOIN stable_projection_writes p ON p.spreadsheet_id=w.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=w.entity_id AND p.projection=w.projection AND p.sheet_id=w.sheet_id AND p.sheet_name=w.sheet_name
  LEFT JOIN stable_expense_cancellation_writes cancel ON cancel.spreadsheet_id=p.spreadsheet_id AND cancel.entity_type=p.entity_type AND cancel.entity_id=p.entity_id AND cancel.projection=p.projection
  JOIN expense_events e ON e.expense_id=? CROSS JOIN stable_source_revision revision
  JOIN stable_workbook_claims claim ON claim.spreadsheet_id=w.spreadsheet_id AND claim.operation_token=w.operation_token AND ${reviewedClaimState('claim',authority)}
  JOIN stable_recovery_epochs epoch ON epoch.spreadsheet_id=w.spreadsheet_id AND epoch.target_type='EXPENSE' AND epoch.target_key=e.expense_id AND epoch.target_version=e.version AND epoch.state IN ('ARMED','REVIEW')
  JOIN stable_recovery_operations op ON op.epoch_id=epoch.epoch_id AND op.operation_token=w.operation_token AND op.state='ADMITTED'
  JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version AND ${reviewedJobState('j',authority)}
  WHERE revision.singleton=1 AND w.spreadsheet_id=? AND w.entity_id=? AND w.projection=? AND w.operation_kind=? AND w.source_version=? AND w.operation_token=? AND e.version=w.source_version
  AND ((w.operation_kind='CONFIRM' AND p.state IN ('IN_FLIGHT','VERIFIED') AND p.source_version=e.version AND p.operation_token=w.operation_token AND cancel.entity_id IS NULL AND e.status='CONFIRMED') OR (w.operation_kind='CANCEL' AND p.state='VERIFIED' AND p.source_version=e.version-1 AND cancel.state IN ('IN_FLIGHT','VERIFIED') AND cancel.previous_version=p.source_version AND cancel.cancellation_version=e.version AND cancel.operation_token=w.operation_token AND e.status='CANCELLED'))
  AND ${integrity} AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity} AND ${continuousAdmissionIntegrity}
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes other WHERE other.spreadsheet_id=w.spreadsheet_id AND other.entity_type='EXPENSE' AND (other.entity_id=e.expense_id OR substr(other.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|') AND other.state<>'VERIFIED' AND NOT(w.operation_kind='CONFIRM' AND other.entity_id=w.entity_id AND other.projection=w.projection AND other.operation_token=w.operation_token))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes other WHERE other.spreadsheet_id=w.spreadsheet_id AND other.entity_type='EXPENSE' AND (other.entity_id=e.expense_id OR substr(other.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|') AND other.state<>'VERIFIED' AND NOT(w.operation_kind='CANCEL' AND other.entity_id=w.entity_id AND other.projection=w.projection AND other.operation_token=w.operation_token))`).bind(job.entityKey,book,entity,projection,kind,job.entityVersion,operationToken).first<Evidence>();
 if(scoped&&(!evidence||evidence.revision!==scoped.sourceRevision||(kind==='CANCEL'?evidence.cancel_state!=='IN_FLIGHT':!['IN_FLIGHT','VERIFIED'].includes(evidence.projection_state))))throw Error('LEDGER_POSITIVE_SCOPE');
 if(!evidence||evidence.sheet_id!==target.sheetId||evidence.sheet_name!==target.sheet||!evidence.notice_stamp||!evidence.notice_identity||!Number.isSafeInteger(evidence.revision)||!stable())return false;
 const source=kind==='CONFIRM'?await readReviewedLedgerExpenseSource(env,job,operationToken,projection,entity,authority):null;
 if(kind==='CONFIRM'&&(!source||source.digest!==evidence.source_digest||source.revision!==evidence.revision)||!stable())return false;
 const cancelledSource=kind==='CANCEL'?await readCancelledExpenseSource(env,job,operationToken,undefined,authority):null;
 if(kind==='CANCEL'&&(!cancelledSource||cancelledSource.digest!==evidence.cancel_source_fingerprint||cancelledSource.revision!==evidence.revision)||!stable())return false;
 if(scoped&&!await paused(evidence))throw Error('LEDGER_POSITIVE_SCOPE');
 const read=<T>(operation:(approved:ContinuousSheetsReadPolicy)=>Promise<T>)=>withProviderReadAuthority(env,policy,operation);
 const readGrid=()=>read(approved=>getSheetGridInfo(env,target.sheet,approved));
 const grid=await readGrid(),coordinates:LedgerEvidenceCoordinates={sheetId:target.sheetId,row:evidence.target_row,beforeRows:evidence.before_rows,projection,kind,mode:evidence.write_mode};
 if(grid.sheetId!==target.sheetId||grid.columnCount!==26||grid.rowCount!==evidence.before_rows+(evidence.write_mode==='APPEND'?1:0)||!stable())return false;
 const range=`'${target.sheet.replace(/'/g,"''")}'!A1:${columnName(grid.columnCount)}${grid.rowCount}`;
 const take=async()=>{const a=await readGrid(),f=await read(approved=>batchGetSheetFormulaValues(env,[range],approved)),e=await read(approved=>batchGetSheetEffectiveSerialValues(env,[range],approved)),b=await readGrid();if(!stable()||JSON.stringify(a)!==JSON.stringify(grid)||JSON.stringify(b)!==JSON.stringify(grid)||f.length!==1||e.length!==1)throw Error('LEDGER_POSITIVE_READ_UNVERIFIED');return{formula:f[0]!,effective:e[0]!};};
 const snapshot=await take(),payload=snapshot.formula[evidence.target_row-1]?.[25],actual=decodeLedgerCarrier(payload);
 if(typeof payload!=='string'||!actual||actual.projection!==projection||actual.expenseId!==job.entityKey||actual.itemId!==(itemId||'')||actual.confirmedVersion!==evidence.confirmed_version||kind==='CONFIRM'&&(actual.status!=='CONFIRMED'||actual.writeMarker!==evidence.marker)||kind==='CANCEL'&&(actual.status!=='CANCELLED'||actual.cancelMarker!==evidence.marker||actual.cancelVersion!==job.entityVersion||actual.cancelledAt!==evidence.expense_updated_at))return false;
 if(source){const planned=planStableExpenseProjections(source),item=projection==='DETAIL'?planned.details.find(x=>x.itemId===itemId):undefined;if(projection==='DETAIL'&&!item)return false;const expected:CarrierLedgerRow={projection,expenseId:job.entityKey,itemId:itemId||'',confirmedVersion:job.entityVersion,status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values:projection==='DETAIL'?item!.values:planned.raw,writeMarker:evidence.marker};if(encodeLedgerCarrier(expected)!==payload)return false;}
 if(!await paused(evidence)||!await matchesCommittedLedgerMutation(snapshot,coordinates,payload,evidence.before_digest,evidence.payload_digest)||verifyCarrierLedgerSnapshot(snapshot,grid.rowCount,26,projection,actual)!==evidence.target_row)return false;
 await authenticateCarrierLedgerSnapshot(env,snapshot,grid.rowCount,projection,target.sheet,target.sheetId,{entityId:entity,version:job.entityVersion,claim:operationToken,payload,kind:kind==='CONFIRM'?'CONFIRMED':'CANCELLED'});
 if(await readContinuousReportHealth(env,undefined,undefined,policy)!=='OK')return false;
 const latest=kind==='CONFIRM'?await readReviewedLedgerExpenseSource(env,job,operationToken,projection,entity,authority):null;
 if(kind==='CONFIRM'&&(!latest||!source||latest.digest!==source.digest||latest.revision!==source.revision||latest.fingerprint!==source.fingerprint)||JSON.stringify(await take())!==JSON.stringify(snapshot)||!await paused(evidence)||!stable())return false;
 const guard=`${integrity} AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity} AND ${continuousAdmissionIntegrity} AND EXISTS(SELECT 1 FROM stable_source_revision revision WHERE revision.singleton=1 AND revision.revision=?) AND EXISTS(SELECT 1 FROM expense_events e JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version WHERE e.expense_id=? AND e.version=? AND e.status=? AND e.updated_at IS ? AND ${reviewedJobState('j',authority)}) AND EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN stable_recovery_epochs epoch ON epoch.spreadsheet_id=c.spreadsheet_id JOIN stable_recovery_operations op ON op.epoch_id=epoch.epoch_id AND op.operation_token=c.operation_token WHERE c.spreadsheet_id=? AND c.operation_token=? AND ${reviewedClaimState('c',authority)} AND c.notice_stamp=? AND c.notice_identity=? AND epoch.state IN ('ARMED','REVIEW') AND epoch.target_type='EXPENSE' AND epoch.target_key=? AND epoch.target_version=? AND op.state='ADMITTED') AND EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.spreadsheet_id=? AND w.entity_id=? AND w.projection=? AND w.operation_kind=? AND w.source_version=? AND w.operation_token=? AND w.cancel_source_fingerprint IS ? AND w.marker=? AND w.before_digest=? AND w.payload_digest=?) AND NOT EXISTS(SELECT 1 FROM stable_projection_writes other WHERE other.spreadsheet_id=? AND other.entity_type='EXPENSE' AND (other.entity_id=? OR substr(other.entity_id,1,length(?)+1)=?||'|') AND other.state<>'VERIFIED' AND NOT(?='CONFIRM' AND other.entity_id=? AND other.projection=? AND other.operation_token=?)) AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes other WHERE other.spreadsheet_id=? AND other.entity_type='EXPENSE' AND (other.entity_id=? OR substr(other.entity_id,1,length(?)+1)=?||'|') AND other.state<>'VERIFIED' AND NOT(?='CANCEL' AND other.entity_id=? AND other.projection=? AND other.operation_token=?))`;
 const changed=()=>db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok");
 const args=[evidence.revision,job.entityKey,job.entityVersion,kind==='CONFIRM'?'CONFIRMED':'CANCELLED',evidence.expense_updated_at,book,operationToken,evidence.notice_stamp,evidence.notice_identity,job.entityKey,job.entityVersion,book,entity,projection,kind,job.entityVersion,operationToken,evidence.cancel_source_fingerprint,evidence.marker,evidence.before_digest,evidence.payload_digest,book,job.entityKey,job.entityKey,job.entityKey,kind,entity,projection,operationToken,book,job.entityKey,job.entityKey,job.entityKey,kind,entity,projection,operationToken];
 if(kind==='CONFIRM'&&evidence.projection_state==='VERIFIED'||kind==='CANCEL'&&evidence.cancel_state==='VERIFIED'){
  const exact=kind==='CONFIRM'
   ?`EXISTS(SELECT 1 FROM stable_projection_writes p JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type AND i.entity_id=p.entity_id AND i.projection=p.projection AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name AND i.source_version=p.source_version AND i.source_digest=p.source_digest WHERE p.spreadsheet_id=? AND p.entity_type='EXPENSE' AND p.entity_id=? AND p.projection=? AND p.sheet_id=? AND p.sheet_name=? AND p.source_version=? AND p.source_digest=? AND p.operation_token=? AND p.state='VERIFIED' AND i.preimage_width=26)`
   :`EXISTS(SELECT 1 FROM stable_expense_cancellation_writes c WHERE c.spreadsheet_id=? AND c.entity_type='EXPENSE' AND c.entity_id=? AND c.projection=? AND c.cancellation_version=? AND c.previous_version=? AND c.preimage_digest=? AND c.operation_token=? AND c.state='VERIFIED')`;
  const exactArgs=kind==='CONFIRM'?[book,entity,projection,target.sheetId,target.sheet,job.entityVersion,evidence.source_digest,operationToken]:[book,entity,projection,job.entityVersion,evidence.cancel_previous_version,evidence.cancel_preimage_digest,operationToken];
  if(scoped){
   if(!await scoped.authorize()||!stable())throw Error('LEDGER_POSITIVE_SCOPE');
   const statements=[...scoped.guards(),
    db.prepare(`SELECT CASE WHEN ${guard} AND ${exact} THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...args,...exactArgs),
    ...scoped.receipt()];
   const results=await db.batch(statements);
   return stable()&&results.length===statements.length&&results.every(row=>row.success===true);
  }
  const retained=await db.prepare(`SELECT 1 AS ok WHERE ${guard} AND ${exact}`).bind(...args,...exactArgs).first<{ok:number}>();
  return stable()&&retained?.ok===1;
 }
 if(kind==='CONFIRM'){
  const preimage=await stableExpensePreimageStatement(env,{book,entity,projection,sheetId:target.sheetId,sheetName:target.sheet,version:job.entityVersion,sourceDigest:evidence.source_digest,row:snapshot.formula[evidence.target_row-1]??[],width:26});if(!preimage||!stable())return false;
  const verify=db.prepare(`UPDATE stable_projection_writes SET state='VERIFIED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection=? AND sheet_id=? AND sheet_name=? AND source_version=? AND source_digest=? AND operation_token=? AND state='IN_FLIGHT' AND ${guard}`).bind(book,entity,projection,target.sheetId,target.sheet,job.entityVersion,evidence.source_digest,operationToken,...args);
  if(scoped&&(!await scoped.authorize()||!stable()))throw Error('LEDGER_POSITIVE_SCOPE');
  const guards=scoped?.guards()??[];
  const statements=[...guards,verify,...scoped?[changed()]:[],preimage,changed(),...(scoped?.receipt()??[])];
  const results=await db.batch(statements);
  if(!stable()||results.length!==statements.length||results.some(r=>r.success!==true)||
    Number(results[guards.length]?.meta?.changes)!==1||Number(results[guards.length+(scoped?2:1)]?.meta?.changes)!==1)
   throw Error('LEDGER_POSITIVE_VERIFY_UNCERTAIN');
 }else{
  const verify=db.prepare(`UPDATE stable_expense_cancellation_writes SET state='VERIFIED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection=? AND cancellation_version=? AND previous_version=? AND preimage_digest=? AND operation_token=? AND state='IN_FLIGHT' AND ${guard}`).bind(book,entity,projection,job.entityVersion,evidence.cancel_previous_version,evidence.cancel_preimage_digest,operationToken,...args);
  if(scoped){
   if(!await scoped.authorize()||!stable())throw Error('LEDGER_POSITIVE_SCOPE');
   const guards=scoped.guards(),receipt=scoped.receipt();
   const statements=[...guards,verify,db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok"),...receipt];
   const results=await db.batch(statements);
   if(!stable()||results.length!==statements.length||results.some(row=>row.success!==true)||Number(results[guards.length]?.meta?.changes)!==1)
    throw Error('LEDGER_POSITIVE_VERIFY_UNCERTAIN');
  }else{
   const result=await verify.run();
   if(!stable()||result.success!==true||Number(result.meta?.changes)!==1)throw Error('LEDGER_POSITIVE_VERIFY_UNCERTAIN');
  }
 }
 return true;
}
