import type {Env,SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {authenticateCarrierLedgerSnapshot} from '../sheets/atomic-expense-ledger-auth';
import {decodeLedgerCarrier,encodeLedgerCarrier} from '../sheets/atomic-expense-ledger-template';
import {resolveCarrierLedgerTarget,verifyCarrierLedgerSnapshot} from '../sheets/atomic-expense-ledger-writer';
import {getSheetGridInfo,type ContinuousSheetsReadPolicy} from '../sheets/client';
import {continuousAdmissionIntegrity,continuousDailyCutoverIntegrity,continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import {matchesCommittedLedgerMutation} from '../sheets/continuous-ledger-write-evidence';
import {readContinuousReportHealth} from '../sheets/continuous-report-health';
import {batchGetExactSheetValues} from '../sheets/exact-range-read';
import {stableExpensePreimageStatement} from '../sheets/stable-expense-preimage';
import {planStableExpenseProjections} from '../sheets/stable-expense-projection-plan';
import type {StableExpenseSource} from '../sheets/stable-expense-source';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';

const deployedMain='4b6039e596d75a031b8fa48605700d5f520ff24d';
export type NormalDailyEvidence={book:string;claim:string;job_id:string;trace_id:string;entity_id:string;version:number;
 revision:number;identity:string;sheet_id:number;sheet_name:string;source_digest:string;operation_token:string;width:number};
export type NormalRawTimeoutEvidence=NormalDailyEvidence&{notice_stamp:string;notice_identity:string;raw_sheet_id:number;
 raw_sheet_name:string;target_row:number;before_rows:number;marker:string;before_digest:string;payload_digest:string};

// Select the original DAILY incident only after its release and the matching
// normal RAW reservation. The selector also serves as the finalization CAS.
export const normalRawTimeoutEvidenceSql=`WITH candidate AS (
 SELECT c.spreadsheet_id book,c.operation_token claim,j.job_id,j.trace_id,j.entity_key entity_id,j.entity_version version,
  revision.revision,p.sheet_id,p.sheet_name,p.source_digest,p.operation_token,img.preimage_width width,
  c.notice_stamp,c.notice_identity,w.sheet_id raw_sheet_id,w.sheet_name raw_sheet_name,w.target_row,w.before_rows,w.marker,w.before_digest,w.payload_digest,
  json_array(c.spreadsheet_id,c.operation_token,c.created_at,c.updated_at,c.notice_stamp,c.notice_identity,j.job_id,j.trace_id,j.entity_key,
   j.entity_version,j.attempt_count,j.updated_at,e.updated_at,p.sheet_id,p.sheet_name,p.source_digest,p.operation_token,img.preimage_digest,
   w.sheet_id,w.sheet_name,w.write_mode,w.target_row,w.before_rows,w.marker,w.before_digest,w.payload_digest,w.created_at,m.marker,rel.id) identity
 FROM stable_workbook_claims c
 JOIN stable_projection_writes raw ON raw.spreadsheet_id=c.spreadsheet_id AND raw.operation_token=c.operation_token
  AND raw.entity_type='EXPENSE' AND raw.projection='EXPENSE_RAW' AND raw.state='IN_FLIGHT' AND raw.source_version=1
 JOIN continuous_ledger_write_evidence w ON w.spreadsheet_id=raw.spreadsheet_id AND w.entity_id=raw.entity_id AND w.projection=raw.projection
  AND w.operation_token=raw.operation_token AND w.source_version=raw.source_version AND w.sheet_id=raw.sheet_id AND w.sheet_name=raw.sheet_name
  AND w.operation_kind='CONFIRM' AND w.write_mode='REPLACE' AND w.target_row BETWEEN 2 AND w.before_rows AND w.before_rows BETWEEN 2 AND 5000
 JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=raw.spreadsheet_id AND m.entity_id=raw.entity_id AND m.sheet_id=raw.sheet_id
  AND m.source_version=raw.source_version AND m.operation_token=c.operation_token AND m.marker GLOB 'MPL1_EMPTY_*'
 JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_key=raw.entity_id AND j.entity_version=1 AND j.status='REVIEW'
  AND j.last_error='STABLE_SYNC_REVIEW' AND j.attempt_count=2 AND j.lease_token IS NULL AND j.lease_until IS NULL
  AND j.updated_at>=c.updated_at AND (julianday(j.updated_at)-julianday(c.updated_at))*86400<2
 JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status='CONFIRMED'
 JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=c.spreadsheet_id AND cut.state='ACTIVE' AND cut.raw_sheet_id=raw.sheet_id AND cut.raw_sheet_name=raw.sheet_name
 JOIN continuous_daily_post_cutover_expenses o ON o.spreadsheet_id=cut.spreadsheet_id AND o.expense_id=e.expense_id
 JOIN stable_projection_writes p ON p.spreadsheet_id=c.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=e.expense_id
  AND p.projection='DAILY' AND p.state='VERIFIED' AND p.source_version=e.version AND p.source_digest=raw.source_digest
  AND p.sheet_id=cut.continuous_sheet_id AND p.sheet_name=cut.continuous_sheet_name AND p.updated_at<c.created_at
 JOIN stable_expense_projection_preimages img ON img.spreadsheet_id=p.spreadsheet_id AND img.entity_type=p.entity_type
  AND img.entity_id=p.entity_id AND img.projection=p.projection AND img.sheet_id=p.sheet_id AND img.sheet_name=p.sheet_name
  AND img.source_version=p.source_version AND img.source_digest=p.source_digest AND img.preimage_width BETWEEN 29 AND 100
 JOIN admin_audit rel ON rel.entity_key=e.expense_id AND rel.action='ISSUE296_PRE_DISPATCH_DAILY_RELEASE'
  AND rel.id='issue296:historical-daily:pre-dispatch:'||rel.reason||':release' AND rel.created_at<c.created_at
 CROSS JOIN stable_source_revision revision
 WHERE c.spreadsheet_id=? AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='TIMEOUT'
  AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL AND w.created_at BETWEEN c.created_at AND c.updated_at
  AND revision.singleton=1 AND (SELECT count(*) FROM stable_workbook_claims)=1
  AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=c.operation_token)
  AND NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs x WHERE x.entity_type='EXPENSE' AND x.entity_key=e.expense_id AND x.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.status='OPEN' AND f.job_key='EXPENSE:'||e.expense_id||':1')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.spreadsheet_id=c.spreadsheet_id AND x.entity_type='EXPENSE'
   AND (x.entity_id=e.expense_id OR instr(x.entity_id,e.expense_id||'|')=1) AND x.projection NOT IN ('DAILY','EXPENSE_RAW'))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.state<>'VERIFIED' AND
    NOT(x.spreadsheet_id=raw.spreadsheet_id AND x.entity_type=raw.entity_type AND x.entity_id=raw.entity_id AND x.projection=raw.projection AND x.operation_token=raw.operation_token))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages x WHERE x.spreadsheet_id=raw.spreadsheet_id AND x.entity_type=raw.entity_type
    AND x.entity_id=raw.entity_id AND x.projection='EXPENSE_RAW')
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes x WHERE x.spreadsheet_id=c.spreadsheet_id AND
    (x.entity_id=e.expense_id OR instr(x.entity_id,e.expense_id||'|')=1))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index x WHERE x.entity_key=e.expense_id OR instr(x.entity_key,e.expense_id||'|')=1)
  AND NOT EXISTS(SELECT 1 FROM expense_document_items x WHERE x.expense_id=e.expense_id)
  AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
    ('issue296_historical_daily_audit_no_update','issue296_historical_daily_audit_no_delete','issue296_historical_daily_audit_no_replace',
     'stable_expense_preimage_verified_source','stable_expense_preimage_no_update','stable_expense_preimage_no_delete','stable_expense_preimage_no_replace',
     'continuous_ledger_evidence_source','continuous_ledger_evidence_no_update','continuous_ledger_evidence_no_delete','continuous_ledger_evidence_no_replace'))=11
  AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity} AND ${continuousAdmissionIntegrity}
)`;

export function normalRawTimeoutFingerprint(e:NormalRawTimeoutEvidence):Promise<string>{
 return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP296_NORMAL_RAW_TIMEOUT_V1',deployedMain,e.identity])).buffer);
}

const quote=(sheet:string)=>`'${sheet.replaceAll("'","''")}'`;

export async function proveNormalRawTimeout(env:Env,e:NormalRawTimeoutEvidence,job:SheetsSyncJob,source:StableExpenseSource,
 policy:ContinuousSheetsReadPolicy):Promise<D1PreparedStatement|null>{
 const target=resolveCarrierLedgerTarget(env,'EXPENSE_RAW'),record=planStableExpenseProjections(source);
 if(target.sheet!==e.raw_sheet_name||target.sheetId!==e.raw_sheet_id||record.details.length!==0)return null;
 const readPolicy={...policy,postWriteRead:true as const};
 const grid=await getSheetGridInfo(env,target.sheet,readPolicy);
 if(grid.sheetId!==target.sheetId||grid.rowCount!==e.before_rows||grid.columnCount!==26)return null;
 const range=`${quote(target.sheet)}!A1:Z${grid.rowCount}`;
 const take=async()=>{
  const [formula]=await batchGetExactSheetValues(env,[range],'FORMULA',readPolicy);
  const [effective]=await batchGetExactSheetValues(env,[range],'EFFECTIVE',readPolicy);
  if(!formula||!effective||JSON.stringify(await getSheetGridInfo(env,target.sheet,readPolicy))!==JSON.stringify(grid))throw Error('NORMAL_RAW_GRID_CHANGED');
  return {formula,effective};
 };
 const snapshot=await take(),row=snapshot.formula[e.target_row-1],payload=row?.[25],actual=decodeLedgerCarrier(payload);
 const expected=encodeLedgerCarrier({projection:'EXPENSE_RAW',expenseId:job.entityKey,itemId:'',confirmedVersion:job.entityVersion,
  status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values:record.raw,writeMarker:e.marker});
 if(!row||!actual||payload!==expected||!await matchesCommittedLedgerMutation(snapshot,{sheetId:target.sheetId,row:e.target_row,
   beforeRows:e.before_rows,projection:'EXPENSE_RAW',kind:'CONFIRM',mode:'REPLACE'},expected,e.before_digest,e.payload_digest)||
   verifyCarrierLedgerSnapshot(snapshot,grid.rowCount,26,'EXPENSE_RAW',actual)!==e.target_row)return null;
 await authenticateCarrierLedgerSnapshot(env,snapshot,grid.rowCount,'EXPENSE_RAW',target.sheet,target.sheetId,
  {entityId:job.entityKey,version:job.entityVersion,claim:e.claim,payload:expected,kind:'CONFIRMED'});
 if(await readContinuousReportHealth(env,{expenseId:e.entity_id,transactionDate:record.record.transactionDate,
   amountSatang:Number(source.expense.amount_satang),wallet:record.record.sourceWallet,category:record.record.category,itemIds:[]},undefined,
   {...readPolicy,exactRanges:true})!=='OK'||JSON.stringify(await take())!==JSON.stringify(snapshot))return null;
 return stableExpensePreimageStatement(env,{book:e.book,entity:e.entity_id,projection:'EXPENSE_RAW',sheetId:target.sheetId,
  sheetName:target.sheet,version:job.entityVersion,sourceDigest:e.source_digest,row,width:26});
}
