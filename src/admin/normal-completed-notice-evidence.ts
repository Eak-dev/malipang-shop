import type {Env,SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {getSheetGridInfo} from '../sheets/client';
import {indexCarrierLedgerSnapshot,nextCarrierLedgerRow,resolveCarrierLedgerTarget,verifyCarrierLedgerSnapshot} from '../sheets/atomic-expense-ledger-writer';
import {authenticateCarrierLedgerSnapshot} from '../sheets/atomic-expense-ledger-auth';
import {encodeLedgerCarrier,type CarrierLedgerRow} from '../sheets/atomic-expense-ledger-template';
import {continuousDailyCutoverIntegrity,continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import {ledgerPayloadDigest} from '../sheets/continuous-ledger-write-evidence';
import {readContinuousReportHealth} from '../sheets/continuous-report-health';
import {batchGetExactSheetValues,type EvidenceRangeReadPolicy} from '../sheets/exact-range-read';
import {stableExpensePreimageDigest} from '../sheets/stable-expense-preimage';
import {planStableExpenseProjections} from '../sheets/stable-expense-projection-plan';
import {verifyStableExpenseProjections} from '../sheets/stable-expense-final-check';
import {readHistoricalExpenseItemIds,type StableExpenseSource} from '../sheets/stable-expense-source';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import type {NormalDailyEvidence} from './normal-raw-timeout-evidence';

type NormalRetainedNoticeEvidence=NormalDailyEvidence&{
 notice_stamp:string;notice_identity:string;
 verified_raw_sheet_id:number;verified_raw_sheet_name:string;verified_raw_token:string;
};
export type NormalCompletedNoticeEvidence=NormalRetainedNoticeEvidence&{completed_at:string};
export type NormalDetailPreflightEvidence=NormalRetainedNoticeEvidence&{
 raw_preimage_digest:string;unwritten_detail_sheet_id:number;unwritten_detail_sheet_name:string;
 raw_write_marker:string;raw_payload_digest:string;
};
export const detailPreflightReason='LEDGER_CARRIER_SOURCE';
const expectedDetailCount=10;

// The normal FINAL path records COMPLETED before closing the notice. Wait
// beyond the 15-minute Queue invocation and 180-second Sheets processing
// limits, with margin. Require prior VERIFIED projections and one completion.
function retainedNoticeEvidenceSql(beforeDetail:boolean):string{
 const jobStatus=beforeDetail?'REVIEW':'COMPLETED';
 const claimState=beforeDetail?"c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='"+detailPreflightReason+"'":
  "c.state='HELD' AND c.phase IS NULL AND c.review_reason IS NULL";
 const jobError=beforeDetail?"j.last_error='STABLE_SYNC_REVIEW' AND (julianday(j.updated_at)-julianday(c.updated_at))*86400 BETWEEN 0 AND 5":
  'j.last_error IS NULL';
 const beforeDetailGuard=beforeDetail?`
  AND (SELECT count(*) FROM expense_document_items x WHERE x.expense_id=e.expense_id)=${expectedDetailCount}
  AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='continuous_ledger_write_evidence'
   AND name IN ('continuous_ledger_evidence_source','continuous_ledger_evidence_no_update',
    'continuous_ledger_evidence_no_delete','continuous_ledger_evidence_no_replace'))=4
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations x WHERE x.operation_token=c.operation_token OR instr(x.entity_id,e.expense_id||'|')=1)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.operation_token=c.operation_token OR instr(x.entity_id,e.expense_id||'|')=1)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages x WHERE x.entity_type='EXPENSE' AND instr(x.entity_id,e.expense_id||'|')=1)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents x WHERE x.spreadsheet_id=c.spreadsheet_id AND x.entity_id=e.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_activation)`:'';
 return `WITH candidate AS (
 SELECT c.spreadsheet_id book,c.operation_token claim,j.job_id,j.trace_id,j.entity_key entity_id,j.entity_version version,
  rev.revision,d.sheet_id,d.sheet_name,d.source_digest,d.operation_token,di.preimage_width width,c.notice_stamp,c.notice_identity,
  ${beforeDetail?`ri.preimage_digest raw_preimage_digest,rw.marker raw_write_marker,rw.payload_digest raw_payload_digest,
   cut.detail_sheet_id unwritten_detail_sheet_id,cut.detail_sheet_name unwritten_detail_sheet_name`:'j.updated_at completed_at'},
  r.sheet_id verified_raw_sheet_id,r.sheet_name verified_raw_sheet_name,r.operation_token verified_raw_token,
  json_array(c.spreadsheet_id,c.operation_token,c.created_at,c.updated_at,c.notice_stamp,c.notice_identity,
   j.job_id,j.trace_id,j.entity_key,j.entity_version,j.attempt_count,j.updated_at,pace.last_admission_ms,
   d.source_digest,d.sheet_id,d.sheet_name,d.operation_token,dm.marker,di.preimage_digest,
   r.sheet_id,r.sheet_name,r.operation_token,rm.marker,ri.preimage_digest${beforeDetail?',rw.marker,rw.payload_digest,cut.detail_sheet_id,cut.detail_sheet_name':''}) identity
 FROM stable_workbook_claims c
 JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=c.spreadsheet_id
  AND abs(pace.last_admission_ms-round((julianday(c.created_at)-2440587.5)*86400000))<=2000
 JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_version=1 AND j.status='${jobStatus}' AND j.attempt_count=3
  AND j.updated_at>=c.updated_at AND (julianday(j.updated_at)-julianday(c.created_at))*86400 BETWEEN 10 AND 120
  AND ${jobError} AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
 JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status='CONFIRMED'
 JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=c.spreadsheet_id AND cut.state='ACTIVE'
 JOIN continuous_daily_post_cutover_expenses o ON o.spreadsheet_id=c.spreadsheet_id AND o.expense_id=e.expense_id
 JOIN stable_projection_writes d ON d.spreadsheet_id=c.spreadsheet_id AND d.entity_type='EXPENSE' AND d.entity_id=e.expense_id
  AND d.projection='DAILY' AND d.state='VERIFIED' AND d.source_version=1
  AND d.sheet_id=cut.continuous_sheet_id AND d.sheet_name=cut.continuous_sheet_name AND d.updated_at<c.created_at
 JOIN stable_expense_projection_preimages di ON di.spreadsheet_id=d.spreadsheet_id AND di.entity_type=d.entity_type
  AND di.entity_id=d.entity_id AND di.projection=d.projection AND di.sheet_id=d.sheet_id AND di.sheet_name=d.sheet_name
  AND di.source_version=1 AND di.source_digest=d.source_digest AND di.preimage_width BETWEEN 29 AND 100
 JOIN atomic_daily_marker_reservations dm ON dm.spreadsheet_id=d.spreadsheet_id AND dm.entity_id=d.entity_id
  AND dm.sheet_id=d.sheet_id AND dm.source_version=1 AND dm.operation_token=d.operation_token AND dm.marker GLOB 'INSERT_*'
 JOIN stable_projection_writes r ON r.spreadsheet_id=c.spreadsheet_id AND r.entity_type='EXPENSE' AND r.entity_id=e.expense_id
  AND r.projection='EXPENSE_RAW' AND r.state='VERIFIED' AND r.source_version=1 AND r.source_digest=d.source_digest
  AND r.sheet_id=cut.raw_sheet_id AND r.sheet_name=cut.raw_sheet_name AND r.updated_at<c.created_at
 JOIN stable_expense_projection_preimages ri ON ri.spreadsheet_id=r.spreadsheet_id AND ri.entity_type=r.entity_type
  AND ri.entity_id=r.entity_id AND ri.projection=r.projection AND ri.sheet_id=r.sheet_id AND ri.sheet_name=r.sheet_name
  AND ri.source_version=1 AND ri.source_digest=r.source_digest AND ri.preimage_width=26
 JOIN atomic_daily_marker_reservations rm ON rm.spreadsheet_id=r.spreadsheet_id AND rm.entity_id=r.entity_id
  AND rm.sheet_id=r.sheet_id AND rm.source_version=1 AND rm.operation_token=r.operation_token
 ${beforeDetail?`JOIN continuous_ledger_write_evidence rw ON rw.spreadsheet_id=r.spreadsheet_id
  AND rw.entity_id=r.entity_id AND rw.projection='EXPENSE_RAW' AND rw.operation_kind='CONFIRM'
  AND rw.operation_token=r.operation_token AND rw.source_version=r.source_version AND rw.sheet_id=r.sheet_id AND rw.sheet_name=r.sheet_name`:''}
 CROSS JOIN stable_source_revision rev
 WHERE c.spreadsheet_id=? AND ${claimState}
  AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL AND rev.singleton=1
  AND julianday(c.created_at)<=julianday('now','-20 minutes') AND (SELECT count(*) FROM stable_workbook_claims)=1
  AND NOT EXISTS(SELECT 1 FROM sync_jobs x WHERE x.status='PROCESSING' OR
   (x.job_id<>j.job_id AND x.status='${jobStatus}' AND x.updated_at>=c.created_at AND
    (julianday(x.updated_at)-julianday(c.created_at))*86400<=120))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs x WHERE x.entity_type='EXPENSE' AND x.entity_key=e.expense_id AND x.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND instr(f.job_key,'EXPENSE:'||e.expense_id||':')=1)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=c.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs WHERE operation_token=c.operation_token)
  AND NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.state<>'VERIFIED' OR x.operation_token=c.operation_token OR
   (x.spreadsheet_id=c.spreadsheet_id AND x.entity_type='EXPENSE' AND
    (instr(x.entity_id,e.expense_id||'|')=1 OR (x.entity_id=e.expense_id AND x.projection NOT IN ('DAILY','EXPENSE_RAW')))))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes x WHERE x.spreadsheet_id=c.spreadsheet_id
   AND (x.entity_id=e.expense_id OR instr(x.entity_id,e.expense_id||'|')=1))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index x WHERE x.entity_key=e.expense_id OR instr(x.entity_key,e.expense_id||'|')=1)
  AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
   ('issue296_historical_daily_audit_no_update','issue296_historical_daily_audit_no_delete','issue296_historical_daily_audit_no_replace',
    'stable_expense_preimage_verified_source','stable_expense_preimage_no_update','stable_expense_preimage_no_delete','stable_expense_preimage_no_replace'))=7
  AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity}
  ${beforeDetailGuard}
)`;
}

export const normalCompletedNoticeEvidenceSql=retainedNoticeEvidenceSql(false);
export const normalDetailPreflightEvidenceSql=retainedNoticeEvidenceSql(true);

export function normalDetailPreflightFingerprint(e:NormalDetailPreflightEvidence):Promise<string>{
 return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP296_NORMAL_DETAIL_PREFLIGHT_V1',e.identity])).buffer);
}

export async function proveNormalDetailPreflightLedgers(env:Env,e:NormalDetailPreflightEvidence,job:SheetsSyncJob,
 source:StableExpenseSource,itemIds:string[],policy:EvidenceRangeReadPolicy):Promise<boolean>{
 if(source.revision!==e.revision)return false;
 const target=resolveCarrierLedgerTarget(env,'EXPENSE_RAW'),detail=resolveCarrierLedgerTarget(env,'DETAIL');
 if(target.sheet!==e.verified_raw_sheet_name||target.sheetId!==e.verified_raw_sheet_id||
    detail.sheet!==e.unwritten_detail_sheet_name||detail.sheetId!==e.unwritten_detail_sheet_id||
    target.sheet===detail.sheet||target.sheetId===detail.sheetId)return false;
 const plan=planStableExpenseProjections(source);
 if(plan.details.length!==expectedDetailCount)return false;
 const sheets=[target,detail];
 const readGrids=()=>Promise.all(sheets.map(s=>getSheetGridInfo(env,s.sheet,policy)));
 const grids=await readGrids();
 if(grids.some((grid,i)=>grid.sheetId!==sheets[i]!.sheetId||grid.columnCount!==26||grid.rowCount<2||grid.rowCount>5000))return false;
 const ranges=sheets.map((s,i)=>`'${s.sheet.replaceAll("'","''")}'!A1:Z${grids[i]!.rowCount}`);
 const [formula,detailFormula]=await batchGetExactSheetValues(env,ranges,'FORMULA',policy);
 const [effective,detailEffective]=await batchGetExactSheetValues(env,ranges,'EFFECTIVE',policy);
 if(!formula||!effective||!detailFormula||!detailEffective||JSON.stringify(await readGrids())!==JSON.stringify(grids))return false;
 const rawSnapshot={formula,effective},detailSnapshot={formula:detailFormula,effective:detailEffective};
 const row=verifyCarrierLedgerSnapshot(rawSnapshot,grids[0]!.rowCount,26,'EXPENSE_RAW',{
  projection:'EXPENSE_RAW',expenseId:e.entity_id,itemId:'',confirmedVersion:job.entityVersion,
  status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values:plan.raw,writeMarker:e.raw_write_marker,
 });
 const payload=formula[row-1]?.[25];
 if(!row||typeof payload!=='string'||await ledgerPayloadDigest(payload,'CONFIRM')!==e.raw_payload_digest||
    await stableExpensePreimageDigest(formula[row-1]!,26)!==e.raw_preimage_digest)return false;
 const detailRows=grids[1]!.rowCount,detailIndex=indexCarrierLedgerSnapshot(detailSnapshot,detailRows,26,'DETAIL');
 if(nextCarrierLedgerRow(detailSnapshot,detailRows,'DETAIL')+expectedDetailCount-1>detailRows)return false;
 for(const item of plan.details){
  const expected:CarrierLedgerRow={projection:'DETAIL',expenseId:e.entity_id,itemId:item.itemId,
   confirmedVersion:job.entityVersion,status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values:item.values};
  encodeLedgerCarrier({...expected,writeMarker:'LWC_'+'0'.repeat(32)});
  if(detailIndex.find(expected))return false;
 }
 await authenticateCarrierLedgerSnapshot(env,detailSnapshot,detailRows,'DETAIL',detail.sheet,detail.sheetId);
 return await readContinuousReportHealth(env,{expenseId:e.entity_id,transactionDate:plan.record.transactionDate,
  amountSatang:Number(source.expense.amount_satang),wallet:plan.record.sourceWallet,category:plan.record.category,itemIds:[],absentItemIds:itemIds},
  undefined,{...policy,exactRanges:true})==='OK';
}

export function normalCompletedNoticeFingerprint(e:NormalCompletedNoticeEvidence):Promise<string>{
 return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP296_NORMAL_COMPLETED_NOTICE_V1',e.identity])).buffer);
}

export async function proveNormalCompletedNotice(env:Env,e:NormalCompletedNoticeEvidence,job:SheetsSyncJob,
 source:StableExpenseSource,policy:EvidenceRangeReadPolicy):Promise<boolean>{
 if(source.revision!==e.revision||(await readHistoricalExpenseItemIds(env,source)).length!==0)return false;
 const common={entity_id:e.entity_id,source_version:e.version,source_digest:e.source_digest,state:'VERIFIED'};
 await verifyStableExpenseProjections(env,job,source,[
  {...common,projection:'DAILY',sheet_id:e.sheet_id,sheet_name:e.sheet_name,operation_token:e.operation_token},
  {...common,projection:'EXPENSE_RAW',sheet_id:e.verified_raw_sheet_id,sheet_name:e.verified_raw_sheet_name,operation_token:e.verified_raw_token},
 ],undefined,{...policy,exactRanges:true});
 return true;
}
