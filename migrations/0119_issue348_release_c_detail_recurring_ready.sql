-- Notice-only recurring C DETAIL READY, verified independently with an immutable ordered cursor.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(operation_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)='item_' AND substr(item_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  continuation_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_continuations(continuation_digest),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_pause_results(pause_digest),
  proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(proof_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(operation_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN ('พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ')),
  ready_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ready_spends(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_grants(grant_digest),
  ready_digest TEXT NOT NULL UNIQUE CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB '*[^a-f0-9]*'),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  next_stage TEXT NOT NULL CHECK(next_stage IN ('DETAIL','FINAL')),
  next_stage_index INTEGER CHECK(next_stage_index IS NULL OR (next_stage_index=stage_index+1 AND next_stage_index<=500)),
  next_item_id TEXT CHECK(next_item_id IS NULL OR (length(next_item_id) BETWEEN 6 AND 133 AND substr(next_item_id,1,5)='item_'
    AND substr(next_item_id,6) NOT GLOB '*[^A-Za-z0-9_-]*')),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at),
  CHECK((next_stage='FINAL' AND next_stage_index IS NULL AND next_item_id IS NULL)
     OR (next_stage='DETAIL' AND next_stage_index IS NOT NULL AND next_item_id IS NOT NULL))
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_hold AS
WITH proof AS MATERIALIZED (
  SELECT round_id,spreadsheet_id,c_job_id,c_expense_id,c_trace_id,c_epoch_id,c_source_revision,c_source_digest,posting_month,
    incident_fingerprint,receipt_digest,plan_digest,plan_json,item_count,continuation_digest,operation_token,lease_token,lease_until,
    stage_index,item_id,admitted_at,pacing_total_admissions,notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,
    raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,origin_notice_identity,notice_style_digest,reserved_at,
    raw_proof_digest,raw_operation_token,c_claim_token,prior_operation_token,prior_stage_index,prior_item_id,prior_proof_digest,
    detail_pause_digest,detail_pause_stamp,detail_pause_verified_at,detail_preimage_digest,detail_proof_digest,detail_proof_verified_at,
    ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid,ledger_request_digest
  FROM serial_pilot_release_c_detail_recurring_ledger_positive
)
SELECT p.*,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW') THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status,
  CASE WHEN p.stage_index=p.item_count THEN 'FINAL' ELSE 'DETAIL' END AS next_stage,
  CASE WHEN p.stage_index<p.item_count THEN p.stage_index+1 END AS next_stage_index,
  CASE WHEN p.stage_index<p.item_count THEN json_extract(p.plan_json,'$['||p.stage_index||']') END AS next_item_id
FROM proof p
JOIN serial_pilot_release_c_detail_proofs old_proof ON old_proof.operation_token=p.prior_operation_token AND old_proof.proof_digest=p.prior_proof_digest
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=old_proof.operation_token AND d.prepare_token=old_proof.prepare_token
  AND d.request_digest=old_proof.request_digest AND d.ledger_journal_rowid=old_proof.journal_rowid
  AND d.ledger_state='VERIFIED' AND d.ledger_journal_updated_at=old_proof.verified_at AND d.stage_index=p.prior_stage_index
  AND d.item_id=p.prior_item_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.c_expense_id=p.c_expense_id AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
WHERE p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER))
  AND (EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
    AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status='PROCESSING' AND q.job_id<>p.c_job_id)
    OR (q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND q.rowid<>p.ledger_journal_rowid AND q.rowid<>d.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND q.rowid<>p.ledger_evidence_rowid AND q.rowid<>d.ledger_evidence_rowid AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM'
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid AND q.rowid<>d.ledger_marker_rowid
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_authority AS
WITH held AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_ready_hold)
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM held p
JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.item_id
  AND g.continuation_digest=p.continuation_digest AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest
  AND g.proof_digest=p.detail_proof_digest AND p.detail_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at<=p.lease_until
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_results r WHERE r.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_spent AS
SELECT t.operation_token,t.attempt_token,t.ready_status,t.ready_stamp,t.request_body,t.request_digest,t.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.worker_version AS dispatch_worker,g.reader_digest AS dispatch_reader,g.round_id,g.lease_token,g.stage_index,g.item_id,
  g.receipt_digest,g.plan_digest,g.continuation_digest,g.pause_digest,g.proof_digest,g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_detail_recurring_ready_attempts t
JOIN serial_pilot_release_c_detail_recurring_ready_spends s ON s.operation_token=t.operation_token AND s.attempt_token=t.attempt_token
  AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at
JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.grant_digest=t.grant_digest AND g.operation_token=t.operation_token
  AND g.mode='DISPATCH' AND g.approved_at<=t.prepared_at AND s.started_at<g.expires_at
  AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_positive AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.receipt_digest,p.plan_digest,p.continuation_digest,p.detail_pause_digest,p.detail_pause_stamp,p.detail_proof_digest,p.detail_preimage_digest,
  p.operation_token,p.lease_token,p.stage_index,p.item_id,p.admitted_at,p.pacing_total_admissions,p.notice_sheet_id,
  p.origin_notice_identity,p.notice_style_digest,p.c_expense_id,p.item_count,
  p.detail_sheet_id,p.detail_sheet_name,p.ledger_journal_rowid,p.ledger_marker_rowid,p.ledger_evidence_rowid,p.ledger_entity_id,
  p.ledger_request_digest,p.ledger_target_row,p.ledger_marker,r.next_stage,r.next_stage_index,r.next_item_id,
  r.ready_digest AS detail_ready_digest,r.verified_at AS detail_ready_verified_at,
  s.attempt_token AS detail_ready_attempt_token,s.dispatch_token AS detail_ready_dispatch_token,s.ready_status AS detail_ready_status,
  s.ready_stamp AS detail_ready_stamp,s.request_body AS detail_ready_request_body,s.request_digest AS detail_ready_request_digest,
  s.dispatch_grant_digest AS detail_ready_dispatch_grant_digest,s.dispatch_fence AS detail_ready_dispatch_fence,
  s.dispatch_worker AS detail_ready_dispatch_worker,s.dispatch_reader AS detail_ready_dispatch_reader,
  g.grant_digest AS detail_ready_observer_grant_digest,g.external_fence_digest AS detail_ready_observer_fence,
  g.worker_version AS detail_ready_observer_worker,g.reader_digest AS detail_ready_observer_reader
FROM serial_pilot_release_c_detail_recurring_ready_results r
JOIN serial_pilot_release_c_detail_recurring_ready_spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_recurring_ledger_positive p ON p.operation_token=s.operation_token AND p.round_id=s.round_id
  AND p.lease_token=s.lease_token AND p.stage_index=s.stage_index AND p.item_id=s.item_id
  AND p.continuation_digest=s.continuation_digest AND p.receipt_digest=s.receipt_digest AND p.plan_digest=s.plan_digest AND p.detail_pause_digest=s.pause_digest
  AND r.stage_index=p.stage_index AND p.detail_proof_digest=s.proof_digest AND p.detail_proof_verified_at<=s.prepared_at AND s.dispatch_expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=s.operation_token
  AND g.round_id=s.round_id AND g.lease_token=s.lease_token AND g.stage_index=s.stage_index AND g.item_id=s.item_id
  AND g.continuation_digest=s.continuation_digest AND g.receipt_digest=s.receipt_digest AND g.plan_digest=s.plan_digest AND g.pause_digest=s.pause_digest AND g.proof_digest=s.proof_digest
  AND g.mode='OBSERVE' AND g.observer_attempt_token=s.attempt_token AND g.grant_digest<>s.dispatch_grant_digest
  AND s.started_at<=g.approved_at AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.expires_at<=p.lease_until AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
WHERE (p.stage_index=p.item_count AND r.next_stage='FINAL' AND r.next_stage_index IS NULL AND r.next_item_id IS NULL)
  OR (p.stage_index<p.item_count AND r.next_stage='DETAIL' AND r.next_stage_index=p.stage_index+1
    AND r.next_item_id=json_extract(p.plan_json,'$['||p.stage_index||']'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_current AS
SELECT p.*
FROM serial_pilot_release_c_detail_recurring_ready_positive p
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_hold h WHERE h.operation_token=p.operation_token
  AND h.lease_token=p.lease_token AND h.detail_proof_digest=p.detail_proof_digest AND h.detail_pause_stamp=p.detail_pause_stamp
  AND h.ledger_journal_rowid=p.ledger_journal_rowid AND h.next_ready_status=p.detail_ready_status
  AND h.next_stage=p.next_stage AND h.next_stage_index IS p.next_stage_index AND h.next_item_id IS p.next_item_id
  AND h.admitted_at=p.admitted_at AND h.pacing_total_admissions=p.pacing_total_admissions);

-- Historical fields for FINAL and subsequent DETAIL. No live grant is required.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_projection_receipts AS
SELECT round_id,spreadsheet_id,c_job_id,c_expense_id,c_epoch_id,c_source_revision,c_source_digest,receipt_digest,plan_digest,
  continuation_digest,operation_token,lease_token,stage_index,item_id,detail_sheet_id,detail_sheet_name,
  ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid,ledger_entity_id,ledger_request_digest,ledger_target_row,ledger_marker,
  detail_preimage_digest,detail_proof_digest,detail_pause_digest,detail_ready_digest,detail_ready_status,detail_ready_stamp,
  detail_ready_verified_at,next_stage,next_stage_index,next_item_id
FROM serial_pilot_release_c_detail_recurring_ready_positive;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_ready_hold WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p WHERE p.round_id=NEW.round_id AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index
     AND p.item_id=NEW.item_id AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest
     AND p.continuation_digest=NEW.continuation_digest AND NEW.expires_at<=p.lease_until AND p.detail_pause_digest=NEW.pause_digest AND p.detail_proof_digest=NEW.proof_digest AND p.detail_proof_verified_at<=NEW.approved_at
     AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_results WHERE operation_token=p.operation_token)
     AND ((NEW.mode='DISPATCH' AND NEW.expires_at<=p.lease_until
         AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_attempts WHERE operation_token=p.operation_token))
       OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_spent s
         WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token
           AND s.started_at<=NEW.approved_at AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.proof_digest<>NEW.proof_digest
 OR OLD.lease_token<>NEW.lease_token OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id
 OR OLD.continuation_digest<>NEW.continuation_digest OR OLD.receipt_digest<>NEW.receipt_digest OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_grants
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status,detail_pause_stamp,notice_sheet_id
     FROM serial_pilot_release_c_detail_recurring_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p WHERE p.ready_grant_digest=NEW.grant_digest AND p.mode='DISPATCH' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.detail_pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find','พักแก้ไฟล์','replacement',NEW.ready_status,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',p.detail_pause_stamp,'replacement',NEW.ready_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status
     FROM serial_pilot_release_c_detail_recurring_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_recurring_ready_attempts a ON a.operation_token=p.operation_token AND a.grant_digest=p.ready_grant_digest
     AND a.ready_status=p.next_ready_status
   WHERE p.mode='DISPATCH' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_result_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.ready_digest=NEW.ready_digest)

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status,observer_attempt_token,
     detail_proof_digest,detail_proof_verified_at,stage_index,next_stage,next_stage_index,next_item_id FROM serial_pilot_release_c_detail_recurring_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_recurring_ready_spent s ON s.operation_token=p.operation_token
     AND s.attempt_token=p.observer_attempt_token AND s.proof_digest=p.detail_proof_digest AND s.ready_status=p.next_ready_status
     AND s.prepared_at>=p.detail_proof_verified_at
   WHERE p.mode='OBSERVE' AND p.ready_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
     AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at AND p.stage_index=NEW.stage_index
     AND p.next_stage=NEW.next_stage AND p.next_stage_index IS NEW.next_stage_index AND p.next_item_id IS NEW.next_item_id
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_attempts
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_attempts
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_spends
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_spends
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_results
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_results
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_grant_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY schema unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_attempt_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_attempts
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY schema unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_spend_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_spends
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY schema unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_result_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_results
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,'release C recurring DETAIL READY schema unverified'); END;


CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_recurring_ready_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('trigger','serial_pilot_release_c_detail_recurring_ready_attempt_guard','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status,detail_pause_stamp,notice_sheet_id
     FROM serial_pilot_release_c_detail_recurring_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p WHERE p.ready_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.detail_pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.detail_pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_attempt_no_delete','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_attempt_no_update','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_attempt_schema_guard','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_attempt_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_attempts
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY schema unverified''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ready_attempts','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ready_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(operation_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN (''พร้อมแก้ไข'',''พร้อมแก้ไข • มีรายการรอตรวจ'')),
  ready_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_ready_authority','serial_pilot_release_c_detail_recurring_ready_authority',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_authority AS
WITH held AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_ready_hold)
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM held p
JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.item_id
  AND g.continuation_digest=p.continuation_digest AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest
  AND g.proof_digest=p.detail_proof_digest AND p.detail_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at<=p.lease_until
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_results r WHERE r.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_detail_recurring_ready_current','serial_pilot_release_c_detail_recurring_ready_current',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_current AS
SELECT p.*
FROM serial_pilot_release_c_detail_recurring_ready_positive p
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_hold h WHERE h.operation_token=p.operation_token
  AND h.lease_token=p.lease_token AND h.detail_proof_digest=p.detail_proof_digest AND h.detail_pause_stamp=p.detail_pause_stamp
  AND h.ledger_journal_rowid=p.ledger_journal_rowid AND h.next_ready_status=p.detail_ready_status
  AND h.next_stage=p.next_stage AND h.next_stage_index IS p.next_stage_index AND h.next_item_id IS p.next_item_id
  AND h.admitted_at=p.admitted_at AND h.pacing_total_admissions=p.pacing_total_admissions)'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_grant_guard','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_ready_hold WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p WHERE p.round_id=NEW.round_id AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index
     AND p.item_id=NEW.item_id AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest
     AND p.continuation_digest=NEW.continuation_digest AND NEW.expires_at<=p.lease_until AND p.detail_pause_digest=NEW.pause_digest AND p.detail_proof_digest=NEW.proof_digest AND p.detail_proof_verified_at<=NEW.approved_at
     AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_results WHERE operation_token=p.operation_token)
     AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until
         AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_attempts WHERE operation_token=p.operation_token))
       OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_spent s
         WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token
           AND s.started_at<=NEW.approved_at AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_grant_no_delete','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_grants
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_grant_schema_guard','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_grant_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY schema unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_grant_update','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.proof_digest<>NEW.proof_digest
 OR OLD.lease_token<>NEW.lease_token OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id
 OR OLD.continuation_digest<>NEW.continuation_digest OR OLD.receipt_digest<>NEW.receipt_digest OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY grant retained''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ready_grants','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(operation_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  continuation_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_continuations(continuation_digest),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_pause_results(pause_digest),
  proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(proof_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_ready_hold','serial_pilot_release_c_detail_recurring_ready_hold',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_hold AS
WITH proof AS MATERIALIZED (
  SELECT round_id,spreadsheet_id,c_job_id,c_expense_id,c_trace_id,c_epoch_id,c_source_revision,c_source_digest,posting_month,
    incident_fingerprint,receipt_digest,plan_digest,plan_json,item_count,continuation_digest,operation_token,lease_token,lease_until,
    stage_index,item_id,admitted_at,pacing_total_admissions,notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,
    raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,origin_notice_identity,notice_style_digest,reserved_at,
    raw_proof_digest,raw_operation_token,c_claim_token,prior_operation_token,prior_stage_index,prior_item_id,prior_proof_digest,
    detail_pause_digest,detail_pause_stamp,detail_pause_verified_at,detail_preimage_digest,detail_proof_digest,detail_proof_verified_at,
    ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid,ledger_request_digest
  FROM serial_pilot_release_c_detail_recurring_ledger_positive
)
SELECT p.*,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'') THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status,
  CASE WHEN p.stage_index=p.item_count THEN ''FINAL'' ELSE ''DETAIL'' END AS next_stage,
  CASE WHEN p.stage_index<p.item_count THEN p.stage_index+1 END AS next_stage_index,
  CASE WHEN p.stage_index<p.item_count THEN json_extract(p.plan_json,''$[''||p.stage_index||'']'') END AS next_item_id
FROM proof p
JOIN serial_pilot_release_c_detail_proofs old_proof ON old_proof.operation_token=p.prior_operation_token AND old_proof.proof_digest=p.prior_proof_digest
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=old_proof.operation_token AND d.prepare_token=old_proof.prepare_token
  AND d.request_digest=old_proof.request_digest AND d.ledger_journal_rowid=old_proof.journal_rowid
  AND d.ledger_state=''VERIFIED'' AND d.ledger_journal_updated_at=old_proof.verified_at AND d.stage_index=p.prior_stage_index
  AND d.item_id=p.prior_item_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.c_expense_id=p.c_expense_id AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
WHERE p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  AND (EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid AND q.rowid<>d.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid AND q.rowid<>d.ledger_evidence_rowid AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM''
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid AND q.rowid<>d.ledger_marker_rowid
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_detail_recurring_ready_positive','serial_pilot_release_c_detail_recurring_ready_positive',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_positive AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.receipt_digest,p.plan_digest,p.continuation_digest,p.detail_pause_digest,p.detail_pause_stamp,p.detail_proof_digest,p.detail_preimage_digest,
  p.operation_token,p.lease_token,p.stage_index,p.item_id,p.admitted_at,p.pacing_total_admissions,p.notice_sheet_id,
  p.origin_notice_identity,p.notice_style_digest,p.c_expense_id,p.item_count,
  p.detail_sheet_id,p.detail_sheet_name,p.ledger_journal_rowid,p.ledger_marker_rowid,p.ledger_evidence_rowid,p.ledger_entity_id,
  p.ledger_request_digest,p.ledger_target_row,p.ledger_marker,r.next_stage,r.next_stage_index,r.next_item_id,
  r.ready_digest AS detail_ready_digest,r.verified_at AS detail_ready_verified_at,
  s.attempt_token AS detail_ready_attempt_token,s.dispatch_token AS detail_ready_dispatch_token,s.ready_status AS detail_ready_status,
  s.ready_stamp AS detail_ready_stamp,s.request_body AS detail_ready_request_body,s.request_digest AS detail_ready_request_digest,
  s.dispatch_grant_digest AS detail_ready_dispatch_grant_digest,s.dispatch_fence AS detail_ready_dispatch_fence,
  s.dispatch_worker AS detail_ready_dispatch_worker,s.dispatch_reader AS detail_ready_dispatch_reader,
  g.grant_digest AS detail_ready_observer_grant_digest,g.external_fence_digest AS detail_ready_observer_fence,
  g.worker_version AS detail_ready_observer_worker,g.reader_digest AS detail_ready_observer_reader
FROM serial_pilot_release_c_detail_recurring_ready_results r
JOIN serial_pilot_release_c_detail_recurring_ready_spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_recurring_ledger_positive p ON p.operation_token=s.operation_token AND p.round_id=s.round_id
  AND p.lease_token=s.lease_token AND p.stage_index=s.stage_index AND p.item_id=s.item_id
  AND p.continuation_digest=s.continuation_digest AND p.receipt_digest=s.receipt_digest AND p.plan_digest=s.plan_digest AND p.detail_pause_digest=s.pause_digest
  AND r.stage_index=p.stage_index AND p.detail_proof_digest=s.proof_digest AND p.detail_proof_verified_at<=s.prepared_at AND s.dispatch_expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=s.operation_token
  AND g.round_id=s.round_id AND g.lease_token=s.lease_token AND g.stage_index=s.stage_index AND g.item_id=s.item_id
  AND g.continuation_digest=s.continuation_digest AND g.receipt_digest=s.receipt_digest AND g.plan_digest=s.plan_digest AND g.pause_digest=s.pause_digest AND g.proof_digest=s.proof_digest
  AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token AND g.grant_digest<>s.dispatch_grant_digest
  AND s.started_at<=g.approved_at AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.expires_at<=p.lease_until AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
WHERE (p.stage_index=p.item_count AND r.next_stage=''FINAL'' AND r.next_stage_index IS NULL AND r.next_item_id IS NULL)
  OR (p.stage_index<p.item_count AND r.next_stage=''DETAIL'' AND r.next_stage_index=p.stage_index+1
    AND r.next_item_id=json_extract(p.plan_json,''$[''||p.stage_index||'']''))'),
 ('view','serial_pilot_release_c_detail_recurring_ready_projection_receipts','serial_pilot_release_c_detail_recurring_ready_projection_receipts',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_projection_receipts AS
SELECT round_id,spreadsheet_id,c_job_id,c_expense_id,c_epoch_id,c_source_revision,c_source_digest,receipt_digest,plan_digest,
  continuation_digest,operation_token,lease_token,stage_index,item_id,detail_sheet_id,detail_sheet_name,
  ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid,ledger_entity_id,ledger_request_digest,ledger_target_row,ledger_marker,
  detail_preimage_digest,detail_proof_digest,detail_pause_digest,detail_ready_digest,detail_ready_status,detail_ready_stamp,
  detail_ready_verified_at,next_stage,next_stage_index,next_item_id
FROM serial_pilot_release_c_detail_recurring_ready_positive'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_result_guard','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_result_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.ready_digest=NEW.ready_digest)

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status,observer_attempt_token,
     detail_proof_digest,detail_proof_verified_at,stage_index,next_stage,next_stage_index,next_item_id FROM serial_pilot_release_c_detail_recurring_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_recurring_ready_spent s ON s.operation_token=p.operation_token
     AND s.attempt_token=p.observer_attempt_token AND s.proof_digest=p.detail_proof_digest AND s.ready_status=p.next_ready_status
     AND s.prepared_at>=p.detail_proof_verified_at
   WHERE p.mode=''OBSERVE'' AND p.ready_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
     AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at AND p.stage_index=NEW.stage_index
     AND p.next_stage=NEW.next_stage AND p.next_stage_index IS NEW.next_stage_index AND p.next_item_id IS NEW.next_item_id
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY result unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_result_no_delete','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_results
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_result_no_update','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_results
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_result_schema_guard','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_result_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_results
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY schema unverified''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ready_results','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ready_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ready_spends(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_grants(grant_digest),
  ready_digest TEXT NOT NULL UNIQUE CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB ''*[^a-f0-9]*''),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  next_stage TEXT NOT NULL CHECK(next_stage IN (''DETAIL'',''FINAL'')),
  next_stage_index INTEGER CHECK(next_stage_index IS NULL OR (next_stage_index=stage_index+1 AND next_stage_index<=500)),
  next_item_id TEXT CHECK(next_item_id IS NULL OR (length(next_item_id) BETWEEN 6 AND 133 AND substr(next_item_id,1,5)=''item_''
    AND substr(next_item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*'')),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at),
  CHECK((next_stage=''FINAL'' AND next_stage_index IS NULL AND next_item_id IS NULL)
     OR (next_stage=''DETAIL'' AND next_stage_index IS NOT NULL AND next_item_id IS NOT NULL))
) STRICT'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_spend_guard','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status
     FROM serial_pilot_release_c_detail_recurring_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_recurring_ready_attempts a ON a.operation_token=p.operation_token AND a.grant_digest=p.ready_grant_digest
     AND a.ready_status=p.next_ready_status
   WHERE p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY spend unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_spend_no_delete','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_spends
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_spend_no_update','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_spends
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_spend_schema_guard','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_spend_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_spends
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY schema unverified''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ready_spends','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ready_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_ready_spent','serial_pilot_release_c_detail_recurring_ready_spent',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_spent AS
SELECT t.operation_token,t.attempt_token,t.ready_status,t.ready_stamp,t.request_body,t.request_digest,t.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.worker_version AS dispatch_worker,g.reader_digest AS dispatch_reader,g.round_id,g.lease_token,g.stage_index,g.item_id,
  g.receipt_digest,g.plan_digest,g.continuation_digest,g.pause_digest,g.proof_digest,g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_detail_recurring_ready_attempts t
JOIN serial_pilot_release_c_detail_recurring_ready_spends s ON s.operation_token=t.operation_token AND s.attempt_token=t.attempt_token
  AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at
JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.grant_digest=t.grant_digest AND g.operation_token=t.operation_token
  AND g.mode=''DISPATCH'' AND g.approved_at<=t.prepared_at AND s.started_at<g.expires_at
  AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)')
)
SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema a
  WHERE a.type=e.kind AND a.name=e.name AND a.tbl_name=e.subject AND a.sql=e.ddl));
