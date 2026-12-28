import {pilotUuid} from '../admin/serial-pilot-identity';
import {readSerialRound,serialRoundObservationSql,type SerialRoundObservation} from '../admin/serial-round-store';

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
  source_revision:number;
  claim_identity:string|null;
  lease_present:number;
  category:'VERIFIED'|'PARKED'|'RECONCILE'|'NOT_STARTED';
  uncertain_projection:'DAILY'|'EXPENSE_RAW'|'DETAIL'|null;
}

const digest=/^[a-f0-9]{64}$/;

const receiptSql=`SELECT * FROM issue348_uat_round_member_evidence
    WHERE binding_sha256=? AND round_id=? AND spreadsheet_id=? AND fingerprint=?
      AND expense_id=json_extract(?,'$['||ordinal||']') AND fixture_month=?
    ORDER BY ordinal LIMIT 101`;

const receiptKeys = [
  'job_id', 'parked_proof', 'lease_present', 'final_proof', 'final_worker', 'successor',
  'reservation_month', 'audit_count', 'claim_count', 'source_revision', 'claim_identity', 'b_reserved', 'uncertain_projection', 'fresh', 'category',
] as const satisfies readonly (keyof ReceiptRow)[];

const observationKeys = [
  'job_id', 'job_state', 'hold_reason', 'provenance_version', 'lease_generation', 'reservations',
  'epoch_state', 'admitted_operations', 'claim_relationship', 'verified_stages', 'unresolved_stages',
  'last_verified_at', 'last_verified_stage', 'workbook_claim', 'workbook_claim_phase', 'workbook_claim_reason',
] as const satisfies readonly (keyof SerialRoundObservation)[];

const receiptArgs = ({binding,roundId,workbook,fingerprint,memberExpenses,month}:Scope) =>
  [binding,roundId,workbook,fingerprint,JSON.stringify(memberExpenses),month];

async function inspectOpenRound(scope:Scope){
  const {db,roundId,workbook,fingerprint,month,memberExpenses}=scope;
  const stored=await readSerialRound(db,roundId);
  if(!stored||stored.round.state!=='OPEN'||stored.round.recovery_of!==null||stored.results.length||
    stored.binding?.spreadsheet_id!==workbook||stored.binding.fingerprint!==fingerprint||
    stored.items.length!==memberExpenses.length||stored.round.selected_count!==memberExpenses.length||
    stored.items.some((item,i)=>item.ordinal!==i))return null;
  const [receipts,observations]=await db.batch<ReceiptRow|SerialRoundObservation>([
    db.prepare(receiptSql).bind(...receiptArgs(scope)),
    db.prepare(serialRoundObservationSql).bind(roundId),
  ]);
  const rows=receipts?.results as ReceiptRow[]|undefined;
  const observed=observations?.results as SerialRoundObservation[]|undefined;
  if(!receipts?.success||!observations?.success||!rows||!observed||rows.length!==stored.items.length||
    observed.length!==rows.length||
    rows.some((row,index)=>row.job_id!==stored.items[index]?.job_id||row.job_id!==observed[index]?.job_id||!pilotUuid.test(row.job_id)||
      row.audit_count!==observed[index]?.reservations||row.audit_count>1||row.claim_count>1||
      (row.reservation_month!==null&&row.reservation_month!==month)||
      (row.successor!==null&&row.successor!==stored.items[index+1]?.job_id)||
      (row.category==='VERIFIED'&&(!digest.test(row.final_proof??'')||!pilotUuid.test(row.final_worker??'')||observed[index]?.epoch_state!=='COMPLETE'))||
      (row.category==='PARKED'&&(!digest.test(row.parked_proof??'')||row.successor===null||observed[index]?.hold_reason!=='SERIAL_PILOT_B_REVIEW'))||
      (index===0?row.audit_count!==row.b_reserved:row.audit_count!==(rows[index-1]?.successor===row.job_id?1:0))))return null;

  const members=rows.map((row,index)=>{
    const job=observed[index]!;
    const {category}=row;
    const verified=category==='VERIFIED';
    const parked=category==='PARKED';
    const missing=verified||parked?null:category==='NOT_STARTED'?'NO_RESERVATION':
      row.uncertain_projection?'EXACT_PROJECTION_READBACK':'FINAL_RECEIPT';
    const safeRead=verified?(index===0?'READ_B_FINAL_CLOSE':'READ_C_FINAL_CLOSE'):
      parked?'RECOVER_C_AFTER_PARK_B':index===0&&row.b_reserved?row.uncertain_projection==='DAILY'?'READ_B_DAILY_PROOF':
        row.uncertain_projection?'READ_B_PROJECTION_PROOF':'RECOVER_B_RESERVATION':
        index===1&&row.audit_count?row.uncertain_projection==='DAILY'?'READ_C_DAILY_PROOF':
          row.uncertain_projection?'READ_C_PROJECTION_PROOF':rows[0]?.parked_proof?'RECOVER_C_AFTER_PARK_B':'RECOVER_C_RESERVATION':null;
    return {jobId:row.job_id,ordinal:index,category,missing,nextRead:safeRead,
      reservation:row.audit_count===1?'RECORDED':'NO_RECORDED_RESERVATION',successorJobId:row.successor,
      jobState:job.job_state,epochState:job.epoch_state,lastVerifiedStage:job.last_verified_stage,
      lastVerifiedAt:job.last_verified_at,verifiedStages:job.verified_stages,admittedOperations:job.admitted_operations,
      unresolvedStage:row.uncertain_projection,unresolvedStages:job.unresolved_stages,
      claim:job.claim_relationship,claimState:job.workbook_claim,
      proofSha256:verified?row.final_proof:parked?row.parked_proof:null,
      proofWorkerVersion:verified?row.final_worker:null,closedCategory:null} as const;
  });
  const counts={VERIFIED:0,PARKED:0,RECONCILE:0,NOT_STARTED:0};
  for(const member of members)counts[member.category]++;
  return {evidence:{state:'OPEN',roundId,selected:members.length,counts,members} as const,rows,observed};
}

type OpenRound = NonNullable<Awaited<ReturnType<typeof inspectOpenRound>>>;
type OpenEvidence = OpenRound['evidence'];
type ClosedEvidence = Omit<OpenEvidence,'state'|'members'> & {
  state:'CLOSED';
  members:Array<Omit<OpenEvidence['members'][number],'closedCategory'> & {
    closedCategory:OpenEvidence['members'][number]['category'];
  }>;
};

async function readClosedRound({db,roundId,workbook,binding,fingerprint,month,memberExpenses}:Scope){
  const receipt=await db.prepare(`SELECT evidence FROM issue348_uat_round_closes
    WHERE round_id=? AND spreadsheet_id=? AND binding_sha256=? AND fingerprint=? AND fixture_month=?
      AND member_expenses=json(?)`).bind(roundId,workbook,binding,fingerprint,month,JSON.stringify(memberExpenses))
    .first<{evidence:string}>();
  return receipt ? JSON.parse(receipt.evidence) as ClosedEvidence : null;
}

export async function readUatRoundEvidence(scope:Scope){
  // Read again after the observation so a concurrent commit wins over an OPEN snapshot.
  const closed=await readClosedRound(scope);
  if(closed)return closed;
  const open=await inspectOpenRound(scope);
  return await readClosedRound(scope) ?? open?.evidence ?? null;
}

function assertSameRows<T>(
  db:D1Database, sql:string, args:readonly string[], keys:readonly (keyof T & string)[], expected:readonly T[],
){
  const fields=keys.map(key=>`'${key}',current_rows.${key}`).join(',');
  const expectedJson=JSON.stringify(expected.map(row=>Object.fromEntries(keys.map(key=>[key,row[key]]))));
  return db.prepare(`WITH current_rows AS MATERIALIZED (${sql})
    SELECT CASE WHEN json_group_array(json_object(${fields}))=json(?)
      THEN 1 ELSE json_extract('invalid','$') END AS unchanged FROM current_rows`)
    .bind(...args,expectedJson);
}

// Private UAT only. Simulate a pre-dispatch hold on the unreserved D fixture.
// No attempt, reservation, claim, provider intent or terminal evidence is created.
export async function simulateUatDReview(scope:Scope, jobId:string){
  const open=await inspectOpenRound(scope);
  if(!open)return null;
  const {evidence,rows,observed}=open;
  const [b,c,d,e]=evidence.members;
  if(evidence.selected!==4||!b||!c||!d||!e||d.jobId!==jobId||
    b.category!=='PARKED'||b.successorJobId!==c.jobId||c.category!=='VERIFIED'||
    d.category!=='NOT_STARTED'||e.category!=='NOT_STARTED'||
    rows.some(row=>row.lease_present!==0||row.claim_count!==0)||
    observed.some(job=>job.admitted_operations!==0||job.unresolved_stages!==0))return null;

  const {db,roundId}=scope;
  const update=db.prepare(`UPDATE sync_jobs SET status='REVIEW',last_error='ISSUE348_UAT_D_SIMULATED_REVIEW',
      next_attempt_at=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE job_id=? AND entity_key=? AND entity_type='EXPENSE' AND entity_version=1
      AND status='PENDING' AND attempt_count=0 AND last_error IS NULL
      AND serial_provenance_version=1 AND serial_lease_generation=0 AND lease_token IS NULL AND lease_until IS NULL
      AND EXISTS(SELECT 1 FROM serial_pilot_rounds WHERE round_id=? AND state='OPEN' AND recovery_of IS NULL)
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_round_closes WHERE round_id=?)`)
    .bind(jobId,scope.memberExpenses[2],roundId,roundId);
  await db.batch([
    assertSameRows(db,receiptSql,receiptArgs(scope),receiptKeys,rows),
    assertSameRows(db,serialRoundObservationSql,[roundId],observationKeys,observed),
    update,
    db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS changed"),
  ]);
  return readUatRoundEvidence(scope);
}

/** Persist an observation of the whole round. Existing claims and provider journals
 * stay open for exact recovery even when the round's result is sealed. */
export async function closeUatRound(scope:Scope){
  const existing=await readClosedRound(scope);
  if(existing)return existing;
  const open=await inspectOpenRound(scope);
  if(!open)return null;
  const {evidence,observed,rows}=open;
  const exactClaim=observed.find(job=>job.claim_relationship==='EXACT_EPOCH_OPERATION');
  if(rows.some(row=>row.lease_present!==0)||
    (rows.some(row=>row.claim_count!==0)&&exactClaim?.workbook_claim!=='REVIEW')||
    evidence.members.some(member=>member.category==='RECONCILE'&&
      (member.jobState!=='REVIEW'||member.reservation==='RECORDED'&&member.claim!=='EXACT_EPOCH_OPERATION')))return null;

  const {db,roundId,workbook,binding,fingerprint,month,memberExpenses}=scope;
  const result:ClosedEvidence={...evidence,state:'CLOSED',members:evidence.members.map(member=>
    ({...member,closedCategory:member.category}))};
  try{
    await db.batch([
      assertSameRows(db, receiptSql, receiptArgs(scope), receiptKeys, rows),
      assertSameRows(db, serialRoundObservationSql, [roundId], observationKeys, observed),
      db.prepare(`INSERT INTO issue348_uat_round_closes
        (round_id,spreadsheet_id,binding_sha256,fingerprint,fixture_month,member_expenses,evidence,closed_at)
        VALUES(?,?,?,?,?,json(?),json(?),strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(
        roundId,workbook,binding,fingerprint,month,JSON.stringify(memberExpenses),JSON.stringify(result)),
    ]);
  }catch(error){
    // Failure can mean either rollback or a committed close whose ACK was lost.
    // Leave the outcome unknown unless a retained receipt proves it.
    const recovered=await readClosedRound(scope);
    if(recovered)return recovered;
    throw error;
  }
  const closed=await readClosedRound(scope);
  if(!closed)throw Error('ROUND_CLOSE_UNVERIFIED');
  return closed;
}
