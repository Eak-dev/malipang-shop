import type {Env,SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {authenticateCarrierLedgerSnapshot} from '../sheets/atomic-expense-ledger-auth';
import {decodeLedgerCarrier,encodeLedgerCarrier} from '../sheets/atomic-expense-ledger-template';
import {resolveCarrierLedgerTarget,verifyCarrierLedgerSnapshot} from '../sheets/atomic-expense-ledger-writer';
import {getSpreadsheetSheetProperties,type ContinuousSheetsReadPolicy} from '../sheets/client';
import {continuousAdmissionIntegrity,continuousDailyCutoverIntegrity,continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import {matchesCommittedLedgerMutation} from '../sheets/continuous-ledger-write-evidence';
import {readContinuousReportHealth} from '../sheets/continuous-report-health';
import {batchGetExactSheetValues} from '../sheets/exact-range-read';
import {stableExpensePreimageDigest,stableExpensePreimageStatement} from '../sheets/stable-expense-preimage';
import {planStableExpenseProjections} from '../sheets/stable-expense-projection-plan';
import type {StableExpenseSource} from '../sheets/stable-expense-source';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import type {NormalDailyEvidence} from './normal-raw-timeout-evidence';

export type NormalExpiredDetailEvidence=NormalDailyEvidence&{
 notice_stamp:string;notice_identity:string;detail_entity_id:string;detail_sheet_id:number;detail_sheet_name:string;
 target_row:number;before_rows:number;marker:string;before_digest:string;payload_digest:string;prior_items:string;
 verified_raw_sheet_id:number;verified_raw_sheet_name:string;raw_preimage_digest:string;
};

const priorItems=`(SELECT json_group_array(item_id) FROM (
 SELECT substr(d.entity_id,length(e.expense_id)+2) item_id FROM stable_projection_writes d
 WHERE d.spreadsheet_id=c.spreadsheet_id AND d.entity_type='EXPENSE' AND d.projection='DETAIL'
 AND instr(d.entity_id,e.expense_id||'|')=1 AND d.state='VERIFIED' AND d.source_version=1 AND d.source_digest=p.source_digest
 ORDER BY d.entity_id))`;

// Match the expired original queue job to its sole surviving workbook claim
// and its immutable DETAIL reservation. This is also the finalization CAS.
export const normalExpiredDetailEvidenceSql=`WITH candidate AS (
 SELECT c.spreadsheet_id book,c.operation_token claim,j.job_id,j.trace_id,j.entity_key entity_id,j.entity_version version,
  revision.revision,p.sheet_id,p.sheet_name,p.source_digest,p.operation_token,img.preimage_width width,
  c.notice_stamp,c.notice_identity,d.entity_id detail_entity_id,w.sheet_id detail_sheet_id,w.sheet_name detail_sheet_name,
  w.target_row,w.before_rows,w.marker,w.before_digest,w.payload_digest,${priorItems} prior_items,
  raw.sheet_id verified_raw_sheet_id,raw.sheet_name verified_raw_sheet_name,rp.preimage_digest raw_preimage_digest,
  json_array(c.spreadsheet_id,c.operation_token,c.created_at,c.updated_at,c.notice_stamp,c.notice_identity,j.job_id,j.trace_id,
   j.entity_key,j.entity_version,j.attempt_count,j.updated_at,p.source_digest,p.operation_token,img.preimage_digest,
   raw.operation_token,rp.preimage_digest,raw.sheet_id,raw.sheet_name,d.entity_id,w.sheet_id,w.sheet_name,w.target_row,w.before_rows,w.marker,
   w.before_digest,w.payload_digest,w.created_at,m.marker,a.provider_digest,json_extract(admission.after_json,'$.scope'),${priorItems}) identity
 FROM stable_workbook_claims c
 JOIN stable_projection_writes d ON d.spreadsheet_id=c.spreadsheet_id AND d.operation_token=c.operation_token
  AND d.entity_type='EXPENSE' AND d.projection='DETAIL' AND d.state='IN_FLIGHT' AND d.source_version=1
 JOIN continuous_ledger_write_evidence w ON w.spreadsheet_id=d.spreadsheet_id AND w.entity_id=d.entity_id
  AND w.projection=d.projection AND w.operation_token=d.operation_token AND w.source_version=d.source_version
  AND w.sheet_id=d.sheet_id AND w.sheet_name=d.sheet_name AND w.operation_kind='CONFIRM' AND w.write_mode='REPLACE'
  AND w.target_row BETWEEN 2 AND w.before_rows AND w.before_rows BETWEEN 2 AND 5000
 JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.entity_id=d.entity_id
  AND m.sheet_id=d.sheet_id AND m.source_version=d.source_version AND m.operation_token=c.operation_token AND m.marker GLOB 'MPL1_EMPTY_*'
 JOIN sync_jobs j ON j.entity_type='EXPENSE' AND instr(d.entity_id,j.entity_key||'|')=1 AND j.entity_version=1
  AND j.status='REVIEW' AND j.last_error='STABLE_REDRIVE_UNCERTAIN' AND j.attempt_count=8
  AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
 JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=1 AND e.status='CONFIRMED'
 JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=c.spreadsheet_id AND cut.state='ACTIVE'
  AND cut.detail_sheet_id=d.sheet_id AND cut.detail_sheet_name=d.sheet_name
 JOIN continuous_daily_pre_cutover_expenses o ON o.spreadsheet_id=c.spreadsheet_id AND o.expense_id=e.expense_id
 JOIN continuous_daily_source_admissions a ON a.spreadsheet_id=c.spreadsheet_id AND a.expense_id=e.expense_id
  AND a.source_version=1 AND a.source_digest=d.source_digest
 JOIN admin_audit admission ON admission.id='historical-expense-admission:'||j.job_id AND admission.entity_key=e.expense_id
  AND admission.action='HISTORICAL_EXPENSE_ADMISSION' AND admission.reason='CONTINUOUS_PRE_CUTOVER_UNRECONCILED'
  AND json_extract(admission.after_json,'$.source')=a.source_digest AND json_extract(admission.after_json,'$.proof')=a.provider_digest
  AND length(json_extract(admission.after_json,'$.scope'))=64
 JOIN stable_projection_writes p ON p.spreadsheet_id=c.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=e.expense_id
  AND p.projection='DAILY' AND p.state='VERIFIED' AND p.source_version=1 AND p.source_digest=d.source_digest
  AND p.sheet_id=cut.continuous_sheet_id AND p.sheet_name=cut.continuous_sheet_name AND p.updated_at<c.created_at
 JOIN stable_expense_projection_preimages img ON img.spreadsheet_id=p.spreadsheet_id AND img.entity_type=p.entity_type
  AND img.entity_id=p.entity_id AND img.projection=p.projection AND img.sheet_id=p.sheet_id AND img.sheet_name=p.sheet_name
  AND img.source_version=1 AND img.source_digest=p.source_digest AND img.preimage_width BETWEEN 29 AND 100
 JOIN stable_projection_writes raw ON raw.spreadsheet_id=c.spreadsheet_id AND raw.entity_type='EXPENSE' AND raw.entity_id=e.expense_id
  AND raw.projection='EXPENSE_RAW' AND raw.state='VERIFIED' AND raw.source_version=1 AND raw.source_digest=d.source_digest
  AND raw.sheet_id=cut.raw_sheet_id AND raw.sheet_name=cut.raw_sheet_name AND raw.updated_at<c.created_at
 JOIN stable_expense_projection_preimages rp ON rp.spreadsheet_id=raw.spreadsheet_id AND rp.entity_type=raw.entity_type
  AND rp.entity_id=raw.entity_id AND rp.projection=raw.projection AND rp.sheet_id=raw.sheet_id AND rp.sheet_name=raw.sheet_name
  AND rp.source_version=1 AND rp.source_digest=raw.source_digest AND rp.preimage_width=26
 JOIN atomic_daily_marker_reservations rm ON rm.spreadsheet_id=raw.spreadsheet_id AND rm.entity_id=raw.entity_id
  AND rm.sheet_id=raw.sheet_id AND rm.source_version=raw.source_version AND rm.operation_token=raw.operation_token
 CROSS JOIN stable_source_revision revision
 WHERE c.spreadsheet_id=? AND c.state='HELD' AND c.phase IS NULL AND c.review_reason IS NULL
  AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL AND w.created_at>=c.created_at
  AND (julianday(j.updated_at)-julianday(c.created_at))*86400>=840 AND j.updated_at>w.created_at
  AND revision.singleton=1 AND (SELECT count(*) FROM stable_workbook_claims)=1
  AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=c.operation_token)
  AND NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs x WHERE x.entity_type='EXPENSE' AND x.entity_key=e.expense_id AND x.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND instr(f.job_key,'EXPENSE:'||e.expense_id||':')=1)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.state<>'VERIFIED' AND
   NOT(x.spreadsheet_id=d.spreadsheet_id AND x.entity_type=d.entity_type AND x.entity_id=d.entity_id
       AND x.projection=d.projection AND x.operation_token=d.operation_token))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages x WHERE x.spreadsheet_id=d.spreadsheet_id
   AND x.entity_type=d.entity_type AND x.entity_id=d.entity_id AND x.projection=d.projection)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes x WHERE x.spreadsheet_id=c.spreadsheet_id
   AND (x.entity_id=e.expense_id OR instr(x.entity_id,e.expense_id||'|')=1))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index x WHERE x.entity_key=e.expense_id OR instr(x.entity_key,e.expense_id||'|')=1)
  AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
   ('issue296_historical_daily_audit_no_update','issue296_historical_daily_audit_no_delete','issue296_historical_daily_audit_no_replace',
    'stable_expense_preimage_verified_source','stable_expense_preimage_no_update','stable_expense_preimage_no_delete','stable_expense_preimage_no_replace',
    'continuous_ledger_evidence_source','continuous_ledger_evidence_no_update','continuous_ledger_evidence_no_delete','continuous_ledger_evidence_no_replace'))=11
  AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity} AND ${continuousAdmissionIntegrity}
)`;

export function normalExpiredDetailFingerprint(e:NormalExpiredDetailEvidence):Promise<string>{
 return sha256Hex(new TextEncoder().encode(JSON.stringify(['MP296_NORMAL_EXPIRED_DETAIL_V1',e.identity])).buffer);
}

export async function proveNormalExpiredDetail(env:Env,e:NormalExpiredDetailEvidence,job:SheetsSyncJob,source:StableExpenseSource,
 policy:ContinuousSheetsReadPolicy):Promise<D1PreparedStatement|null>{
 const target=resolveCarrierLedgerTarget(env,'DETAIL'),plan=planStableExpenseProjections(source);
 const rawTarget=resolveCarrierLedgerTarget(env,'EXPENSE_RAW');
 if(target.sheet!==e.detail_sheet_name||target.sheetId!==e.detail_sheet_id||!e.detail_entity_id.startsWith(job.entityKey+'|')||
   rawTarget.sheet!==e.verified_raw_sheet_name||rawTarget.sheetId!==e.verified_raw_sheet_id||
   rawTarget.sheet===target.sheet||rawTarget.sheetId===target.sheetId)return null;
 const itemId=e.detail_entity_id.slice(job.entityKey.length+1),item=plan.details.find(x=>x.itemId===itemId);
 const prior:unknown=JSON.parse(e.prior_items);
 if(!item||!Array.isArray(prior)||prior.includes(itemId)||new Set(prior).size!==prior.length||
   prior.some(id=>typeof id!=='string'||!plan.details.some(x=>x.itemId===id)))return null;
 const readPolicy={...policy,postWriteRead:true as const};
 const ledgers=[target,rawTarget];
 const readGrids=async()=>{
  const sheets=await getSpreadsheetSheetProperties(env,readPolicy);
  return ledgers.map(({sheet,sheetId})=>{
   const matches=sheets.filter(x=>x.title===sheet);
   if(matches.length!==1||matches[0]!.sheetId!==sheetId||matches[0]!.columnCount!==26||
      matches[0]!.rowCount<2||matches[0]!.rowCount>5000)throw Error('NORMAL_DETAIL_GRID_CHANGED');
   return matches[0]!;
  });
 };
 const grids=await readGrids(),[grid,rawGrid]=grids;
 if(!grid||!rawGrid||grid.rowCount!==e.before_rows)return null;
 const ranges=grids.map(({title,rowCount})=>`'${title.replaceAll("'","''")}'!A1:Z${rowCount}`);
 const take=async()=>{
  const formula=await batchGetExactSheetValues(env,ranges,'FORMULA',readPolicy);
  const effective=await batchGetExactSheetValues(env,ranges,'EFFECTIVE',readPolicy);
  if(formula.length!==2||effective.length!==2||JSON.stringify(await readGrids())!==JSON.stringify(grids))
   throw Error('NORMAL_DETAIL_GRID_CHANGED');
  return {detail:{formula:formula[0]!,effective:effective[0]!},raw:{formula:formula[1]!,effective:effective[1]!}};
 };
 const first=await take(),row=first.detail.formula[e.target_row-1],payload=row?.[25],actual=decodeLedgerCarrier(payload);
 const expected=encodeLedgerCarrier({projection:'DETAIL',expenseId:job.entityKey,itemId,confirmedVersion:job.entityVersion,
  status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values:item.values,writeMarker:e.marker});
 if(!row||!actual||payload!==expected||!await matchesCommittedLedgerMutation(first.detail,{sheetId:target.sheetId,row:e.target_row,
   beforeRows:e.before_rows,projection:'DETAIL',kind:'CONFIRM',mode:'REPLACE'},expected,e.before_digest,e.payload_digest)||
   verifyCarrierLedgerSnapshot(first.detail,grid.rowCount,26,'DETAIL',actual)!==e.target_row)return null;
 const rawRow=verifyCarrierLedgerSnapshot(first.raw,rawGrid.rowCount,26,'EXPENSE_RAW',{projection:'EXPENSE_RAW',expenseId:job.entityKey,
  itemId:'',confirmedVersion:job.entityVersion,status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values:plan.raw});
 if(!rawRow||await stableExpensePreimageDigest(first.raw.formula[rawRow-1]!,26)!==e.raw_preimage_digest)return null;
 await authenticateCarrierLedgerSnapshot(env,first.detail,grid.rowCount,'DETAIL',target.sheet,target.sheetId,
  {entityId:e.detail_entity_id,version:job.entityVersion,claim:e.claim,payload:expected,kind:'CONFIRMED'});
 if(await readContinuousReportHealth(env,{expenseId:e.entity_id,transactionDate:plan.record.transactionDate,
   amountSatang:Number(source.expense.amount_satang),wallet:plan.record.sourceWallet,category:plan.record.category,
   itemIds:[...prior,itemId],requireUniqueItemIdsAcrossView:true},
   undefined,{...readPolicy,exactRanges:true})!=='OK'||JSON.stringify(await take())!==JSON.stringify(first))return null;
 return stableExpensePreimageStatement(env,{book:e.book,entity:e.detail_entity_id,projection:'DETAIL',sheetId:target.sheetId,
  sheetName:target.sheet,version:job.entityVersion,sourceDigest:e.source_digest,row,width:26});
}
