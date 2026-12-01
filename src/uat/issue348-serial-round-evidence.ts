import {pilotUuid} from '../admin/serial-pilot-identity';
import {observeSerialRound,readSerialRound} from '../admin/serial-round-store';

interface Scope {
  db:D1Database;
  roundId:string;
  workbook:string;
  binding:string;
  fingerprint:string;
  month:string;
  memberExpenses:string[];
}

interface ReceiptRow {
  job_id:string;
  parked_proof:string|null;
  final_proof:string|null;
  final_worker:string|null;
  successor:string|null;
  reservation_month:string|null;
  fresh:number;
  b_reserved:number;
  audit_count:number;
  claim_count:number;
  uncertain_projection:'DAILY'|'EXPENSE_RAW'|'DETAIL'|null;
}

const digest=/^[a-f0-9]{64}$/;

export async function readUatRoundEvidence({db,roundId,workbook,binding,fingerprint,month,memberExpenses}:Scope){
  const [stored,observed]=await Promise.all([readSerialRound(db,roundId),observeSerialRound(db,roundId)]);
  if(!stored||!observed||!['OPEN','CLOSED'].includes(stored.round.state)||stored.round.recovery_of!==null||
    stored.binding?.spreadsheet_id!==workbook||stored.binding.fingerprint!==fingerprint||
    stored.items.length!==memberExpenses.length||stored.round.selected_count!==memberExpenses.length||
    observed.length!==memberExpenses.length||stored.items.some((item,i)=>item.ordinal!==i))return null;

  const result=await db.prepare(`WITH transfer AS (
      SELECT b.job_id AS predecessor,c.job_id AS successor,c.audit_id,t.proof_sha256 AS parked_proof
      FROM issue348_uat_parked_b_transfers t
      JOIN issue348_uat_parked_b_transfer_grants permit ON permit.grant_id=t.grant_id AND permit.binding_sha256=?1
      JOIN serial_pilot_reservation_snapshots b ON b.audit_id=t.b_audit_id AND b.round_id=t.round_id
      JOIN serial_pilot_reservation_snapshots c ON c.audit_id=t.c_audit_id AND c.round_id=t.round_id
      JOIN stable_recovery_epochs prior ON prior.epoch_id=b.epoch_id AND prior.state='CLOSED'
      JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='REVIEW' AND j.last_error='SERIAL_PILOT_B_REVIEW'
        AND j.attempt_count=0 AND j.serial_lease_generation=0 AND j.lease_token IS NULL AND j.lease_until IS NULL
      WHERE t.round_id=?2
      UNION ALL
      SELECT permit.predecessor_job_id,permit.successor_job_id,r.successor_audit_id,NULL
      FROM issue348_uat_c_reservations r
      JOIN issue348_uat_c_reservation_grants permit ON permit.grant_id=r.grant_id AND permit.binding_sha256=?1
      WHERE r.round_id=?2
    ), final AS (
      SELECT born.job_id,step.epoch_id,receipt.operation_token,receipt.proof_sha256,grant.worker_version
      FROM issue348_uat_b_final_closes receipt
      JOIN issue348_uat_b_final_close_grants grant ON grant.grant_id=receipt.grant_id AND grant.binding_sha256=?1
      JOIN issue348_uat_b_projection_steps step ON step.operation_token=receipt.operation_token
      JOIN issue348_uat_b_adoption_receipts born ON born.claim_token=step.daily_token AND born.epoch_id=step.epoch_id
      WHERE born.round_id=?2 AND receipt.verified_at IS NOT NULL
      UNION ALL
      SELECT born.job_id,step.epoch_id,receipt.operation_token,receipt.proof_sha256,grant.worker_version
      FROM issue348_uat_c_final_closes receipt
      JOIN issue348_uat_c_final_close_grants grant ON grant.grant_id=receipt.grant_id AND grant.binding_sha256=?1
      JOIN issue348_uat_c_projection_steps step ON step.operation_token=receipt.operation_token
      JOIN issue348_uat_c_projection_roots born ON born.daily_token=step.daily_token AND born.epoch_id=step.epoch_id
        AND born.binding_sha256=grant.binding_sha256
      WHERE born.round_id=?2 AND receipt.verified_at IS NOT NULL
    )
    SELECT i.job_id,transfer.parked_proof,
      CASE WHEN j.status='COMPLETED' AND epoch.state='COMPLETE' AND op.state='VERIFIED' AND j.lease_token IS NULL
        AND j.lease_until IS NULL AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=final.operation_token)
        THEN final.proof_sha256 END AS final_proof,final.worker_version AS final_worker,
      transfer.successor,substr(s.transaction_date,1,7) AS reservation_month,
      (SELECT count(*) FROM serial_pilot_reservation_snapshots other WHERE other.round_id=i.round_id AND other.job_id=i.job_id) AS audit_count,
      (SELECT count(*) FROM stable_workbook_claims c WHERE c.spreadsheet_id=b.spreadsheet_id) AS claim_count,
      EXISTS(SELECT 1 FROM admin_audit a WHERE a.id=s.audit_id AND a.action='ISSUE296_PAUSED_NOTICE_HANDOVER') AS b_reserved,
      (SELECT p.projection FROM stable_projection_writes p
       JOIN stable_recovery_operations operation ON operation.operation_token=p.operation_token AND operation.epoch_id=s.epoch_id
       WHERE p.spreadsheet_id=b.spreadsheet_id AND p.entity_type='EXPENSE' AND (p.entity_id=j.entity_key OR
         substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|') AND p.state<>'VERIFIED'
       ORDER BY p.updated_at DESC,p.projection,p.entity_id LIMIT 1) AS uncertain_projection,
      (j.status='PENDING' AND j.attempt_count=0 AND j.serial_provenance_version=1 AND j.serial_lease_generation=0
       AND j.lease_token IS NULL AND j.lease_until IS NULL AND s.audit_id IS NULL
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs other WHERE other.target_type=j.entity_type AND other.target_key=j.entity_key)
       AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type=j.entity_type AND
         (p.entity_id=j.entity_key OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))
       AND NOT EXISTS(SELECT 1 FROM admin_audit a WHERE a.entity_key IN (j.job_id,j.entity_key))
       AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':1')
       AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages p WHERE p.entity_type=j.entity_type AND
         (p.entity_id=j.entity_key OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))) AS fresh
    FROM serial_pilot_round_items i
    JOIN serial_pilot_rounds r ON r.round_id=i.round_id AND r.state=?7
    JOIN serial_pilot_round_bindings b ON b.round_id=i.round_id AND b.spreadsheet_id=?3 AND b.fingerprint=?4
    JOIN issue348_uat_binding_guard guard ON guard.singleton=1 AND guard.binding_sha256=?1
    JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_version=1
      AND j.entity_key=json_extract(?5,'$['||i.ordinal||']')
    JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status='CONFIRMED'
      AND substr(e.transaction_date,1,7)=?6
    LEFT JOIN serial_pilot_reservation_snapshots s ON s.round_id=i.round_id AND s.job_id=i.job_id AND s.spreadsheet_id=b.spreadsheet_id
    LEFT JOIN transfer ON transfer.predecessor=i.job_id
    LEFT JOIN final ON final.job_id=i.job_id AND final.epoch_id=s.epoch_id
    LEFT JOIN stable_recovery_epochs epoch ON epoch.epoch_id=s.epoch_id AND epoch.spreadsheet_id=b.spreadsheet_id
      AND epoch.target_type=j.entity_type AND epoch.target_key=j.entity_key AND epoch.target_version=j.entity_version
    LEFT JOIN stable_recovery_operations op ON op.operation_token=final.operation_token AND op.epoch_id=epoch.epoch_id
    WHERE i.round_id=?2 ORDER BY i.ordinal LIMIT 101`).bind(
      binding,roundId,workbook,fingerprint,JSON.stringify(memberExpenses),month,stored.round.state).all<ReceiptRow>();
  const rows=result.results;
  if(!result.success||!rows||rows.length!==stored.items.length||
    rows.some((row,index)=>row.job_id!==stored.items[index]?.job_id||row.job_id!==observed[index]?.job_id||!pilotUuid.test(row.job_id)||
      row.audit_count!==observed[index]?.reservations||row.audit_count>1||row.claim_count>1||
      (row.reservation_month!==null&&row.reservation_month!==month)||
      (row.successor!==null&&row.successor!==stored.items[index+1]?.job_id)))return null;

  const members=rows.map((row,index)=>{
    const job=observed[index]!;
    const verified=!!row.final_proof&&digest.test(row.final_proof)&&pilotUuid.test(row.final_worker??'')&&job.epoch_state==='COMPLETE';
    const parked=!!row.parked_proof&&digest.test(row.parked_proof)&&job.hold_reason==='SERIAL_PILOT_B_REVIEW'&&row.successor!==null;
    const category=verified?'VERIFIED':parked?'PARKED':row.fresh===1?'NOT_STARTED':'RECONCILE';
    const missing=verified||parked?null:category==='NOT_STARTED'?'NO_RESERVATION':
      row.uncertain_projection?'EXACT_PROJECTION_READBACK':'FINAL_RECEIPT';
    const safeRead=verified?(index===0?'READ_B_FINAL_CLOSE':'READ_C_FINAL_CLOSE'):
      parked?'RECOVER_C_AFTER_PARK_B':index===0&&row.b_reserved?row.uncertain_projection==='DAILY'?'READ_B_DAILY_PROOF':
        row.uncertain_projection?'READ_B_PROJECTION_PROOF':'RECOVER_B_RESERVATION':
        index===1&&row.audit_count?row.uncertain_projection==='DAILY'?'READ_C_DAILY_PROOF':
          row.uncertain_projection?'READ_C_PROJECTION_PROOF':rows[0]?.parked_proof?'RECOVER_C_AFTER_PARK_B':'RECOVER_C_RESERVATION':null;
    const closedResult=stored.results.find(entry=>entry.job_id===row.job_id);
    return {jobId:row.job_id,ordinal:index,category,missing,nextRead:safeRead,
      reservation:row.audit_count===1?'RECORDED':'NO_RECORDED_RESERVATION',successorJobId:row.successor,
      jobState:job.job_state,epochState:job.epoch_state,lastVerifiedStage:job.last_verified_stage,
      lastVerifiedAt:job.last_verified_at,verifiedStages:job.verified_stages,admittedOperations:job.admitted_operations,
      unresolvedStage:row.uncertain_projection,unresolvedStages:job.unresolved_stages,
      claim:job.claim_relationship,claimState:job.workbook_claim,
      proofSha256:verified?row.final_proof:parked?row.parked_proof:null,
      proofWorkerVersion:verified?row.final_worker:null,closedCategory:closedResult?.category??null} as const;
  });
  if(stored.round.state==='CLOSED'&&(stored.results.length!==members.length||
    members.some(member=>member.closedCategory!==member.category)))return null;
  const counts={VERIFIED:0,PARKED:0,RECONCILE:0,NOT_STARTED:0};
  for(const member of members)counts[member.category]++;
  return {state:stored.round.state==='CLOSED'?'CLOSED':'OPEN',roundId,selected:members.length,counts,members} as const;
}
