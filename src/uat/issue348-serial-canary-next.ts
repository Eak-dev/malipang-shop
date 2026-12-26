import {parseUatCutoverTabs} from './issue348-serial-cutover-config';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {canaryDailyReleaseIntegrity} from './issue348-serial-canary-release';

const sha=/^[a-f0-9]{64}$/;
const unavailable={status:409,body:{error:'CANARY_NEXT_NOT_READY'}};

export const canaryNextProjections=['EXPENSE_RAW','DETAIL','FINAL'] as const;
export type CanaryNextProjection=typeof canaryNextProjections[number];
export type CanaryNextRow={job_id:string;entity_key:string;trace_id:string;item_id:string;
  epoch_id:string;attempt_count:number;last_admission_ms:number;source_digest:string;source_revision:number};

export function canaryNextQuery(context:UatCanaryCutoverContext,ids:NonNullable<ReturnType<typeof parseUatCutoverTabs>>,preimage:string,
  active?:{lease:string;operation:string;ledger?:'EXPENSE_RAW'|'DETAIL';sourceDigest?:string}){
  const {book,binding,claim,proof}=context;
  // Before dispatch the previous chain is the whole workbook journal. While the
  // canonical writer owns the stage, exactly its expected journal may be added.
  const excludeActiveLedger=active?.ledger?`WHERE w.projection IS NOT scope.active_ledger
    OR w.operation_token IS NOT scope.active_operation OR w.spreadsheet_id<>?
    OR w.entity_type<>'EXPENSE' OR w.source_version<>1
    OR w.entity_id<>CASE scope.active_ledger WHEN 'DETAIL' THEN scope.entity_key||'|'||scope.item_id ELSE scope.entity_key END
    OR w.sheet_id<>CASE scope.active_ledger WHEN 'DETAIL' THEN scope.detail_sheet_id ELSE scope.raw_sheet_id END
    OR w.sheet_name<>CASE scope.active_ledger WHEN 'DETAIL' THEN scope.detail_sheet_name ELSE scope.raw_sheet_name END
    OR w.source_digest IS NOT ? OR w.state NOT IN ('IN_FLIGHT','VERIFIED')`:'';
  const sql=`WITH stage AS (SELECT ? AS lease_token,? AS active_operation,? AS active_ledger), scope AS (
    SELECT j.job_id,j.entity_key,j.trace_id,c.item_id,j.attempt_count-(stage.lease_token IS NOT NULL) AS attempt_count,
      e.epoch_id,m.last_admission_ms,p.operation_token,stage.active_operation,stage.active_ledger,v.revision AS source_revision,
      d.continuous_sheet_id,d.continuous_sheet_name,d.raw_sheet_id,d.raw_sheet_name,d.detail_sheet_id,d.detail_sheet_name
    FROM issue348_uat_canary_daily_pauses p CROSS JOIN stage
    JOIN stable_source_revision v ON v.singleton=1
    JOIN issue348_uat_canary_daily_sends s ON s.operation_token=p.operation_token AND s.accepted_at IS NOT NULL
    JOIN issue348_uat_canary_daily_releases l ON l.operation_token=p.operation_token AND l.preimage_sha256=? AND l.verified_at IS NOT NULL
    JOIN issue348_uat_canary_daily_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
      AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256 AND g.binding_sha256=? AND g.proof_sha256=?
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=? AND e.state='ARMED'
    JOIN continuous_daily_cutovers d ON d.spreadsheet_id=e.spreadsheet_id AND d.claim_token=p.claim_token AND d.state='ACTIVE'
      AND d.legacy_sheet_id=? AND d.continuous_sheet_id=? AND d.raw_sheet_id=? AND d.detail_sheet_id=?
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type='EXPENSE' AND j.entity_type=e.target_type AND j.entity_key=e.target_key
      AND j.entity_version=1 AND j.entity_version=e.target_version AND j.next_attempt_at IS NULL
      AND ((stage.lease_token IS NULL AND j.status='PENDING' AND j.last_error='STABLE_STAGE_CONTINUE'
        AND j.lease_token IS NULL AND j.lease_until IS NULL)
      OR (stage.lease_token IS NOT NULL AND j.status='PROCESSING' AND j.lease_token=stage.lease_token
        AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      AND j.serial_provenance_version=0 AND j.serial_lease_generation=0
    JOIN continuous_canary_operator c ON c.spreadsheet_id=e.spreadsheet_id AND c.expense_id=j.entity_key AND c.trace_id=j.trace_id
      AND c.state='ARMED_CONFIRM'
    JOIN expense_events source ON source.expense_id=c.expense_id AND source.trace_id=c.trace_id AND source.line_user_id=c.line_user_id
      AND source.status='CONFIRMED' AND source.version=1 AND source.serial_source_namespace IS NULL
    JOIN expense_document_items i ON i.item_id=c.item_id AND i.document_id=c.document_id AND i.expense_id=c.expense_id
    JOIN stable_sheet_pacing m ON m.spreadsheet_id=e.spreadsheet_id
      AND m.total_admissions>=j.attempt_count-(stage.lease_token IS NOT NULL)
    WHERE p.claim_token=? AND p.prepared_at IS NOT NULL AND j.attempt_count-(stage.lease_token IS NOT NULL) BETWEEN 1 AND 3
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.operation_token IS NOT stage.active_operation
        OR w.spreadsheet_id<>e.spreadsheet_id OR w.state<>'HELD')
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.state='ADMITTED'
        AND (o.operation_token IS NOT stage.active_operation OR o.epoch_id<>e.epoch_id))
      AND NOT EXISTS(SELECT 1 FROM expense_document_items other WHERE other.expense_id=j.entity_key AND other.item_id<>c.item_id)
      AND NOT EXISTS(SELECT 1 FROM expense_events other WHERE other.expense_id<>j.entity_key)
      AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.job_id<>j.job_id)
      AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes)
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds)
      AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':1' AND f.status='OPEN')
      AND ${canaryDailyReleaseIntegrity}
  ), projection_proof AS (
    SELECT w.projection,w.source_digest,w.operation_token
    FROM scope s
    JOIN stable_recovery_operations o ON o.epoch_id=s.epoch_id AND o.state='VERIFIED'
    JOIN stable_projection_writes w ON w.operation_token=o.operation_token AND w.spreadsheet_id=? AND w.entity_type='EXPENSE'
      AND w.source_version=1 AND w.state='VERIFIED'
    JOIN stable_expense_projection_preimages p ON p.spreadsheet_id=w.spreadsheet_id AND p.entity_type=w.entity_type
      AND p.entity_id=w.entity_id AND p.projection=w.projection AND p.source_version=w.source_version
      AND p.source_digest=w.source_digest AND p.sheet_id=w.sheet_id AND p.sheet_name=w.sheet_name
    LEFT JOIN continuous_ledger_write_evidence l ON l.spreadsheet_id=w.spreadsheet_id AND l.entity_id=w.entity_id
      AND l.projection=w.projection AND l.sheet_id=w.sheet_id AND l.sheet_name=w.sheet_name
      AND l.source_version=w.source_version AND l.operation_token=w.operation_token AND l.operation_kind='CONFIRM'
    WHERE (w.projection='DAILY' AND w.entity_id=s.entity_key AND w.operation_token=s.operation_token
        AND w.sheet_id=s.continuous_sheet_id AND w.sheet_name=s.continuous_sheet_name AND p.preimage_digest=?)
       OR (w.projection='EXPENSE_RAW' AND w.entity_id=s.entity_key AND w.sheet_id=s.raw_sheet_id AND w.sheet_name=s.raw_sheet_name
        AND l.marker IS NOT NULL)
       OR (w.projection='DETAIL' AND w.entity_id=s.entity_key||'|'||s.item_id AND w.sheet_id=s.detail_sheet_id
        AND w.sheet_name=s.detail_sheet_name AND l.marker IS NOT NULL)
  )
  SELECT job_id,entity_key,trace_id,item_id,epoch_id,attempt_count,last_admission_ms,source_revision,
    (SELECT source_digest FROM projection_proof WHERE projection='DAILY') AS source_digest
  FROM scope
  WHERE (SELECT count(*) FROM stable_projection_writes w ${excludeActiveLedger})=attempt_count
    AND (SELECT count(*) FROM stable_recovery_operations o WHERE o.epoch_id=scope.epoch_id
      AND o.operation_token IS NOT scope.active_operation)=attempt_count
    AND (SELECT count(*) FROM projection_proof)=attempt_count
    AND (SELECT count(DISTINCT source_digest) FROM projection_proof)=1
    AND (SELECT count(DISTINCT operation_token) FROM projection_proof)=attempt_count
    AND EXISTS(SELECT 1 FROM projection_proof WHERE projection='DAILY')
    AND ((attempt_count=1 AND NOT EXISTS(SELECT 1 FROM projection_proof WHERE projection='EXPENSE_RAW'))
      OR (attempt_count IN (2,3) AND EXISTS(SELECT 1 FROM projection_proof WHERE projection='EXPENSE_RAW')))`;
  return {sql,args:[active?.lease??null,active?.operation??null,active?.ledger??null,preimage,binding,proof,book,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,claim,book,preimage,...(active?.ledger?[book,active.sourceDigest??null]:[])]};
}

export async function readUatCanaryNext(context:UatCanaryCutoverContext,tabs:string|undefined,preimage:string|null){
  const {db,proof,version,stable,readySql,readyArgs}=context;
  if(!preimage||!sha.test(preimage))return {status:400,body:{error:'CANARY_NEXT_INPUT_INVALID'}};
  const ids=parseUatCutoverTabs(tabs);
  if(!ids||!stable())return unavailable;
  const {sql,args}=canaryNextQuery(context,ids,preimage);
  const [cutover,pending]=await db.batch<CanaryNextRow>([
    db.prepare(readySql).bind(...readyArgs),db.prepare(sql).bind(...args),
  ]);
  const row=pending?.results?.[0];
  if(cutover?.success!==true||cutover.results?.length!==1||pending?.success!==true||pending.results?.length!==1||
    !row||!Number.isSafeInteger(row.last_admission_ms)||row.last_admission_ms<=0||!stable())return unavailable;
  const projection=canaryNextProjections[row.attempt_count-1];
  if(!projection)return unavailable;
  return {status:200,body:{state:'PENDING_PROJECTION',projection,lastAdmissionMs:row.last_admission_ms,
    preimageDigest:preimage,proofSha256:proof,workerVersion:version}};
}
