import detailProfile from './issue348-detail-profile.cjs';
// Production release operations for .github/workflows/prod-release-migrate-deploy.yml
// (#299). One operation per run, each confirmed by an exact text that is
// derived from the live state, so a stale or mistyped request stops before it
// writes anything:
//   preflight        PREFLIGHT <sha7>  (no D1 or Worker write; proves the
//                    token can read every input and write/read private R2)
//   review_fingerprint  FINGERPRINT <sha7>  (read-only; prints only the
//                    SHA-256 that CONTINUOUS_CUTOVER_REVIEW_FINGERPRINT needs)
//   migrate          MIGRATE <sha7> FROM <ledger head prefix> TO <last file prefix>
//   deploy           DEPLOY <sha7> CHANGES <sorted var names that change | NONE>
//   rollback_worker  ROLLBACK <sha7> BEFORE RUN <deploy run id>
// The repository is public. Output is limited to fixed status lines, migration
// file names, var names (already public in wrangler.jsonc) and SHA-256 hashes
// of Worker version ids. Wrangler output, version ids, URLs and var values are
// never printed. The version a deploy replaced is stored in the private R2
// bucket before the deploy, so rollback_worker can name it exactly.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {localMigrations,pendingMigrations,sha256Hex} from './prod-ops-snapshot.mjs';
import {HISTORICAL_BACKUP_MAX_AGE_MS,HISTORICAL_DAILY_PIN,historicalBackupFresh,parseProbeEvidence,runHistoricalDailyProbe,settlementDigest} from './prod-historical-daily-probe.mjs';
import {requireVerifiedBackup} from './prod-monthly-report.mjs';
import {runNormalPilot} from './prod-normal-queue-pilot.mjs';
import {verifyVersion} from './issue248-version-proof.mjs';

export const DB='malipang-v5-2',WORKER='malipang-backend-v5-2',BUCKET='malipang-private-backups',RECORD_PREFIX='release-versions/';
const MIGRATION=/^\d{4}_[a-z0-9_]{1,80}\.sql$/;
const VERSION_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VAR_NAME=/^[A-Z][A-Z0-9_]{0,63}$/;
const RUN_ID=/^[1-9][0-9]{0,19}$/;
const DIGEST=/^[0-9a-f]{64}$/;
const SETTLEMENT_PIN='EXACT_DAILY_HISTORICAL_SETTLEMENT_SHA256';
const BRIDGE_PIN='HISTORICAL_SERIAL_ROOT_WORKER_VERSION';
const HELD_RAW_PIN='SERIAL_HELD_RAW_RECOVERY_SHA256';
const UNDO_PIN='PRE_CUTOVER_UNDO_RECOVERY_SHA256';
const EXPENSE_ADMISSION_PIN='HISTORICAL_EXPENSE_RECOVERY_SHA256';
const issue348RoundFlags={
  ISSUE348_ROUND_B_DAILY_PROOF_ENABLED:'true',
  ISSUE348_ROUND_B_DAILY_READY_ENABLED:'true',
  ISSUE348_ROUND_B_DETAIL_ADMISSION_ENABLED:'true',
  ISSUE348_ROUND_B_DETAIL_CONTINUATION_ENABLED:'true',
  ISSUE348_ROUND_B_DETAIL_LEDGER_ENABLED:'true',
  ISSUE348_ROUND_B_DETAIL_PAUSE_ENABLED:'true',
  ISSUE348_ROUND_B_DETAIL_PROOF_ENABLED:'true',
  ISSUE348_ROUND_B_DETAIL_READY_ENABLED:'true',
  ISSUE348_ROUND_B_FINAL_ADMISSION_ENABLED:'true',
  ISSUE348_ROUND_B_FINAL_CLOSE_ENABLED:'true',
  ISSUE348_ROUND_B_FINAL_PAUSE_ENABLED:'true',
  ISSUE348_ROUND_B_FINAL_PROOF_ENABLED:'true',
  ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED:'true',
  ISSUE348_ROUND_B_RAW_LEDGER_ENABLED:'true',
  ISSUE348_ROUND_B_RAW_PAUSE_ENABLED:'true',
  ISSUE348_ROUND_B_RAW_PROOF_ENABLED:'true',
  ISSUE348_ROUND_B_RAW_READY_ENABLED:'true',
  ISSUE348_ROUND_B_RESERVATION_ENABLED:'true',
  ISSUE348_ROUND_CLOSE_ENABLED:'true',
  ISSUE348_ROUND_C_AFTER_B_ADOPTION_ENABLED:'true',
  ISSUE348_ROUND_C_AFTER_B_ENABLED:'true',
  ISSUE348_ROUND_C_DAILY_ENABLED:'true',
  ISSUE348_ROUND_C_DAILY_PROOF_ENABLED:'true',
  ISSUE348_ROUND_C_DAILY_READY_ENABLED:'true',
  [detailProfile.group]:'true',
  ISSUE348_ROUND_C_FINAL_ADMISSION_ENABLED:'true',
  ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED:'true',
  ISSUE348_ROUND_C_FROM_PARK_ENABLED:'true',
  ISSUE348_ROUND_C_PARK_ADOPTION_ENABLED:'true',
  ISSUE348_ROUND_C_PARK_BRIDGE_ENABLED:'true',
  ISSUE348_ROUND_C_PAUSE_ENABLED:'true',
  ISSUE348_ROUND_C_RAW_ADMISSION_ENABLED:'true',
  ISSUE348_ROUND_C_RAW_LEDGER_ENABLED:'true',
  ISSUE348_ROUND_C_RAW_PAUSE_ENABLED:'true',
  ISSUE348_ROUND_C_RAW_PROOF_ENABLED:'true',
  ISSUE348_ROUND_C_RAW_READY_ENABLED:'true',
  ISSUE348_ROUND_MIXED_CLOSE_ENABLED:'true',
  ISSUE348_ROUND_OPEN_ENABLED:'true',
  ISSUE348_ROUND_ORIGIN_ENABLED:'true',
  ISSUE348_ROUND_READ_ENABLED:'true',
  ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',
};
const issue348BaseFlags={
  APP_ENV:'production',RUNTIME_MODE:'production',MONTHLY_REPORT_OPERATOR_ENABLED:'true',
  STABLE_RECOVERY_GATE_ENABLED:'false',SHEETS_SYNC_ENABLED:'true',STABLE_PHASE1_ENABLED:'true',
  STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',
};
const undoProfileFlags={MONTHLY_REPORT_OPERATOR_ENABLED:'false',STABLE_RECOVERY_GATE_ENABLED:'true'};
const undoChanges=[UNDO_PIN,...Object.keys(undoProfileFlags)].sort().join(',');
const expenseAdmissionChanges=[EXPENSE_ADMISSION_PIN,...Object.keys(undoProfileFlags)].sort().join(',');
const require=createRequire(import.meta.url);
const settlementFlags={EXACT_DAILY_SETTLEMENT_ENABLED:'true',MONTHLY_REPORT_OPERATOR_ENABLED:'false',STABLE_RECOVERY_GATE_ENABLED:'true'};
const settlementChanges=[SETTLEMENT_PIN,...Object.keys(settlementFlags)].sort().join(',');
const PILOT_FLAG='CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED';
const NORMAL_RECOVERY_FLAG='CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED';
const pilotFlags={[NORMAL_RECOVERY_FLAG]:'false',[PILOT_FLAG]:'true'};
const pilotChanges=Object.keys(pilotFlags).sort().join(',');
const pilotCompetingOperators=['CONTINUOUS_PROVIDER_CANARY_ENABLED','UNWRITTEN_EXPENSE_AUTO_CANCEL_ENABLED',
  'CONTINUOUS_REVOKE_REVIEW_RUNNER_ENABLED','CONTINUOUS_EXPIRED_REVOKE_PHASE_ENABLED',
  'CONTINUOUS_UNDO_SERIALIZATION_ENABLED','CONTINUOUS_CANCEL_FINANCIAL_FINGERPRINT_ENABLED',
  'EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED','EXPENSE_PROVIDER_DIAGNOSTIC_ENABLED',
  'SERIAL_ATTESTED_HANDOFF_ENABLED','SERIAL_JOB_PROVENANCE_ENABLED','SERIAL_SOURCE_PROVENANCE_ENABLED',
  'SERIAL_PILOT_HOLD_ENABLED','SERIAL_MOCK_CLASSIFICATION_ENABLED','SERIAL_MOCK_CONTINUATION_ENABLED',
  'SERIAL_MOCK_FINAL_COMPLETION_ENABLED'];
const competingOperators=[NORMAL_RECOVERY_FLAG,PILOT_FLAG,
  'CONTINUOUS_REVIEW_CLOSE_ENABLED','CONTINUOUS_REVOKE_REVIEW_CLOSE_ENABLED','CONTINUOUS_NOTICE_DISPATCH_ENABLED',
  'CONTINUOUS_PUBLICATION_ENABLED','CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED','CONTINUOUS_CANARY_OPERATOR_ENABLED',
  'CANARY_UNWRITTEN_RECOVERY_ENABLED','CONTINUOUS_CUTOVER_OPERATOR_ENABLED','CONTINUOUS_CUTOVER_PREWRITE_REVIEW_ENABLED',
  'CONTINUOUS_VIEWS_INCIDENT_RECOVERY_ENABLED'];
const heldDailyStateSql=state=>`SELECT
  (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='admin_audit' AND name IN
    ('issue296_historical_daily_audit_no_update','issue296_historical_daily_audit_no_delete','issue296_historical_daily_audit_no_replace')) AS guards,
  (SELECT count(*) FROM stable_projection_writes p JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id
    AND c.operation_token=p.operation_token WHERE c.state='REVIEW' AND c.phase='OPERATION'
    AND c.review_reason='INSERT_DAILY_SNAPSHOT_UNVERIFIED' AND p.entity_type='EXPENSE' AND p.projection='DAILY' AND p.state='${state}') AS held_daily,
  (SELECT count(*) FROM stable_workbook_claims) AS claims,
  (SELECT count(*) FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW')) AS epochs,
  ((SELECT count(*) FROM sync_jobs WHERE status='PROCESSING') + (SELECT count(*) FROM staff_config_sync_outbox WHERE status='PROCESSING')) AS processing,
  (SELECT count(*) FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW')) AS owner_ops`;
const settlementStateSql=`${heldDailyStateSql('IN_FLIGHT')},
  (SELECT count(*) FROM admin_audit WHERE action IN ('ISSUE296_HISTORICAL_DAILY_SETTLED','ISSUE296_PAUSED_NOTICE_HANDOVER')) AS audits`;
const pilotStateSql=`${heldDailyStateSql('VERIFIED')},
  (SELECT count(*) FROM admin_audit WHERE action='ISSUE296_HISTORICAL_DAILY_SETTLED') AS audits,
  (SELECT count(*) FROM admin_audit WHERE action IN ('ISSUE296_PAUSED_NOTICE_HANDOVER','ISSUE296_SERIAL_EXPENSE_HANDOVER')) AS handoffs`;
const bridgeStateSql=`${heldDailyStateSql('VERIFIED')},
  (SELECT count(*) FROM admin_audit WHERE action='ISSUE296_HISTORICAL_DAILY_SETTLED') AS audits,
  (SELECT count(*) FROM admin_audit WHERE action='ISSUE296_PAUSED_NOTICE_HANDOVER') AS bridge_root,
  (SELECT count(*) FROM admin_audit WHERE action='ISSUE296_SERIAL_EXPENSE_HANDOVER') AS bridge_children,
  (EXISTS(SELECT 1 FROM stable_recovery_operations WHERE state='ADMITTED')
    OR EXISTS(SELECT 1 FROM stable_projection_writes WHERE state<>'VERIFIED')
    OR EXISTS(SELECT 1 FROM stable_expense_cancellation_writes WHERE state<>'VERIFIED')
    OR EXISTS(SELECT 1 FROM continuous_publication_intents WHERE state='IN_FLIGHT')
    OR EXISTS(SELECT 1 FROM continuous_notice_dispatches WHERE state IN ('PENDING','RUNNING'))) AS bridge_writes`;
// Only provider-verified, syntactically validated Worker IDs are interpolated.
// Private incident fields leave Wrangler only through the subprocess pipe.
export function heldRawStateSql(prior,root,unrecorded429=false){
 if(!VERSION_ID.test(prior??'')||!VERSION_ID.test(root??'')||prior===root)
   stop('SERIAL_HELD_RAW_RECOVERY_CONFIG_DRIFT');
 return `WITH RECURSIVE held_raw_lineage(id,job_id,fingerprint,book,old_token) AS (
 SELECT id,entity_key,reason,json_extract(before_json,'$.book'),json_extract(before_json,'$.oldToken')
 FROM admin_audit WHERE action='ISSUE296_PAUSED_NOTICE_HANDOVER' AND json_type(after_json,'$.roundId') IS NULL
  AND json_extract(after_json,'$.version')='${root}' AND id='issue296:parked:'||json_extract(before_json,'$.oldToken')
 UNION ALL
 SELECT a.id,a.entity_key,a.reason,h.book,h.old_token
 FROM held_raw_lineage h JOIN admin_audit a ON a.id='issue296:serial:'||h.job_id
  AND a.action='ISSUE296_SERIAL_EXPENSE_HANDOVER' AND a.reason=h.fingerprint
  AND json_extract(a.before_json,'$.predecessorJobId')=h.job_id
  AND json_extract(a.before_json,'$.book')=h.book AND json_extract(a.before_json,'$.oldToken')=h.old_token
  AND json_type(a.after_json,'$.roundId') IS NULL AND json_extract(a.after_json,'$.version')='${prior}'
 LIMIT 1001
)
 SELECT j.job_id,a.reason AS fingerprint,json_extract(a.after_json,'$.version') AS worker_version,
  ep.epoch_id,c.operation_token,c.notice_stamp,c.notice_identity${unrecorded429?',c.created_at AS claim_created_at,op.admitted_at':''}
 FROM held_raw_lineage h JOIN admin_audit a ON a.id=h.id AND a.action='ISSUE296_SERIAL_EXPENSE_HANDOVER'
 JOIN stable_recovery_epochs ep ON ep.epoch_id=json_extract(a.after_json,'$.epoch') AND ep.spreadsheet_id=h.book
  AND ep.state='ARMED' AND ep.target_type='EXPENSE' AND ep.target_version=1
 JOIN sync_jobs j ON j.job_id=h.job_id AND j.entity_type=ep.target_type AND j.entity_key=ep.target_key
  AND j.entity_version=ep.target_version AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW'
  AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
 JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status='CONFIRMED'
 JOIN continuous_normal_recovery_admissions n ON n.epoch_id=ep.epoch_id AND n.spreadsheet_id=ep.spreadsheet_id
  AND n.expense_id=j.entity_key AND n.source_version=j.entity_version
 JOIN stable_workbook_claims c ON c.spreadsheet_id=ep.spreadsheet_id AND c.state='REVIEW' AND c.phase='BEGIN_NOTICE'
  AND ${unrecorded429
    ?"c.review_reason='STABLE_NOTICE_READ:HTTP_429' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL"
    :"c.review_reason='STABLE_NOTICE_UNVERIFIED' AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL"}
 JOIN stable_recovery_operations op ON op.operation_token=c.operation_token AND op.epoch_id=ep.epoch_id AND op.state='ADMITTED'
  ${unrecorded429?`AND c.created_at=strftime('%Y-%m-%dT%H:%M:%fZ',c.created_at)
  AND op.admitted_at=strftime('%Y-%m-%dT%H:%M:%fZ',op.admitted_at)
  AND c.updated_at=strftime('%Y-%m-%dT%H:%M:%fZ',c.updated_at)
  AND c.created_at<=op.admitted_at AND op.admitted_at<c.updated_at
  AND round((julianday(op.admitted_at)-julianday(c.created_at))*86400000) BETWEEN 0 AND 5000`:''}
 JOIN stable_projection_writes p ON p.spreadsheet_id=c.spreadsheet_id AND p.entity_type=j.entity_type
  AND p.entity_id=j.entity_key AND p.source_version=j.entity_version AND p.projection='DAILY' AND p.state='VERIFIED'
 JOIN stable_recovery_operations done ON done.epoch_id=ep.epoch_id AND done.operation_token=p.operation_token
  AND done.operation_token<>op.operation_token AND done.state='VERIFIED' AND done.verified_at<=op.admitted_at
 JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type
  AND i.entity_id=p.entity_id AND i.projection=p.projection AND i.source_version=p.source_version
  AND i.source_digest=p.source_digest AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name
 JOIN continuous_daily_write_evidence d ON d.spreadsheet_id=p.spreadsheet_id AND d.entity_id=p.entity_id
  AND d.source_version=p.source_version AND d.source_digest=p.source_digest
  AND d.operation_token=p.operation_token AND d.sheet_id=p.sheet_id AND d.sheet_name=p.sheet_name
 JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.sheet_id
  AND m.operation_token=d.operation_token AND m.entity_id=d.entity_id AND m.source_version=d.source_version AND m.marker=d.marker
 WHERE a.action='ISSUE296_SERIAL_EXPENSE_HANDOVER'
  AND (SELECT count(*) FROM admin_audit WHERE action='ISSUE296_PAUSED_NOTICE_HANDOVER')=1
  AND (SELECT count(*) FROM held_raw_lineage)=(SELECT count(*) FROM admin_audit
                                           WHERE action IN ('ISSUE296_PAUSED_NOTICE_HANDOVER','ISSUE296_SERIAL_EXPENSE_HANDOVER'))
  AND (SELECT count(DISTINCT job_id) FROM held_raw_lineage)=(SELECT count(*) FROM held_raw_lineage)
  AND (SELECT count(*) FROM held_raw_lineage)<1001
  AND NOT EXISTS(SELECT 1 FROM admin_audit child WHERE child.action='ISSUE296_SERIAL_EXPENSE_HANDOVER'
                  AND json_extract(child.before_json,'$.predecessorJobId')=j.job_id)
  AND (SELECT count(*) FROM stable_workbook_claims)=1
  AND (SELECT count(*) FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))=1
  AND (SELECT count(*) FROM stable_recovery_operations WHERE state='ADMITTED')=1
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.status='PROCESSING'
                  OR (other.entity_type='EXPENSE' AND other.entity_key=j.entity_key AND other.entity_version<>j.entity_version))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.status='OPEN'
                  AND f.job_key='EXPENSE:'||j.entity_key||':1')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.state<>'VERIFIED' OR x.operation_token=c.operation_token
                  OR (x.spreadsheet_id=c.spreadsheet_id AND x.entity_type='EXPENSE'
                      AND (x.entity_id=j.entity_key OR substr(x.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|')
                      AND NOT(x.entity_id=j.entity_key AND x.projection='DAILY')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes x WHERE x.state<>'VERIFIED' OR x.operation_token=c.operation_token
                  OR (x.spreadsheet_id=c.spreadsheet_id AND (x.entity_id=j.entity_key OR substr(x.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|')))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.operation_token=c.operation_token
                  OR (x.spreadsheet_id=c.spreadsheet_id AND (x.entity_id=j.entity_key OR substr(x.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|')))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations x WHERE x.operation_token=c.operation_token)
  AND NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents x WHERE x.state IN ('IN_FLIGHT','REVIEW') OR x.claim_token=c.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches x WHERE x.state IN ('PENDING','RUNNING') OR x.operation_token=c.operation_token)
 LIMIT 2`;
}

/** A refusal with a fixed code; nothing from the input or tools is echoed. */
export class ReleaseStop extends Error{constructor(code){super(code);this.name='ReleaseStop';}}
const stop=code=>{throw new ReleaseStop(code);};
const short=sha=>{if(!/^[0-9a-f]{40}$/.test(sha??''))stop('EXPECTED_SHA_INVALID');return sha.slice(0,7);};
function verifyProbeLedger(applied,local){
  if(applied.length!==local.length||applied.some((name,i)=>name!==local[i]))stop('HISTORICAL_PROBE_LEDGER_MISMATCH');
}

const activationError=(activation,suffix)=>`${isHeldRaw(activation)||isFencedRecovery(activation)||isIssue348Round(activation)?'':'HISTORICAL_'}${activation.mode.toUpperCase()}_${suffix}`;
const isBridge=activation=>activation?.mode==='serial_bridge';
const isHeldRaw=activation=>activation?.mode==='serial_held_raw_recovery';
const isUndoRecovery=activation=>activation?.mode==='pre_cutover_undo_recovery';
const isExpenseAdmission=activation=>activation?.mode==='historical_expense_recovery';
const isFencedRecovery=activation=>isUndoRecovery(activation)||isExpenseAdmission(activation);
const isIssue348Round=activation=>activation?.mode==='issue348_round';
const canonicalTime=value=>typeof value==='string'&&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;

function verifyHeldRawState(run,activation){
  const invalid=activationError(activation,'STATE_UNVERIFIED'),{prior,root}=activation.heldRawScope;
  const read=unrecorded429=>{
    let result;
    try{result=JSON.parse(run(['d1','execute',DB,'--remote','--json','--command',heldRawStateSql(prior,root,unrecorded429)]));}catch{stop(invalid);}
    if(!Array.isArray(result)||result.length!==1||result[0]?.success!==true||!Array.isArray(result[0]?.results))stop(invalid);
    return result[0].results;
  };
  const saved=read(false),unrecorded429=saved.length===0;
  const rows=unrecorded429?read(true):saved,r=rows[0];
  if(rows.length!==1||!r||Object.keys(r).length!==(unrecorded429?9:7)||
     typeof r.job_id!=='string'||!VERSION_ID.test(r.job_id.replace(/^sync_/,''))||
     !DIGEST.test(r.fingerprint??'')||r.worker_version!==prior||
     typeof r.epoch_id!=='string'||!r.epoch_id.startsWith('normal_pilot296_')||!VERSION_ID.test(r.epoch_id.slice(16))||
     !VERSION_ID.test(r.operation_token??''))stop(invalid);
  let domain,noticeEvidence;
  if(unrecorded429){
    if(r.notice_stamp!==null||r.notice_identity!==null||!canonicalTime(r.claim_created_at)||!canonicalTime(r.admitted_at))stop(invalid);
    const elapsed=Date.parse(r.admitted_at)-Date.parse(r.claim_created_at);
    if(elapsed<0||elapsed>5000)stop(invalid);
    domain='MP296_SERIAL_HELD_RAW_429_V1';
    noticeEvidence=[r.claim_created_at,r.admitted_at];
  }else{
    if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(r.notice_stamp??'')||
       typeof r.notice_identity!=='string'||r.notice_identity.length<1||r.notice_identity.length>1024)stop(invalid);
    domain='MP296_SERIAL_HELD_RAW_V1';
    noticeEvidence=[r.notice_stamp,r.notice_identity];
  }
  const proof=sha256Hex(JSON.stringify([domain,r.job_id,r.fingerprint,r.worker_version,r.epoch_id,r.operation_token,...noticeEvidence]));
  if(proof!==activation.heldRawPin)stop(invalid);
}

function verifyActivationLedger(applied,local,activation){
  if(isIssue348Round(activation)){
    if(!local.includes('0129_issue348_b_daily_dispatch_approval.sql')||
       !local.includes('0130_issue348_c_park_recurring_detail.sql')||applied.length!==local.length||
       applied.some((name,i)=>name!==local[i]))stop(activationError(activation,'LEDGER_MISMATCH'));
    return;
  }
  const approvedTail=['0068_issue296_historical_daily_audit.sql','0069_issue348_scoped_round_results.sql',
    '0070_issue348_scoped_round_open.sql','0071_issue348_scoped_round_legacy_fence.sql',
    '0072_issue348_scoped_round_retirement.sql','0073_issue348_release_b_reservation.sql',
    '0074_issue348_release_b_writer_grants.sql','0075_issue348_release_b_failure_fence.sql','0076_issue348_release_b_adoption.sql',
    '0077_issue348_release_b_daily_intent.sql','0078_issue348_release_c_park.sql',
    '0079_issue348_release_b_daily_proof.sql','0080_issue348_release_c_adoption.sql',
    '0081_issue348_release_b_daily_ready.sql','0082_issue348_release_b_raw_admission.sql',
    '0083_issue348_release_b_raw_pause.sql','0084_issue348_release_b_raw_ledger.sql','0085_issue348_release_b_raw_proof.sql',
    '0086_issue348_release_b_raw_ready.sql','0087_issue348_release_b_detail_admission.sql',
    '0088_issue348_release_b_detail_pause.sql','0089_issue348_release_b_detail_ledger.sql',
    '0090_issue348_release_b_detail_proof.sql','0091_issue348_release_b_detail_ready.sql',
    '0092_issue348_release_b_detail_continuation.sql','0093_issue348_release_b_final_admission.sql',
    '0094_issue348_release_b_final_pause.sql','0095_issue348_release_b_final_proof.sql','0096_issue348_release_b_final_close.sql',
     '0097_issue348_release_c_after_b.sql','0098_issue348_release_c_pause.sql',
     '0099_issue348_release_c_after_b_adoption.sql','0100_issue348_release_c_daily_intent.sql',
     '0101_issue348_release_c_daily_proof.sql','0102_issue348_release_c_daily_ready.sql',
     '0103_issue348_release_c_raw_admission.sql','0104_issue348_release_c_raw_pause.sql','0105_issue348_release_c_raw_ledger.sql','0106_issue348_release_c_raw_proof.sql','0107_issue348_release_c_raw_ready.sql','0108_issue348_release_c_detail_admission.sql','0109_issue348_release_c_detail_pause.sql','0110_issue348_release_c_detail_ledger.sql','0111_issue348_release_c_detail_proof.sql','0112_issue348_release_c_detail_ready.sql','0113_issue348_release_c_detail_continuation.sql','0114_issue348_release_c_detail_recurring_pause.sql','0115_issue348_release_c_detail_recurring_ledger.sql','0116_issue348_release_c_final_admission.sql','0117_issue348_release_c_final_notice.sql','0118_issue348_release_c_final_close.sql','0119_issue348_release_c_detail_recurring_ready.sql','0120_issue348_release_round_mixed_close.sql','0121_issue348_release_c_park_bridge.sql','0122_issue348_release_c_park_execution.sql','0123_issue348_release_c_detail_recurring_continuation.sql','0124_issue348_release_c_final_recurring.sql',
     '0125_issue348_round_origin_settlement.sql','0126_issue348_protected_round_close.sql','0127_issue348_round_open_approval.sql','0128_issue348_b_adoption_approval.sql','0129_issue348_b_daily_dispatch_approval.sql',
     '0130_issue348_c_park_recurring_detail.sql'];
  const start=local.indexOf(approvedTail[0]);
  const approvedHead=start>=0&&local.slice(start).every((name,i)=>name===approvedTail[i]);
  if(!approvedHead||applied.length!==local.length||
     applied.some((name,i)=>name!==local[i]))stop(activationError(activation,'LEDGER_MISMATCH'));
}

async function verifyActivationState(run,activation,readBridgeProof=true){
  // Issue #348's operator verifies the exact job, evidence and per-stage grant.
  if(isIssue348Round(activation))return;
  if(isHeldRaw(activation)){verifyHeldRawState(run,activation);return;}
  if(isUndoRecovery(activation)){await verifyUndoRecoveryState(run,activation);return;}
  if(isExpenseAdmission(activation)){
    const sql=`SELECT (SELECT count(*) FROM stable_workbook_claims) AS claims,
      (SELECT count(*) FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW')) AS epochs,
      (SELECT count(*) FROM sync_jobs WHERE status='PROCESSING') AS processing,
      (SELECT count(*) FROM continuous_daily_cutovers WHERE state='ACTIVE') AS cutovers`;
    let result;
    try{result=JSON.parse(run(['d1','execute',DB,'--remote','--json','--command',sql]));}
    catch{stop(activationError(activation,'STATE_UNVERIFIED'));}
    const row=result?.[0]?.results?.[0];
    if(!Array.isArray(result)||result.length!==1||result[0]?.success!==true||result[0].results?.length!==1||
       row?.claims!==0||row.epochs!==0||row.processing!==0||row.cutovers!==1)stop(activationError(activation,'STATE_UNVERIFIED'));
    return;
  }
  const {mode,inspect}=activation;
  const pilot=mode==='pilot',bridge=isBridge(activation);
  const invalid=activationError(activation,'STATE_UNVERIFIED');
  let result;
  const sql=bridge?bridgeStateSql:pilot?pilotStateSql:settlementStateSql;
  try{result=JSON.parse(run(['d1','execute',DB,'--remote','--json','--command',sql]));}catch{stop(invalid);}
  const rows=result?.[0]?.results,row=rows?.[0];
  if(result?.[0]?.success!==true||!Array.isArray(rows)||rows.length!==1||row?.guards!==3||
     row.held_daily!==(bridge?0:1)||row.claims!==(bridge?0:1)||row.epochs!==0||row.processing!==0||
     row.owner_ops!==0||row.audits!==(pilot||bridge?1:0)||(pilot&&row.handoffs!==0)||
     (bridge&&(!Array.isArray(result)||result.length!==1||row.bridge_root!==1||row.bridge_children!==0||row.bridge_writes!==0)))stop(invalid);
  if(pilot||(bridge&&readBridgeProof)){
    // The pinned Worker checks the exact incident and audit. The bridge additionally reads back completed B.
    let outcome;
    try{outcome=await inspect();}catch{/* The remote response is private. */}
    if(outcome!==(bridge?'PILOT_HISTORICAL_PROJECTIONS_MATCHED':'VERIFIED'))
      stop(activationError(activation,'EVIDENCE_UNVERIFIED'));
  }
}

function verifyActivationBindings(live,vars,changes,activation){
  if(isIssue348Round(activation)){
    if(changes.some(name=>!Object.hasOwn(issue348RoundFlags,name))||
       [...live].some(([name,value])=>Object.hasOwn(issue348RoundFlags,name)&&value!=='true'&&value!=='false'))
      stop(activationError(activation,'CONFIG_DRIFT'));
    return;
  }
  if(isHeldRaw(activation)){
    if(changes.join(',')!==HELD_RAW_PIN)stop(activationError(activation,'CONFIG_DRIFT'));
    return;
  }
  if(isFencedRecovery(activation)){
    if(changes.join(',')!==(isUndoRecovery(activation)?undoChanges:expenseAdmissionChanges))stop(activationError(activation,'CONFIG_DRIFT'));
    return;
  }
  const pilot=activation.mode==='pilot',bridge=isBridge(activation);
  const off=value=>value===undefined||value==='false';
  const competing=competingOperators.some(name=>{
    if(name===PILOT_FLAG&&bridge)return live.get(name)!=='true';
    return !off(name===PILOT_FLAG&&pilot?live.get(name):vars[name]);
  });
  const unsafePilot=(pilot||bridge)&&(pilotCompetingOperators.some(name=>!off(vars[name]))||
    ['SHEETS_SYNC_ENABLED','STABLE_PHASE1_ENABLED','STABLE_SHEETS_PACING_ENABLED','STABLE_CANCELLATION_PREIMAGE_ENABLED',
      'CONTINUOUS_DAILY_ENABLED'].some(name=>vars[name]!=='true')||vars.CONTINUOUS_DAILY_SHEET!=='รายวันต่อเนื่อง_แบบร่าง');
  if(changes.join(',')!==(bridge?BRIDGE_PIN:pilot?pilotChanges:settlementChanges)||competing||unsafePilot||
     (pilot&&!off(live.get(NORMAL_RECOVERY_FLAG)))||
     (!pilot&&!bridge&&live.has(SETTLEMENT_PIN)))stop(activationError(activation,'CONFIG_DRIFT'));
}

function verifyActivationWorker(version,activation){
  if(sha256Hex(version)!==activation.workerHash)stop(activationError(activation,'WORKER_CHANGED'));
}

function withBridgeBinding(run,config,prior,activation){
  if(Object.hasOwn(config.vars??{},BRIDGE_PIN))stop(activationError(activation,'CONFIG_DRIFT'));
  return {
    config:{...config,vars:{...config.vars,[BRIDGE_PIN]:prior}},
    run:(args,options)=>run(args[0]==='deploy'?[...args,'--var',`${BRIDGE_PIN}:${prior}`]:args,options),
  };
}

function withHeldRawBinding(run,config,live,prior,activation){
  const invalid=activationError(activation,'CONFIG_DRIFT');
  const root=live.get(BRIDGE_PIN),receipt=live.get(HISTORICAL_DAILY_PIN),settlement=live.get(SETTLEMENT_PIN);
  if(Object.hasOwn(config.vars??{},HELD_RAW_PIN)||!VERSION_ID.test(root??'')||root===prior||
     !DIGEST.test(receipt??'')||!DIGEST.test(settlement??''))stop(invalid);
  const profile={...settlementFlags,...pilotFlags,[BRIDGE_PIN]:root,[HISTORICAL_DAILY_PIN]:receipt,[SETTLEMENT_PIN]:settlement};
  if(varChanges(live,{...config.vars,...profile}).length!==0||
     [...competingOperators.filter(name=>name!==PILOT_FLAG),...pilotCompetingOperators]
       .some(name=>live.has(name)&&live.get(name)!=='false')||
     ['SHEETS_SYNC_ENABLED','STABLE_PHASE1_ENABLED','STABLE_SHEETS_PACING_ENABLED','STABLE_CANCELLATION_PREIMAGE_ENABLED',
       'CONTINUOUS_DAILY_ENABLED'].some(name=>live.get(name)!=='true')||live.get('CONTINUOUS_DAILY_SHEET')!=='รายวันต่อเนื่อง_แบบร่าง')stop(invalid);
  activation.heldRawScope={prior,root};
  const overrides={...profile,[HELD_RAW_PIN]:activation.heldRawPin};
  const flags=Object.entries(overrides).flatMap(([key,value])=>['--var',`${key}:${value}`]);
  return {
    config:{...config,vars:{...config.vars,...overrides}},
    run:(args,options)=>run(args[0]==='deploy'?[...args,...flags]:args,options),
  };
}

async function verifyUndoRecoveryState(run,activation){
  const invalid=activationError(activation,'STATE_UNVERIFIED');
  try{
    // Built from this exact checkout before production credentials are exposed.
    const {exactUndoClaimSql,exactUndoClaimFingerprint}=require('../dist/admin/exact-pre-cutover-undo-claim.js');
    if((exactUndoClaimSql.match(/\?/g)||[]).length!==1||!exactUndoClaimSql.includes('c.spreadsheet_id=?'))stop(invalid);
    const sql=exactUndoClaimSql.replace('c.spreadsheet_id=?',
      'c.spreadsheet_id=(SELECT spreadsheet_id FROM stable_workbook_claims LIMIT 1)')+' LIMIT 2';
    const result=JSON.parse(run(['d1','execute',DB,'--remote','--json','--command',sql]));
    const rows=result?.[0]?.results;
    if(!Array.isArray(result)||result.length!==1||result[0]?.success!==true||!Array.isArray(rows)||rows.length!==1||
       await exactUndoClaimFingerprint(rows[0])!==activation.undoPin)stop(invalid);
  }catch{stop(invalid);}
}

function withFencedRecoveryBinding(run,config,live,activation){
  const vars=config.vars??{},invalid=activationError(activation,'CONFIG_DRIFT');
  const pin=isUndoRecovery(activation)?UNDO_PIN:EXPENSE_ADMISSION_PIN;
  const value=isUndoRecovery(activation)?activation.undoPin:activation.expensePin;
  if(!DIGEST.test(value??'')||Object.hasOwn(vars,UNDO_PIN)||Object.hasOwn(vars,EXPENSE_ADMISSION_PIN)||
     varChanges(live,vars).length!==0||vars.STABLE_RECOVERY_GATE_ENABLED!=='false'||
     vars.MONTHLY_REPORT_OPERATOR_ENABLED!=='true'||
     (isExpenseAdmission(activation)&&vars.STABLE_REDRIVE_HOLD_ENABLED!=='true')||
     [...competingOperators,...pilotCompetingOperators,SETTLEMENT_PIN,BRIDGE_PIN,HELD_RAW_PIN,HISTORICAL_DAILY_PIN]
        .some(name=>live.has(name)&&live.get(name)!=='false')||
     ['SHEETS_SYNC_ENABLED','STABLE_PHASE1_ENABLED','STABLE_SCOPED_REVIEW_ENABLED','STABLE_SHEETS_PACING_ENABLED',
      'STABLE_CANCELLATION_PREIMAGE_ENABLED','CONTINUOUS_DAILY_ENABLED'].some(name=>vars[name]!=='true'))stop(invalid);
  const overrides={...undoProfileFlags,[pin]:value};
  const flags=Object.entries(overrides).flatMap(([key,value])=>['--var',`${key}:${value}`]);
  return {
    config:{...config,vars:{...vars,...overrides}},
    run:(args,options)=>run(args[0]==='deploy'?[...args,...flags]:args,options),
  };
}

function withIssue348RoundBinding(run,config,activation){
  const invalid=activationError(activation,'CONFIG_DRIFT'),vars=config.vars??{};
  const databases=config.d1_databases?.filter(database=>database.binding==='DB');
  if(databases?.length!==1||databases[0].database_name!==DB||!VERSION_ID.test(databases[0].database_id??'')||
     Object.entries(issue348BaseFlags).some(([name,value])=>vars[name]!==value)||
     detailProfile.stages.some(name=>Object.hasOwn(vars,name))||
     Object.entries(vars).some(([name,value])=>name.startsWith('ISSUE348_')&&value!=='false')||
     [...competingOperators,...pilotCompetingOperators,'EXACT_DAILY_SETTLEMENT_ENABLED',
       SETTLEMENT_PIN,BRIDGE_PIN,HELD_RAW_PIN,HISTORICAL_DAILY_PIN,UNDO_PIN,EXPENSE_ADMISSION_PIN]
       .some(name=>vars[name]!==undefined&&vars[name]!=='false'))stop(invalid);
  activation.databaseId=databases[0].database_id;
  const flags=Object.entries(issue348RoundFlags).flatMap(([name,value])=>['--var',`${name}:${value}`]);
  return {
    config:{...config,vars:{...vars,...issue348RoundFlags}},
    run:(args,options)=>run(args[0]==='deploy'?[...args,...flags]:args,options),
  };
}

export function readLedger(run){
  let out;try{out=JSON.parse(run(['d1','execute',DB,'--remote','--json','--command','SELECT name AS migration FROM d1_migrations ORDER BY id']));}catch{stop('LEDGER_UNREADABLE');}
  const rows=out?.[0]?.results;
  if(out?.[0]?.success===false||!Array.isArray(rows))stop('LEDGER_UNREADABLE');
  const names=rows.map(r=>r?.migration);
  if(names.some(n=>typeof n!=='string'||!MIGRATION.test(n)))stop('LEDGER_UNREADABLE');
  return names;
}

/** The only live version when it serves 100%; anything else stops. */
export function liveVersion(run){
  let status;try{status=JSON.parse(run(['deployments','status','--json']));}catch{stop('WORKER_STATUS_UNREADABLE');}
  const versions=Array.isArray(status?.versions)?status.versions:[];
  if(versions.length!==1||versions[0]?.percentage!==100||!VERSION_ID.test(versions[0]?.version_id??''))stop('WORKER_NOT_SINGLE_VERSION');
  return versions[0].version_id;
}

/** Reads the live version up to `attempts` times, `waitMs` apart, until it
 * satisfies `done`. Returns the last version read, or null when every read
 * failed. A slow status after a deploy is not taken as a failure on one read. */
export async function settle(run,sleep,done,{attempts=3,waitMs=10000}={}){
  let last=null;
  for(let i=0;i<attempts;i++){
    if(i)await sleep(waitMs);
    try{last=liveVersion(run);}catch{last=null;}
    if(last!==null&&done(last))return last;
  }
  return last;
}

/** Sorted names of vars that a deploy of `configVars` would add, remove or
 * change, compared with the plain-text vars of the live Worker. Values are
 * compared, never returned. */
export function varChanges(live,configVars){
  if(!configVars||typeof configVars!=='object'||Array.isArray(configVars))stop('CONFIG_VARS_INVALID');
  for(const [k,v] of Object.entries(configVars))if(!VAR_NAME.test(k)||typeof v!=='string')stop('CONFIG_VARS_INVALID');
  for(const k of live.keys())if(!VAR_NAME.test(k))stop('LIVE_VARS_INVALID');
  const names=new Set([...live.keys(),...Object.keys(configVars)]);
  return [...names].filter(k=>live.get(k)!==configVars[k]).sort();
}

export async function liveVars(api,version,activation){
  const path=`/workers/scripts/${WORKER}/${version?`versions/${version}`:'settings'}`;
  let body;try{body=await api(path);}catch{stop('LIVE_SETTINGS_UNREADABLE');}
  const bindings=version?body?.result?.resources?.bindings:body?.result?.bindings;
  if(body?.success!==true||!Array.isArray(bindings)||(version&&body.result.id!==version))stop('LIVE_SETTINGS_UNREADABLE');
  const forbidden=isBridge(activation)?BRIDGE_PIN:isHeldRaw(activation)?HELD_RAW_PIN:isUndoRecovery(activation)?UNDO_PIN:
    isExpenseAdmission(activation)?EXPENSE_ADMISSION_PIN:null;
  if(forbidden&&bindings.some(binding=>binding?.name===forbidden))stop(activationError(activation,'CONFIG_DRIFT'));
  if(isIssue348Round(activation)){
    // Cloudflare Workers permits at most 128 text variables plus secrets
    // on the paid plan. Include proposed additions before any upload.
    const variableNames=new Set(bindings.filter(b=>b.type==='plain_text'||b.type==='secret_text').map(b=>b.name));
    for(const name of Object.keys(issue348RoundFlags))variableNames.add(name);
    if(variableNames.size>128)stop(activationError(activation,'VARIABLE_LIMIT'));
    const databases=bindings.filter(binding=>binding?.name==='DB');
    const names=new Set();
    if(databases.length!==1||databases[0].type!=='d1'||(databases[0].database_id??databases[0].id)!==activation.databaseId||
       bindings.some(binding=>{
         if(typeof binding?.name!=='string')return false;
         if(binding.name.startsWith('ISSUE348_')&&binding.type!=='plain_text')return true;
         if(names.has(binding.name))return true;
         names.add(binding.name);
         return false;
       }))stop(activationError(activation,'CONFIG_DRIFT'));
  }
  const vars=new Map();
  for(const b of bindings)if(b?.type==='plain_text'){if(typeof b.name!=='string'||typeof b.text!=='string')stop('LIVE_SETTINGS_UNREADABLE');vars.set(b.name,b.text);}
  return vars;
}

function withTemp(fn){const dir=mkdtempSync(join(tmpdir(),'release-'));try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}}
const recordKey=runId=>{if(!RUN_ID.test(String(runId??'').replace(/^preflight-/,'')))stop('RUN_ID_INVALID');return `${BUCKET}/${RECORD_PREFIX}${runId}.json`;};

/** Writes the record, reads it back and compares, so a stored rollback target
 * is proven before the deploy that needs it. */
export function putRecord(run,runId,record){
  const key=recordKey(runId),text=JSON.stringify(record);
  withTemp(dir=>{
    const file=join(dir,'record.json'),back=join(dir,'back.json');writeFileSync(file,text,{mode:0o600});
    try{run(['r2','object','put',key,`--file=${file}`,'--remote']);run(['r2','object','get',key,`--file=${back}`,'--remote']);}catch{stop('RECORD_WRITE_FAILED');}
    let same=false;try{same=readFileSync(back,'utf8')===text;}catch{}
    if(!same)stop('RECORD_WRITE_FAILED');
  });
}
export function getRecord(run,runId){
  const key=recordKey(runId);
  return withTemp(dir=>{
    const file=join(dir,'record.json');let record;
    try{run(['r2','object','get',key,`--file=${file}`,'--remote']);record=JSON.parse(readFileSync(file,'utf8'));}catch{stop('RECORD_UNREADABLE');}
    if(!record||typeof record!=='object'||!VERSION_ID.test(record.prior??'')||record.deployed!==null&&!VERSION_ID.test(record.deployed??''))stop('RECORD_UNREADABLE');
    return record;
  });
}

/** Read-only for D1 and the Worker: every read that migrate/deploy depend on,
 * a dry-run deploy and one probe object in private R2. Run it first so a
 * missing permission is found before the migration, not between migration and
 * deploy. */
export async function preflight({run,api,sha,confirmation,local,config,runId,say,probeOnly=false,activation}){
  const s=short(sha);
  if(confirmation!==`PREFLIGHT ${s}`)stop('CONFIRMATION_MISMATCH');
  if(config?.name!==WORKER)stop('CONFIG_WORKER_NAME_MISMATCH');
  const applied=readLedger(run),pending=pendingMigrations(applied,local);
  say(`- ledger_head: ${applied.at(-1)??'none'}`);say(`- pending_migrations: ${pending.length?pending.length>9?'10+':'1-9':'0'}`);
  // The audit-only rollout must preserve the existing read pin and settings.
  // Only preflight may see this exact single pending release file.
  const auditPending=probeOnly&&local.at(-2)==='0067_monthly_report_journal.sql'&&
    pending.length===1&&pending[0]==='0068_issue296_historical_daily_audit.sql'&&local.at(-1)===pending[0]&&
    applied.length===local.length-1&&applied.every((name,i)=>name===local[i]);
  if(probeOnly&&!auditPending)verifyProbeLedger(applied,local);
  if(activation)verifyActivationLedger(applied,local,activation);
  if(pending.length)say(`- expected_migrate_confirmation: MIGRATE ${s} FROM ${(applied.at(-1)??'0000').slice(0,4)} TO ${local.at(-1).slice(0,4)}`);
  const live=liveVersion(run);say('- worker_status: SINGLE_VERSION_100');say(`- live_version_sha256: ${sha256Hex(live)}`);
  if(isBridge(activation))({run,config}=withBridgeBinding(run,config,live,activation));
  const vars=await liveVars(api,probeOnly||activation?live:undefined,activation);
  if(isHeldRaw(activation)){
    verifyActivationWorker(live,activation);
    ({run,config}=withHeldRawBinding(run,config,vars,live,activation));
  }
  if(isFencedRecovery(activation)){
    verifyActivationWorker(live,activation);
    ({run,config}=withFencedRecoveryBinding(run,config,vars,activation));
  }
  const changes=varChanges(vars,config.vars);say(`- config_changes: ${changes.join(',')||'NONE'}`);
  if(probeOnly&&(auditPending?changes.length!==0:changes.some(name=>name!==HISTORICAL_DAILY_PIN)))stop('HISTORICAL_PROBE_CONFIG_DRIFT');
  if(activation){
    verifyActivationWorker(live,activation);
    verifyActivationBindings(vars,config.vars,changes,activation);
    await verifyActivationState(run,activation);
    if(isBridge(activation))await verifyActivationState(run,activation,false);
    if(!isIssue348Round(activation))say(`- ${isHeldRaw(activation)?'':'historical_'}${activation.mode}_state: MATCH`);
  }
  try{run(['deploy','--dry-run']);}catch{stop('DRY_RUN_FAILED');}
  if(probeOnly&&liveVersion(run)!==live)stop('HISTORICAL_PROBE_WORKER_CHANGED');
  if(activation&&activation.mode!=='settlement')verifyActivationWorker(liveVersion(run),activation);
  say('- dry_run: PASS');
  putRecord(run,`preflight-${runId}`,{probe:true,sha});
  say('- rollback_record_probe: PASS');say('- preflight: PASS');return 0;
}

// Same fields and order as startPrewriteReview in
// src/admin/continuous-cutover-operator.ts; a test pins that source line.
const REVIEW_CLAIM_SQL="SELECT spreadsheet_id,operation_token,notice_stamp,notice_identity,created_at,phase,review_reason,(SELECT count(*) FROM stable_workbook_claims) AS claims FROM stable_workbook_claims WHERE state='REVIEW' AND phase='OPERATION' AND review_reason='STABLE_DAILY_REVIEW' AND notice_stamp IS NOT NULL AND notice_identity IS NOT NULL";
export const fingerprintOf=c=>sha256Hex(JSON.stringify([c.spreadsheet_id,c.operation_token,c.notice_stamp,c.notice_identity,c.created_at,c.phase,c.review_reason]));

/** Read-only. Prints the fingerprint only when exactly one claim exists and
 * it is the REVIEW claim START_REVIEW accepts (trigger 0031 requires
 * STABLE_DAILY_REVIEW). The row itself is never printed. */
export function reviewFingerprint({run,sha,confirmation,say}){
  if(confirmation!==`FINGERPRINT ${short(sha)}`)stop('CONFIRMATION_MISMATCH');
  let out;try{out=JSON.parse(run(['d1','execute',DB,'--remote','--json','--command',REVIEW_CLAIM_SQL]));}catch{stop('CLAIM_UNREADABLE');}
  const rows=out?.[0]?.results;
  if(out?.[0]?.success===false||!Array.isArray(rows))stop('CLAIM_UNREADABLE');
  if(rows.length!==1||rows[0]?.claims!==1)stop('NOT_EXACTLY_ONE_MATCHING_CLAIM');
  const c=rows[0];
  for(const k of ['spreadsheet_id','operation_token','notice_stamp','notice_identity','created_at','phase','review_reason'])if(typeof c[k]!=='string'||!c[k])stop('CLAIM_FIELD_MISSING');
  say('- matching_claim: EXACTLY_ONE (REVIEW / OPERATION / STABLE_DAILY_REVIEW / notice recorded)');
  say(`- review_fingerprint: ${fingerprintOf(c)}`);say('- review_fingerprint_read: PASS');return 0;
}

export function migrate({run,sha,confirmation,local,say}){
  const s=short(sha),applied=readLedger(run);
  if(!applied.length)stop('LEDGER_EMPTY');
  if(applied.some(n=>!local.includes(n)))stop('LEDGER_HAS_MIGRATION_NOT_IN_THIS_COMMIT');
  const head=applied.at(-1),pending=pendingMigrations(applied,local);
  say(`- ledger_head_before: ${head}`);
  if(!pending.length)stop('NOTHING_TO_APPLY');
  // D1 applies in file order; an unapplied file older than the head is a gap.
  if(pending.some(n=>n<=head))stop('PENDING_FILE_OLDER_THAN_HEAD');
  const want=`MIGRATE ${s} FROM ${head.slice(0,4)} TO ${local.at(-1).slice(0,4)}`;
  if(confirmation!==want){say(`- expected_confirmation: ${want}`);stop('CONFIRMATION_MISMATCH');}
  say(`- pending_before: ${pending.join(' ')}`);
  let failed=false;
  try{run(['d1','migrations','apply',DB,'--remote'],{input:'y\n'});}catch{failed=true;}
  // Always read the ledger back: an error may still have applied some files.
  const after=readLedger(run),left=pendingMigrations(after,local);
  say(`- applied_now: ${pending.filter(n=>after.includes(n)).join(' ')||'none'}`);
  say(`- pending_after: ${left.join(' ')||'none'}`);
  if(failed||left.length){say('- migrate: INCOMPLETE — follow the runbook section for a migration that stopped midway; do not rerun blindly');return 1;}
  say(`- ledger_head_after: ${after.at(-1)}`);say('- migrate: PASS');return 0;
}

export async function deploy({run,api,sleep,sha,confirmation,local,config,runId,attempt,say,probeOnly=false,activation}){
  const s=short(sha);
  // A rerun would record the first attempt's new version as the rollback target.
  if(attempt!=='1')stop('RERUN_NOT_ALLOWED_DISPATCH_A_NEW_RUN');
  recordKey(runId);
  if(config?.name!==WORKER)stop('CONFIG_WORKER_NAME_MISMATCH');
  const applied=readLedger(run),pending=pendingMigrations(applied,local);
  if(probeOnly)verifyProbeLedger(applied,local);
  if(activation)verifyActivationLedger(applied,local,activation);
  if(pending.length){say(`- pending_migrations: ${pending.join(' ')}`);stop('PENDING_MIGRATIONS');}
  const prior=liveVersion(run);
  const bridge=isBridge(activation);
  if(bridge)({run,config}=withBridgeBinding(run,config,prior,activation));
  const vars=await liveVars(api,probeOnly||activation?prior:undefined,activation);
  if(isHeldRaw(activation)){
    verifyActivationWorker(prior,activation);
    ({run,config}=withHeldRawBinding(run,config,vars,prior,activation));
  }
  if(isFencedRecovery(activation)){
    verifyActivationWorker(prior,activation);
    ({run,config}=withFencedRecoveryBinding(run,config,vars,activation));
  }
  const changes=varChanges(vars,config.vars);
  say(`- config_changes: ${changes.join(',')||'NONE'}`);
  if(probeOnly&&changes.some(name=>name!==HISTORICAL_DAILY_PIN))stop('HISTORICAL_PROBE_CONFIG_DRIFT');
  if(activation){
    verifyActivationWorker(prior,activation);
    verifyActivationBindings(vars,config.vars,changes,activation);
    await verifyActivationState(run,activation,!bridge);
  }
  const want=`DEPLOY ${s} CHANGES ${changes.join(',')||'NONE'}`;
  if(confirmation!==want){say(`- expected_confirmation: ${want}`);stop('CONFIRMATION_MISMATCH');}
  try{run(['deploy','--dry-run']);}catch{stop('DRY_RUN_FAILED');}
  if(probeOnly&&liveVersion(run)!==prior)stop('HISTORICAL_PROBE_WORKER_CHANGED');
  let backupCreatedAt;
  if(activation){
    backupCreatedAt=await activation.backup();
    if(!historicalBackupFresh(backupCreatedAt))stop(activationError(activation,'BACKUP_UNVERIFIED'));
    verifyActivationWorker(liveVersion(run),activation);
    if(activation.mode!=='pilot')await verifyActivationState(run,activation);
  }
  putRecord(run,runId,{sha,prior,deployed:null});
  say('- rollback_record: STORED');
  if(probeOnly&&liveVersion(run)!==prior)stop('HISTORICAL_PROBE_WORKER_CHANGED');
  if(activation){
    if(activation.mode!=='settlement')await verifyActivationState(run,activation,!bridge);
    verifyActivationWorker(liveVersion(run),activation);
    if(!historicalBackupFresh(backupCreatedAt))stop(activationError(activation,'BACKUP_UNVERIFIED'));
    if(bridge)say('- historical_serial_bridge_state: MATCH');
    if(isHeldRaw(activation))say('- serial_held_raw_recovery_state: MATCH');
    if(isIssue348Round(activation))await activation.verifyChange();
    if(isFencedRecovery(activation)||isIssue348Round(activation))await activation.verifyMain();
  }
  let ackLost=false,deployLog;
  try{deployLog=run(['deploy']);}catch(error){ackLost=true;deployLog=error?.stdout;}
  const after=await settle(run,sleep,v=>v!==prior);
  if(after===null){say('- deploy: UNKNOWN — status unreadable after 3 reads; do not dispatch another deploy, compare the snapshot hash with live_version_sha256 from preflight');return 1;}
  if(after===prior){say(ackLost?'- deploy: FAIL (live version unchanged after 3 reads)':'- deploy: UNKNOWN (command returned but live version unchanged after 3 reads; do not dispatch another deploy)');return 1;}
  if(probeOnly||activation){
    let proven;
    try{proven=verifyVersion(deployLog,await api(`/workers/scripts/${WORKER}/deployments`),prior);}catch{/* A changed active version alone is insufficient. */}
    if(proven!==after)stop(activation?activationError(activation,'DEPLOY_IDENTITY_UNVERIFIED'):'HISTORICAL_PROBE_DEPLOY_IDENTITY_UNVERIFIED');
  }
  try{putRecord(run,runId,{sha,prior,deployed:after});say('- rollback_record_update: STORED');}
  catch{
    say('- rollback_record_update: FAIL — the prior version is stored, but rollback_worker will refuse this run until the record names the deployed version');
    if(probeOnly||activation)return 1;
  }
  if(probeOnly||activation){
    const readbackActivation=isIssue348Round(activation)?activation:undefined;
    if(varChanges(await liveVars(api,after,readbackActivation),config.vars).length!==0||liveVersion(run)!==after)
      stop(activation?activationError(activation,'READBACK_UNVERIFIED'):'HISTORICAL_PROBE_READBACK_UNVERIFIED');
    say(`- ${isHeldRaw(activation)||isIssue348Round(activation)?'':'historical_'}${activation?.mode??'probe'}_bindings: MATCH`);
  }
  if(ackLost)say('- deploy_ack: LOST (live version changed)');
  say(`- deployed_version_sha256: ${sha256Hex(after)}`);say('- deploy: PASS');return 0;
}

export async function rollbackWorker({run,sleep,sha,confirmation,say}){
  const s=short(sha),m=/^ROLLBACK ([0-9a-f]{7}) BEFORE RUN ([1-9][0-9]{0,19})$/.exec(confirmation??'');
  if(!m||m[1]!==s)stop('CONFIRMATION_MISMATCH');
  const record=getRecord(run,m[2]),live=liveVersion(run);
  if(live===record.prior)stop('ALREADY_AT_PRIOR_VERSION');
  if(record.deployed===null)stop('DEPLOYED_VERSION_NOT_RECORDED');
  if(live!==record.deployed)stop('LIVE_VERSION_NOT_FROM_THAT_RUN');
  let ackLost=false;try{run(['rollback',record.prior,'--yes',`--message=rollback before release run ${m[2]}`]);}catch{ackLost=true;}
  const after=await settle(run,sleep,v=>v===record.prior);
  if(after===null){say('- rollback_worker: UNKNOWN — status unreadable after 3 reads; read the live version before any further action');return 1;}
  if(after!==record.prior){say(`- rollback_worker: ${ackLost?'FAIL':'UNKNOWN'} (live version is not the recorded prior version)`);return 1;}
  if(ackLost)say('- rollback_ack: LOST (live version is the recorded prior version)');
  say(`- live_version_sha256: ${sha256Hex(after)}`);say('- rollback_worker: PASS');return 0;
}

function wrangler(args,{input}={}){return execFileSync('npx',['wrangler',...args],{encoding:'utf8',input,stdio:[input===undefined?'ignore':'pipe','pipe','ignore'],maxBuffer:32*1024*1024});}
async function cloudflare(path){
  const res=await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}${path}`,{headers:{Authorization:`Bearer ${process.env.CLOUDFLARE_API_TOKEN}`},signal:AbortSignal.timeout(20000)});
  return res.json();
}

export async function runOperation(op,{run=wrangler,api=cloudflare,send=fetch,verifyBackup=requireVerifiedBackup,sleep=ms=>new Promise(r=>setTimeout(r,ms)),env=process.env,local=localMigrations(),config,say=line=>process.stdout.write(line+'\n')}={}){
  say(`## Production release: ${['preflight','review_fingerprint','migrate','deploy','rollback_worker'].includes(op)?op:'unknown'}`);
  const base={run,sleep,sha:env.EXPECTED_SHA,confirmation:env.CONFIRMATION,say};
  try{
    const cfg=()=>config??JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
    const probeOnly=env.HISTORICAL_DAILY_PROBE==='true';
    const settle=env.HISTORICAL_DAILY_SETTLEMENT==='true';
    const pilot=env.HISTORICAL_DAILY_PILOT==='true';
    const bridge=env.HISTORICAL_DAILY_SERIAL_BRIDGE==='true';
    const heldRawPin=env.SERIAL_HELD_RAW_RECOVERY_SHA256??'';
    const heldRaw=heldRawPin!==''||env.SERIAL_HELD_RAW_OWNER_AND_FENCE==='true';
    const undoPin=env.PRE_CUTOVER_UNDO_RECOVERY_SHA256??'';
    const undo=undoPin!==''||env.PRE_CUTOVER_UNDO_OWNER_AND_FENCE==='true';
    const expensePin=env.HISTORICAL_EXPENSE_RECOVERY_SHA256??'';
    const expenseAdmission=expensePin!==''||env.HISTORICAL_EXPENSE_OWNER_AND_FENCE==='true';
    const issue348=env.ISSUE348_ROUND_PROFILE==='true';
    const issue348Fence=env.ISSUE348_ROUND_OWNER_AND_FENCE==='true';
    const invalidIssue348=issue348!==issue348Fence||
      [env.ISSUE348_ROUND_PROFILE,env.ISSUE348_ROUND_OWNER_AND_FENCE]
        .some(value=>value!==undefined&&!['','true','false'].includes(value))||
      (issue348&&(env.GITHUB_REF!=='refs/heads/main'||env.EXPECTED_SHA!==env.GITHUB_SHA||
        env.GITHUB_REPOSITORY?.toLowerCase()!=='eak-dev/malipang-shop'));
    if(invalidIssue348)stop('ISSUE348_ROUND_MODE_INVALID');
    const mode=issue348?'issue348_round':expenseAdmission?'historical_expense_recovery':undo?'pre_cutover_undo_recovery':
      heldRaw?'serial_held_raw_recovery':bridge?'serial_bridge':pilot?'pilot':settle?'settlement':null;
    const invalidBridge=bridge&&(env.HISTORICAL_BRIDGE_OWNER_AND_FENCE!=='true'||env.GITHUB_REF!=='refs/heads/main'||
      env.EXPECTED_SHA!==env.GITHUB_SHA);
    const invalidHeldRaw=heldRaw&&(!DIGEST.test(heldRawPin)||env.SERIAL_HELD_RAW_OWNER_AND_FENCE!=='true'||
      env.GITHUB_REF!=='refs/heads/main'||env.EXPECTED_SHA!==env.GITHUB_SHA);
    const invalidUndo=undo&&(!DIGEST.test(undoPin)||env.PRE_CUTOVER_UNDO_OWNER_AND_FENCE!=='true'||
      env.GITHUB_REF!=='refs/heads/main'||env.EXPECTED_SHA!==env.GITHUB_SHA);
    const invalidExpense=expenseAdmission&&(!DIGEST.test(expensePin)||env.HISTORICAL_EXPENSE_OWNER_AND_FENCE!=='true'||
      env.GITHUB_REF!=='refs/heads/main'||env.EXPECTED_SHA!==env.GITHUB_SHA);
    if(mode&&([probeOnly,settle,pilot,bridge,heldRaw,undo,expenseAdmission,issue348].filter(Boolean).length!==1||!['preflight','deploy'].includes(op)||
       env.GITHUB_RUN_ATTEMPT!=='1'||!DIGEST.test(env.EXPECTED_WORKER_VERSION_SHA256??'')||
       invalidBridge||invalidHeldRaw||invalidUndo||invalidExpense))stop(activationError({mode},'MODE_INVALID'));
    if(probeOnly&&op!=='preflight'&&op!=='deploy')stop('HISTORICAL_PROBE_OPERATION_INVALID');
    if(op==='preflight'||op==='deploy'){
      let effective=cfg(),releaseRun=run;
      const backup=async()=>{
        const invalid=activationError({mode},'BACKUP_UNVERIFIED');
        if(!RUN_ID.test(env.BACKUP_RUN_ID??'')||!env.GITHUB_TOKEN)stop(invalid);
        try{return await verifyBackup(env,send,HISTORICAL_BACKUP_MAX_AGE_MS);}catch{stop(invalid);}
      };
      const activation=mode?{mode,workerHash:env.EXPECTED_WORKER_VERSION_SHA256,backup}:undefined;
      if(heldRaw)activation.heldRawPin=heldRawPin;
      if(undo)activation.undoPin=undoPin;
      if(expenseAdmission)activation.expensePin=expensePin;
      if(issue348){
        short(env.EXPECTED_SHA);
        ({run:releaseRun,config:effective}=withIssue348RoundBinding(run,effective,activation));
        activation.verifyChange=async()=>{
          const invalid=activationError(activation,'CHANGE_UNVERIFIED');
          if(!RUN_ID.test(env.PRODUCTION_CHANGE??'')||!env.GITHUB_TOKEN)stop(invalid);
          let change;
          try{
            const response=await send('https://api.github.com/repos/Eak-dev/malipang-shop/issues/'+env.PRODUCTION_CHANGE,{
              headers:{authorization:`Bearer ${env.GITHUB_TOKEN}`,accept:'application/json'},
              redirect:'error',signal:AbortSignal.timeout(15000),
            });
            if(response.ok)change=await response.json();
          }catch{/* A failed lookup cannot authorize deployment. */}
          const approvedSha=new RegExp('^\\s*(?:[-*]\\s*)?(?:Commit SHA|Approved commit):\\s*'+env.EXPECTED_SHA+'\\s*$','im');
          if(change?.state!=='open'||change.pull_request||change.user?.login?.toLowerCase()!=='eak-dev'||
             !change.title?.startsWith('[Production]')||
             !/(^|[^0-9])#348\b/.test(change.title+'\n'+(change.body??''))||!approvedSha.test(change.body??''))stop(invalid);
        };
        await activation.verifyChange();
      }
      if(undo||expenseAdmission||issue348){
        activation.verifyMain=async()=>{
          const url='https://api.github.com/repos/Eak-dev/malipang-shop/git/ref/heads/main';
          let ref;
          try{
            const response=await send(url,{headers:{authorization:`Bearer ${env.GITHUB_TOKEN}`,accept:'application/json'},
              redirect:'error',signal:AbortSignal.timeout(15000)});
            if(response.ok)ref=await response.json();
          }catch{/* An unavailable ref does not authorize deployment. */}
          if(ref?.ref!=='refs/heads/main'||ref.object?.type!=='commit'||ref.object.sha!==env.EXPECTED_SHA)
            stop(activationError(activation,'MAIN_CHANGED'));
        };
      }
      if(probeOnly||mode&&!heldRaw&&!undo&&!expenseAdmission&&!issue348){
        const evidence=parseProbeEvidence(env.MALIPANG_HISTORICAL_DAILY_PROBE);
        if(!evidence)stop('HISTORICAL_PROBE_EVIDENCE_INVALID');
        const overrides={[HISTORICAL_DAILY_PIN]:evidence.pin};
        if(mode){
          Object.assign(overrides,settlementFlags,{[SETTLEMENT_PIN]:settlementDigest(evidence)});
          if(pilot||bridge)Object.assign(overrides,pilotFlags);
          if(pilot){
            activation.inspect=()=>runHistoricalDailyProbe({...env,HISTORICAL_DAILY_ACTION:'INSPECT_HISTORICAL',
              CONFIRMATION:`OWNER APPROVES HISTORICAL DAILY INSPECT_HISTORICAL ${short(env.EXPECTED_SHA)}`},send);
          }
          if(bridge){
            activation.inspect=()=>runNormalPilot({...env,PILOT_PHASE:'FULL_READBACK',
              PILOT_CONFIRMATION:`OWNER APPROVES FULL_READBACK ${short(env.EXPECTED_SHA)}`,
              OWNER_SUPERVISING:env.HISTORICAL_BRIDGE_OWNER_AND_FENCE,
              EXTERNAL_WRITERS_FENCED:env.HISTORICAL_BRIDGE_OWNER_AND_FENCE},send);
          }
        }
        effective={...effective,vars:{...effective.vars,...overrides}};
        const flags=Object.entries(overrides).flatMap(([key,value])=>['--var',`${key}:${value}`]);
        releaseRun=(args,options)=>run(args[0]==='deploy'?[...args,...flags]:args,options);
      }
      const release={...base,run:releaseRun,api,local,config:effective,runId:env.GITHUB_RUN_ID,probeOnly,activation};
      if(op==='preflight')return await preflight(release);
      return await deploy({...release,attempt:env.GITHUB_RUN_ATTEMPT});
    }
    if(op==='review_fingerprint')return reviewFingerprint(base);
    if(op==='migrate')return migrate({...base,local});
    if(op==='rollback_worker')return await rollbackWorker(base);
    stop('UNKNOWN_OPERATION');
  }catch(error){say(`- stop: ${error instanceof ReleaseStop?error.message:'UNEXPECTED_ERROR'}`);return 1;}
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  process.exitCode=await runOperation(process.env.RELEASE_OPERATION);
}
