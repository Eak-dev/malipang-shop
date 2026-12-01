import {normalNoticeHandoffEnabled,finishVerifiedNormalStage} from './continuous-normal-notice-handoff';
import {continuousSheetsReadPolicy,type ContinuousSheetsReadPolicy} from './client';
import {withProviderReadAuthority} from './approved-sheet-read';
import type {ScopedCancellationDispatch} from './scoped-cancellation-dispatch';
import type {Env,SheetsSyncJob} from '../types';
import {batchGetSheetEffectiveSerialValues,batchGetSheetFormulaValues,batchUpdateSpreadsheetWithReply,getSheetGridInfo,getSpreadsheetSheetProperties} from './client';
import {columnName} from './daily-expense';
import {stableSourceIntegrity} from './stable-source-cutover';
import {stableWorkbookClaimOwned} from './stable-workbook-claim';
import {decodeLedgerCarrier,planLedgerCarrierCancellation,type CarrierLedger} from './atomic-expense-ledger-template';
import {resolveCarrierLedgerTarget,verifyCarrierLedgerSnapshot} from './atomic-expense-ledger-writer';
import {authenticateCarrierLedgerSnapshot} from './atomic-expense-ledger-auth';
import {continuousDailyCutoverIntegrity,continuousAdmissionIntegrity} from './continuous-daily-cutover';
import {assertContinuousDailyActivated} from './continuous-daily-route';
import {ledgerBeforeDigest,ledgerPayloadDigest} from './continuous-ledger-write-evidence';
import {readCancelledExpenseSource} from './cancelled-expense-source';
import {decodeAtomicDailyPayload} from './atomic-daily-template';
import {readPublicationAccountingEvidence,type PublicationAccountingTarget} from './publication-accounting-evidence';
import {encodePublicationCarrier} from './continuous-publication-template';
import {readContinuousReportHealth} from './continuous-report-health';
import {capturePublicationBatchSnapshot,publicationSnapshotRange,type PublicationBatchSnapshot} from './publication-batch-snapshot';
import {planPublicationSnapshot} from './publication-snapshot-plan';
import {ReviewRequestBudget} from './review-request-budget';

type Snapshot={formula:unknown[][];effective:unknown[][]};
type Previous={revision:number;preimage_digest:string;preimage_width:number;previous_version:number;source_digest:string;cancelled_at:string};
const blank=(v:unknown)=>v===undefined||v===null||v==='';
const same=(a:unknown,b:unknown)=>blank(a)&&blank(b)||a===b;
async function digest(row:unknown[],width:number):Promise<string>{if(row.length>width||row.some(v=>v!==undefined&&v!==null&&typeof v!=='string'&&typeof v!=='boolean'&&!(typeof v==='number'&&Number.isFinite(v))))throw Error('LEDGER_CANCEL_PREIMAGE');const bytes=new TextEncoder().encode(JSON.stringify(Array.from({length:width},(_,i)=>blank(row[i])?null:row[i])));return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');}

/** Gated building block, NEW carrier helper rows only. Requires separately
 * proven provider settlement and external writer exclusion. Legacy rows,
 * version gaps and existing cancellation intents hold for reconciliation. */
export async function cancelCarrierLedgerUnderClaim(env:Env,job:SheetsSyncJob,lease:string,claim:string,projection:CarrierLedger,itemId?:string,publication?:PublicationAccountingTarget,budget?:ReviewRequestBudget,scoped?:ScopedCancellationDispatch):Promise<void>{
 if(scoped&&(env.APP_ENV!=='uat'||env.RUNTIME_MODE!=='shadow'||env.STABLE_SHEETS_PACING_ENABLED!=='true'||
   job.entityVersion!==2||publication||normalNoticeHandoffEnabled(env)||!(budget instanceof ReviewRequestBudget)||
   scoped.policy.budget!==budget||!scoped.policy.oauthLease||!scoped.policy.authorizeRead||scoped.policy.authorizeOnceWithOAuthLease!==true))
  throw Error('LEDGER_CANCEL_UAT_SCOPE');
 if(!await assertContinuousDailyActivated(env))throw Error('LEDGER_CANCEL_DISABLED');
 const {sheet,sheetId}=resolveCarrierLedgerTarget(env,projection),db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,identity=JSON.stringify([job.kind,job.entityType,job.entityKey,job.entityVersion]);
 const scope=()=>JSON.stringify([env.GOOGLE_SPREADSHEET_ID,env.GOOGLE_SERVICE_ACCOUNT_EMAIL,env.GOOGLE_PRIVATE_KEY_BASE64,env.STABLE_PHASE1_ENABLED,env.CONTINUOUS_DAILY_ENABLED,env.CONTINUOUS_DAILY_SHEET,env.CONTINUOUS_DAILY_SHEET_ID,env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_RAW_SHEET_ID,env.CONTINUOUS_DETAIL_SHEET,env.CONTINUOUS_DETAIL_SHEET_ID,env.SHEET_EXPENSE_DAILY,env.SHEET_EXPENSE_RAW,env.SHEET_PURCHASE_DETAILS,env.APP_ENV,env.RUNTIME_MODE]);const initial=scope();
 if(!book||!lease||!claim||job.kind!=='SHEETS_SYNC'||job.entityType!=='EXPENSE'||!/^exp_[A-Za-z0-9_-]{1,128}$/.test(job.entityKey)||!Number.isSafeInteger(job.entityVersion)||job.entityVersion<2||(projection==='DETAIL'&&!/^item_[A-Za-z0-9_-]{1,128}$/.test(itemId||'')))throw Error('LEDGER_CANCEL_INVALID');
 const pubIdentity=publication?JSON.stringify(publication):undefined,policy:ContinuousSheetsReadPolicy=scoped?.policy??(publication?{kind:'continuous-expense',budget:budget!}:continuousSheetsReadPolicy);
 let publicationValue:string|undefined;
 if(publication){if(!(budget instanceof ReviewRequestBudget)||env.STABLE_SHEETS_PACING_ENABLED!=='true')throw Error('LEDGER_CANCEL_PUBLICATION_BUDGET');publicationValue=encodePublicationCarrier(publication.expected);if(publication.expected.expenseId!==job.entityKey||publication.expected.version!==job.entityVersion||publication.expected.state!=='REVOKED'||[sheet,env.CONTINUOUS_DAILY_SHEET,env.CONTINUOUS_RAW_SHEET,env.CONTINUOUS_DETAIL_SHEET,env.SHEET_EXPENSE_DAILY,env.SHEET_EXPENSE_RAW,env.SHEET_PURCHASE_DETAILS||'รายละเอียดการซื้อ','V52_EXPENSE_RAW_ALL','V52_PURCHASE_DETAIL_ALL','97_EXPENSE_CLEAN'].includes(publication.sheet)||publication.sheetId===sheetId||String(publication.sheetId)===env.CONTINUOUS_DAILY_SHEET_ID||String(publication.sheetId)===env.CONTINUOUS_RAW_SHEET_ID||String(publication.sheetId)===env.CONTINUOUS_DETAIL_SHEET_ID)throw Error('LEDGER_CANCEL_PUBLICATION_TARGET');}
 const stable=()=>env.DB===db&&scope()===initial&&identity===JSON.stringify([job.kind,job.entityType,job.entityKey,job.entityVersion])&&(!publication||JSON.stringify(publication)===pubIdentity),entity=projection==='DETAIL'?`${job.entityKey}|${itemId}`:job.entityKey;
 const integrity="(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND ((tbl_name='stable_expense_projection_preimages' AND name IN ('stable_expense_preimage_verified_source','stable_expense_preimage_no_update','stable_expense_preimage_no_delete','stable_expense_preimage_no_replace')) OR (tbl_name='stable_expense_cancellation_writes' AND name IN ('stable_expense_cancel_preimage_required','stable_expense_cancel_no_delete','stable_expense_cancel_no_replace','stable_expense_cancel_transition')) OR (tbl_name='atomic_daily_marker_reservations' AND name IN ('atomic_daily_marker_no_update','atomic_daily_marker_no_delete','atomic_daily_marker_no_replace')) OR (tbl_name='continuous_report_cutover_attempts' AND name IN ('continuous_report_attempt_insert','continuous_report_attempt_transition','continuous_report_attempt_no_delete','continuous_report_attempt_no_replace')) OR (tbl_name='continuous_ledger_write_evidence' AND name IN ('continuous_ledger_evidence_source','continuous_ledger_evidence_no_update','continuous_ledger_evidence_no_delete','continuous_ledger_evidence_no_replace'))))=19";
 const guard=`${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousAdmissionIntegrity} AND ${integrity} AND EXISTS(SELECT 1 FROM stable_source_revision r WHERE r.singleton=1 AND r.revision=?) AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=? AND c.operation_token=? AND c.state='HELD') AND EXISTS(SELECT 1 FROM expense_events e JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version WHERE e.expense_id=? AND e.version=? AND e.status='CANCELLED' AND e.updated_at=? AND j.status='PROCESSING' AND j.lease_token=? AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')) AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.spreadsheet_id=? AND p.entity_type='EXPENSE' AND (p.entity_id=? OR substr(p.entity_id,1,length(?)+1)=?||'|') AND p.state<>'VERIFIED') AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes c WHERE c.spreadsheet_id=? AND c.entity_type='EXPENSE' AND (c.entity_id=? OR substr(c.entity_id,1,length(?)+1)=?||'|') AND c.state<>'VERIFIED' AND NOT(c.entity_id=? AND c.projection=? AND c.cancellation_version=? AND c.operation_token=?)) AND EXISTS(SELECT 1 FROM continuous_daily_cutovers c WHERE c.spreadsheet_id=? AND c.state='ACTIVE' AND c.continuous_sheet_name=? AND c.continuous_sheet_id=? AND EXISTS(SELECT 1 FROM expense_events target WHERE target.expense_id=? AND (EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses post WHERE post.spreadsheet_id=c.spreadsheet_id AND post.expense_id=target.expense_id) OR EXISTS(SELECT 1 FROM continuous_daily_source_admissions a JOIN stable_projection_writes prior ON prior.spreadsheet_id=a.spreadsheet_id AND prior.entity_type='EXPENSE' AND prior.entity_id=a.expense_id AND prior.projection='DAILY' AND prior.state='VERIFIED' AND prior.source_version=a.source_version AND prior.source_digest=a.source_digest WHERE a.spreadsheet_id=c.spreadsheet_id AND a.expense_id=target.expense_id AND a.source_version=target.version-1))) AND c.raw_sheet_id=? AND c.raw_sheet_name=? AND c.detail_sheet_id=? AND c.detail_sheet_name=? AND (SELECT count(*) FROM continuous_report_cutover_attempts a WHERE a.spreadsheet_id=c.spreadsheet_id AND a.stage IN ('DAILY_J','REPORTS','VIEWS') AND a.state='VERIFIED')=3)`;
 const previous=await db.prepare(`SELECT r.revision,p.source_version previous_version,p.source_digest,i.preimage_width,i.preimage_digest,e.updated_at cancelled_at FROM stable_projection_writes p JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type AND i.entity_id=p.entity_id AND i.projection=p.projection JOIN expense_events e ON e.expense_id=? CROSS JOIN stable_source_revision r WHERE r.singleton=1 AND p.spreadsheet_id=? AND p.entity_type='EXPENSE' AND p.entity_id=? AND p.projection=? AND p.state='VERIFIED' AND p.sheet_id=? AND p.sheet_name=? AND p.source_version=? AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name AND i.source_version=p.source_version AND i.source_digest=p.source_digest AND EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.sheet_id AND m.entity_id=p.entity_id AND m.source_version=p.source_version AND m.operation_token=p.operation_token)`).bind(job.entityKey,book,entity,projection,sheetId,sheet,job.entityVersion-1).first<Previous>();
 if(!previous||!Number.isSafeInteger(previous.revision)||previous.previous_version!==job.entityVersion-1||previous.preimage_width!==26||!/^[0-9a-f]{64}$/.test(previous.preimage_digest)||!stable())throw Error('LEDGER_CANCEL_PREIMAGE');
 const cancelledSource=await readCancelledExpenseSource(env,job,claim,lease);
 if(!cancelledSource||cancelledSource.revision!==previous.revision||publication&&publication.sourceDigest!==cancelledSource.digest||!stable())throw Error('LEDGER_CANCEL_SOURCE');
 const publicationGuard=publication?` AND EXISTS(SELECT 1 FROM continuous_publication_markers p JOIN continuous_publication_intents i ON i.transition_id=p.transition_id AND i.spreadsheet_id=p.spreadsheet_id AND i.entity_id=p.entity_id AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name AND i.row_number=p.row_number AND i.source_version=p.version AND i.after_value=p.marker AND i.kind='REVOKE' AND i.state='VERIFIED' WHERE p.spreadsheet_id=? AND p.entity_id=? AND p.sheet_id=? AND p.sheet_name=? AND p.row_number=? AND p.version=? AND p.state='REVOKED' AND p.marker=? AND i.source_digest=?) AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents pending WHERE pending.spreadsheet_id=? AND pending.entity_id=? AND pending.state IN ('IN_FLIGHT','REVIEW')) AND EXISTS(SELECT 1 FROM stable_expense_cancellation_writes daily WHERE daily.spreadsheet_id=? AND daily.entity_type='EXPENSE' AND daily.entity_id=? AND daily.projection='DAILY' AND daily.cancellation_version=? AND daily.previous_version=? AND daily.state='VERIFIED')`:'';
 const guarded=guard+publicationGuard,args:unknown[]=[previous.revision,book,claim,job.entityKey,job.entityVersion,previous.cancelled_at,lease,book,job.entityKey,job.entityKey,job.entityKey,book,job.entityKey,job.entityKey,job.entityKey,entity,projection,job.entityVersion,claim,book,env.CONTINUOUS_DAILY_SHEET,Number(env.CONTINUOUS_DAILY_SHEET_ID),job.entityKey,Number(env.CONTINUOUS_RAW_SHEET_ID),env.CONTINUOUS_RAW_SHEET,Number(env.CONTINUOUS_DETAIL_SHEET_ID),env.CONTINUOUS_DETAIL_SHEET];
 if(publication)args.push(book,job.entityKey,publication.sheetId,publication.sheet,publication.row,job.entityVersion,publicationValue,cancelledSource.digest,book,job.entityKey,book,job.entityKey,job.entityVersion,job.entityVersion-1);
 const sourceValid=async(intent?:D1PreparedStatement)=>{
  const source=db.prepare(`SELECT 1 AS ok WHERE ${guarded}`).bind(...args);
  if(scoped)return stable()&&await scoped.authorize(source,...(intent?[intent]:[]))&&stable();
  const ok=await source.first<{ok:number}>();
  return stable()&&ok?.ok===1&&await stableWorkbookClaimOwned(env,claim,publication?budget:undefined)&&stable();
 };
 if(!await sourceValid())throw Error('LEDGER_CANCEL_SOURCE');
 const prior=await db.prepare("SELECT state FROM stable_expense_cancellation_writes WHERE spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection=?").bind(book,entity,projection).all();if(prior.success!==true||!Array.isArray(prior.results)||prior.results.length)throw Error('LEDGER_CANCEL_PRIOR_REVIEW');
 const read=<T>(readPolicy:ContinuousSheetsReadPolicy,operation:(approved:ContinuousSheetsReadPolicy)=>Promise<T>)=>
  withProviderReadAuthority(env,readPolicy,operation);
 const readGrid=(readPolicy:ContinuousSheetsReadPolicy)=>read(readPolicy,approved=>getSheetGridInfo(env,sheet,approved));
 const allSheets=publication?await getSpreadsheetSheetProperties(env,policy):undefined,selected=allSheets?.filter(x=>x.title===sheet),grid=publication?(selected?.length===1?{sheetId:selected[0]!.sheetId,rowCount:selected[0]!.rowCount,columnCount:selected[0]!.columnCount}:null):await readGrid(policy);if(!grid||!stable()||grid.sheetId!==sheetId||grid.rowCount<2||grid.rowCount>5000||grid.columnCount!==26)throw Error('LEDGER_CANCEL_GRID');
 const range=`'${sheet.replace(/'/g,"''")}'!A1:${columnName(grid.columnCount)}${grid.rowCount}`;
 const specs=publication?await planPublicationSnapshot(env,allSheets!,{sheetId:publication.sheetId,sheetName:publication.sheet,rows:publication.rows}):undefined;
 const snapshot=async(readPolicy:ContinuousSheetsReadPolicy=policy):Promise<{ledger:Snapshot;batch?:PublicationBatchSnapshot}>=>{if(publication){const batch=await capturePublicationBatchSnapshot(env,specs!,budget!);if(!stable())throw Error('LEDGER_CANCEL_READ');return{batch,ledger:{formula:publicationSnapshotRange(batch,sheetId,1,grid.rowCount,1,26,'FORMULA'),effective:publicationSnapshotRange(batch,sheetId,1,grid.rowCount,1,26,'EFFECTIVE')}};}const a=await readGrid(readPolicy),f=await read(readPolicy,approved=>batchGetSheetFormulaValues(env,[range],approved)),
 e=await read(readPolicy,approved=>batchGetSheetEffectiveSerialValues(env,[range],approved)),b=await readGrid(readPolicy);if(!stable()||JSON.stringify(a)!==JSON.stringify(grid)||JSON.stringify(b)!==JSON.stringify(grid)||f.length!==1||e.length!==1||f[0]!.length>grid.rowCount||e[0]!.length>grid.rowCount||[...f[0]!,...e[0]!].some(r=>!Array.isArray(r)||r.length>26))throw Error('LEDGER_CANCEL_READ');return{ledger:{formula:f[0]!,effective:e[0]!}};};
 const verifyPublication=async(batch?:PublicationBatchSnapshot)=>{
  if(!publication)return true;if(!batch)return false;
  const evidence=await readPublicationAccountingEvidence(env,publication,policy,batch),daily=batch.metadata.find(s=>s.title===env.CONTINUOUS_DAILY_SHEET);if(!daily||evidence.markers.get(job.entityKey)?.state!=='REVOKED'||evidence.markers.get(job.entityKey)?.version!==job.entityVersion)return false;
  const f=publicationSnapshotRange(batch,daily.sheetId,1,daily.rowCount,1,daily.columnCount,'FORMULA'),e=publicationSnapshotRange(batch,daily.sheetId,1,daily.rowCount,1,daily.columnCount,'EFFECTIVE'),matches=f.flatMap((r,i)=>decodeAtomicDailyPayload(r[24])?.expenseId===job.entityKey?[i]:[]);
  if(matches.length||e.some(r=>r[23]===`MALIPANG_EXPENSE:${job.entityKey}`))return false;
  return await readContinuousReportHealth(env,{expenseId:job.entityKey,absent:true,absentFromViews:true},{dailySheet:env.CONTINUOUS_DAILY_SHEET!},policy,batch)==='OK';
 };
 const first=await snapshot(),before=first.ledger,beforeBatch=first.batch;if(!await verifyPublication(beforeBatch))throw Error('LEDGER_CANCEL_PUBLICATION_UNVERIFIED');
 const matches=before.formula.flatMap((r,i)=>{const c=decodeLedgerCarrier(r[25]);return c&&c.projection===projection&&c.expenseId===job.entityKey&&(projection==='EXPENSE_RAW'||c.itemId===itemId)?[i]:[]});if(matches.length!==1)throw Error('LEDGER_CANCEL_IDENTITY');
 const index=matches[0]!,f=before.formula[index]??[],original=f[25],carrier=decodeLedgerCarrier(original);
 // RAW R is owner-editable addback. Our carrier writer requires it blank at
 // creation, and its VERIFIED preimage records that blank. Normalize only R
 // back to blank for the historical digest, then preserve its current input
 // and effective value exactly across the conditional cancellation.
 const originalRow=f.slice();if(projection==='EXPENSE_RAW')originalRow[17]=null;
 if(!carrier||carrier.status!=='CONFIRMED'||await digest(originalRow,26)!==previous.preimage_digest||verifyCarrierLedgerSnapshot(before,grid.rowCount,26,projection,carrier)!==index+1||!await sourceValid())throw Error('LEDGER_CANCEL_PREIMAGE');
 await authenticateCarrierLedgerSnapshot(env,before,grid.rowCount,projection,sheet,sheetId);
 const cancelMarker=`LXC_${crypto.randomUUID().replaceAll('-','').toLowerCase()}`,change=planLedgerCarrierCancellation({sheetId,row:index+1,projection,expenseId:job.entityKey,itemId:projection==='DETAIL'?itemId!:'',confirmedVersion:previous.previous_version,cancelVersion:job.entityVersion,cancelledAt:previous.cancelled_at,original,cancelMarker});
 const coordinates={sheetId,row:index+1,beforeRows:grid.rowCount,projection,kind:'CANCEL' as const,mode:'REPLACE' as const},beforeDigest=await ledgerBeforeDigest(before,coordinates),payloadDigest=await ledgerPayloadDigest(change.replacement,'CANCEL');
 let heldMutation=false,heldPost=false;
 if(publication||scoped){heldMutation=budget!.reserveMutation();if(!heldMutation)throw Error('LEDGER_CANCEL_PUBLICATION_BUDGET');if(budget!.remaining<28||!budget!.reservePost(12)){budget!.releaseMutation();heldMutation=false;throw Error('LEDGER_CANCEL_PUBLICATION_BUDGET');}heldPost=true;}
 try{
 const scopeGuards=scoped?[...scoped.guards(),...(scoped.reserve?.()??[])]:[];
 if(scoped&&(scopeGuards.length===0||!await scoped.paused()||!stable()))throw Error('LEDGER_CANCEL_UAT_SCOPE');
 const transaction=await db.batch([...scopeGuards,
  db.prepare(`INSERT INTO stable_expense_cancellation_writes(spreadsheet_id,entity_type,entity_id,projection,cancellation_version,previous_version,preimage_digest,operation_token,state,created_at,updated_at) SELECT ?,'EXPENSE',?,?,?,?,?,?, 'IN_FLIGHT',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE ${guarded} AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes c WHERE c.spreadsheet_id=? AND c.entity_type='EXPENSE' AND c.entity_id=? AND c.projection=?)`).bind(book,entity,projection,job.entityVersion,previous.previous_version,previous.preimage_digest,claim,...args,book,entity,projection),
  db.prepare(`INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,source_version,operation_token,cancel_source_revision,cancel_source_fingerprint,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at) SELECT ?,?,?,'CANCEL',?,?,?,?,?,?,?,?,?,'REPLACE',?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE changes()=1 AND ${guarded}`).bind(book,entity,projection,sheetId,sheet,job.entityVersion,claim,cancelledSource.revision,cancelledSource.digest,cancelMarker,index+1,grid.rowCount,beforeDigest,payloadDigest,...args),
  db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok")
 ]);
 const reserved=transaction.slice(scopeGuards.length);
 if(transaction.length!==scopeGuards.length+3||transaction.slice(0,scopeGuards.length).some(r=>r.success!==true)||reserved.length!==3||reserved.some(x=>x.success!==true)||Number(reserved[0]!.meta?.changes)!==1||Number(reserved[1]!.meta?.changes)!==1||!stable())throw Error('LEDGER_CANCEL_RESERVATION_UNCERTAIN');
 const intent=()=>db.prepare(`SELECT 1 AS ok FROM stable_expense_cancellation_writes w
   JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=w.spreadsheet_id AND e.entity_id=w.entity_id
     AND e.projection=w.projection AND e.operation_token=w.operation_token AND e.source_version=w.cancellation_version AND e.operation_kind='CANCEL'
   WHERE w.spreadsheet_id=? AND w.entity_type='EXPENSE' AND w.entity_id=? AND w.projection=? AND w.state='IN_FLIGHT'
     AND w.operation_token=? AND w.cancellation_version=? AND w.previous_version=? AND w.preimage_digest=?
     AND e.sheet_id=? AND e.sheet_name=? AND e.cancel_source_revision=? AND e.cancel_source_fingerprint=?
     AND e.marker=? AND e.target_row=? AND e.before_rows=? AND e.write_mode='REPLACE' AND e.before_digest=? AND e.payload_digest=?`)
   .bind(book,entity,projection,claim,job.entityVersion,previous.previous_version,previous.preimage_digest,sheetId,sheet,
     cancelledSource.revision,cancelledSource.digest,cancelMarker,index+1,grid.rowCount,beforeDigest,payloadDigest);
 const reply=await batchUpdateSpreadsheetWithReply(env,[change.request],async()=>{if(!await sourceValid())throw Error('LEDGER_CANCEL_PRE_DISPATCH_CHANGED');const current=await snapshot();if(publication&&JSON.stringify(current.batch)!==JSON.stringify(beforeBatch)||JSON.stringify(current.ledger)!==JSON.stringify(before)||!await verifyPublication(current.batch)||scoped&&!await scoped.paused()||
  !await sourceValid(scoped?intent():undefined)||publication&&budget!.postReserved!==12)throw Error('LEDGER_CANCEL_PRE_DISPATCH_CHANGED');},
  publication||scoped?budget:undefined,scoped?.policy.oauthLease);
 if(heldPost){budget!.releasePost();heldPost=false;}
 const replies=reply&&typeof reply==='object'?(reply as {replies?:Array<{findReplace?:{valuesChanged?:unknown;occurrencesChanged?:unknown;formulasChanged?:unknown}}>}).replies:undefined,updated=replies?.[0]?.findReplace;
 if(!Array.isArray(replies)||replies.length!==1||!updated||updated.valuesChanged!==1||updated.occurrencesChanged!==1||Number(updated.formulasChanged??0)!==0)throw Error('LEDGER_CANCEL_OUTCOME_UNKNOWN');
 if(scoped){
  if(!await scoped.paused()||!await sourceValid(intent())||!stable())throw Error('LEDGER_CANCEL_OUTCOME_UNKNOWN');
  await scoped.accepted();
  return;
 }
 // Only the post-ACK RAW readback gets a longer read deadline; never resend the POST.
 const postReadPolicy:ContinuousSheetsReadPolicy=projection==='EXPENSE_RAW'&&!publication?{...policy,postWriteRead:true}:policy;
 const afterCapture=await snapshot(postReadPolicy),after=afterCapture.ledger,cancelled=decodeLedgerCarrier(change.replacement);if(!cancelled||!await verifyPublication(afterCapture.batch))throw Error('LEDGER_CANCEL_READBACK_UNCERTAIN');
 for(let i=0;i<grid.rowCount;i++)for(let c=0;c<26;c++){if(i===index&&c===25)continue;if(!same(before.formula[i]?.[c],after.formula[i]?.[c]))throw Error('LEDGER_CANCEL_READBACK_UNCERTAIN');if(i===index&&(c===(projection==='DETAIL'?16:7)||(projection==='DETAIL'&&c===19)))continue;if(!same(before.effective[i]?.[c],after.effective[i]?.[c]))throw Error('LEDGER_CANCEL_READBACK_UNCERTAIN');}
 if(verifyCarrierLedgerSnapshot(after,grid.rowCount,26,projection,cancelled)!==index+1)throw Error('LEDGER_CANCEL_READBACK_UNCERTAIN');
 await authenticateCarrierLedgerSnapshot(env,after,grid.rowCount,projection,sheet,sheetId,{entityId:entity,version:job.entityVersion,claim,payload:change.replacement,kind:'CANCELLED'});if(!await sourceValid())throw Error('LEDGER_CANCEL_READBACK_UNCERTAIN');
 const verifiedStatement=db.prepare(`UPDATE stable_expense_cancellation_writes SET state='VERIFIED',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection=? AND cancellation_version=? AND previous_version=? AND preimage_digest=? AND operation_token=? AND state='IN_FLIGHT' AND ${guarded}`).bind(book,entity,projection,job.entityVersion,previous.previous_version,previous.preimage_digest,claim,...args);
 if(normalNoticeHandoffEnabled(env)){await finishVerifiedNormalStage(env,[verifiedStatement],{job,claim,entity,projection,kind:'CANCEL'},lease,cancelledSource.revision);return;}
 const verified=await verifiedStatement.run();
 if(verified.success!==true||Number(verified.meta?.changes)!==1||!stable())throw Error('LEDGER_CANCEL_VERIFY_UNCERTAIN');
 }finally{if(heldMutation)budget!.releaseMutation();if(heldPost)budget!.releasePost();}
}
