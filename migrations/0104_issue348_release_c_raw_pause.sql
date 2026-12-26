-- One notice-only PAUSE under C's exact retained RAW operation.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_raw_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(round_id),
  raw_receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(receipt_digest),
  raw_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  raw_lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_raw_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_raw_pause_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_admissions(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_raw_pause_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_pause_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_raw_pause_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_pause_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_grants(grant_digest),
  pause_digest TEXT NOT NULL UNIQUE CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
) STRICT;

-- Omit inherited bookkeeping fields to stay within Workerd's 100-column limit.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_pause_pending AS
SELECT p.round_id, p.grant_digest, p.c_job_id, p.c_claim_token, p.c_epoch_id, p.pause_digest, p.lease_token,
  p.adopted_at, p.lease_until, p.pacing_admitted_ms, p.pacing_total_admissions, p.adoption_digest,
  p.spreadsheet_id, p.receipt_digest, p.c_source_revision, p.c_source_digest, p.c_expense_id, p.c_trace_id,
  p.incident_fingerprint, p.b_job_id, p.close_token, p.close_digest, p.posting_month, p.c_pause_stamp,
  p.c_pause_attempt_token, p.c_pause_request_digest, p.c_pause_dispatch_token, p.origin_notice_identity,
  p.notice_style_digest, p.notice_sheet_id, p.notice_sheet_name, p.daily_sheet_id, p.daily_sheet_name,
  p.raw_sheet_id, p.raw_sheet_name, p.detail_sheet_id, p.detail_sheet_name, p.worker_version, p.writer_digest,
  p.external_fence_digest, p.prepare_token, p.marker, p.target_row, p.before_rows, p.before_columns, p.blank_tail,
  p.before_digest, p.payload_digest, p.request_body, p.request_digest, p.daily_grant_digest, p.daily_fence,
  p.journal_rowid, p.journal_state, p.dispatch_token, p.proof_grant_digest, p.proof_worker, p.proof_reader,
  p.proof_fence, p.preimage_digest, p.proof_digest, p.verified_at, p.c_ready_attempt_token,
  p.c_ready_dispatch_token, p.c_ready_status, p.c_ready_stamp, p.c_ready_request_body, p.c_ready_request_digest,
  p.c_ready_dispatch_grant_digest, p.c_ready_dispatch_fence, p.c_ready_observer_grant_digest,
  p.c_ready_observer_fence, p.c_ready_digest, p.c_ready_verified_at, p.c_ready_next_stage, p.raw_operation_token,
  p.raw_lease_token, p.raw_lease_until, p.raw_admitted_at, p.raw_pacing_limit, p.raw_pacing_total_admissions,
  p.raw_pacing_admitted_ms, p.raw_receipt_digest, p.raw_grant_digest, p.raw_worker, p.raw_reader, p.raw_fence
FROM serial_pilot_release_c_raw_initial p
WHERE p.raw_lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r WHERE r.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status='CONFIRMED'
    AND date(x.transaction_date,'+0 days')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type='EXPENSE' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.marker_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>p.evidence_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE'
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|') AND q.projection<>'DAILY')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token IN(p.c_claim_token,p.raw_operation_token)
    OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_raw_pause_pending p
JOIN serial_pilot_release_c_raw_pause_grants g ON g.round_id=p.round_id AND g.raw_receipt_digest=p.raw_receipt_digest
  AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND p.raw_admitted_at<=g.approved_at AND g.expires_at<=p.raw_lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_pause_spent AS
SELECT a.round_id,a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.raw_receipt_digest,g.raw_operation_token,g.raw_lease_token,g.approved_at AS dispatch_approved_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_raw_pause_attempts a
JOIN serial_pilot_release_c_raw_pause_spends s ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token
  AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_c_raw_pause_grants g ON g.grant_digest=a.grant_digest AND g.round_id=a.round_id AND g.mode='DISPATCH'
  AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_pause_positive AS
SELECT p.round_id, p.grant_digest, p.c_job_id, p.c_claim_token, p.c_epoch_id, p.pause_digest, p.lease_token,
  p.adopted_at, p.lease_until, p.pacing_admitted_ms, p.pacing_total_admissions, p.adoption_digest,
  p.spreadsheet_id, p.receipt_digest, p.c_source_revision, p.c_source_digest, p.c_expense_id, p.c_trace_id,
  p.incident_fingerprint, p.b_job_id, p.close_token, p.close_digest, p.posting_month, p.c_pause_stamp,
  p.c_pause_attempt_token, p.c_pause_request_digest, p.c_pause_dispatch_token, p.origin_notice_identity,
  p.notice_style_digest, p.notice_sheet_id, p.notice_sheet_name, p.daily_sheet_id, p.daily_sheet_name,
  p.raw_sheet_id, p.raw_sheet_name, p.detail_sheet_id, p.detail_sheet_name, p.worker_version, p.writer_digest,
  p.external_fence_digest, p.prepare_token, p.marker, p.target_row, p.before_rows, p.before_columns, p.blank_tail,
  p.before_digest, p.payload_digest, p.request_body, p.request_digest, p.daily_grant_digest, p.daily_fence,
  p.journal_rowid, p.journal_state, p.dispatch_token, p.proof_grant_digest, p.proof_worker, p.proof_reader,
  p.proof_fence, p.preimage_digest, p.proof_digest, p.verified_at, p.c_ready_attempt_token,
  p.c_ready_dispatch_token, p.c_ready_status, p.c_ready_stamp, p.c_ready_request_body, p.c_ready_request_digest,
  p.c_ready_dispatch_grant_digest, p.c_ready_dispatch_fence, p.c_ready_observer_grant_digest,
  p.c_ready_observer_fence, p.c_ready_digest, p.c_ready_verified_at, p.c_ready_next_stage, p.raw_operation_token,
  p.raw_lease_token, p.raw_lease_until, p.raw_admitted_at, p.raw_pacing_limit, p.raw_pacing_total_admissions,
  p.raw_pacing_admitted_ms, p.raw_receipt_digest, p.raw_grant_digest, p.raw_worker, p.raw_reader, p.raw_fence,
  s.attempt_token AS raw_pause_attempt_token,s.dispatch_token AS raw_pause_dispatch_token,
  s.pause_stamp AS raw_pause_stamp,s.request_body AS raw_pause_request_body,s.request_digest AS raw_pause_request_digest,
  s.dispatch_grant_digest AS raw_pause_dispatch_grant_digest,s.dispatch_fence AS raw_pause_dispatch_fence,
  g.grant_digest AS raw_pause_observer_grant_digest,g.external_fence_digest AS raw_pause_observer_fence,
  r.pause_digest AS raw_pause_digest,r.verified_at AS raw_pause_verified_at
FROM serial_pilot_release_c_raw_lineage p
JOIN serial_pilot_release_c_raw_pause_results r ON r.round_id=p.round_id
JOIN serial_pilot_release_c_raw_pause_spent s ON s.round_id=p.round_id AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.raw_receipt_digest=p.raw_receipt_digest AND s.raw_operation_token=p.raw_operation_token
  AND s.raw_lease_token=p.raw_lease_token AND p.raw_admitted_at<=s.dispatch_approved_at AND s.dispatch_expires_at<=p.raw_lease_until
JOIN serial_pilot_release_c_raw_pause_grants g ON g.grant_digest=r.observation_grant_digest AND g.round_id=p.round_id
  AND g.raw_receipt_digest=p.raw_receipt_digest AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND g.mode='OBSERVE' AND g.observer_attempt_token=s.attempt_token AND s.started_at<=g.approved_at AND g.expires_at<=p.raw_lease_until
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_pause_attached AS
SELECT p.* FROM serial_pilot_release_c_raw_pause_positive p
WHERE p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=p.round_id AND r.state='OPEN')
  AND EXISTS(SELECT 1 FROM stable_source_revision s WHERE s.singleton=1 AND s.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1 AND e.state='ARMED')
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=2 AND j.updated_at=p.raw_admitted_at
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.raw_lease_token AND j.lease_until=p.raw_lease_until)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.raw_operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.updated_at=p.raw_pause_verified_at
    AND c.notice_stamp=p.raw_pause_stamp AND c.notice_identity=p.origin_notice_identity)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.raw_admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id
    AND s.last_admission_ms=p.raw_pacing_admitted_ms AND s.window_minute=p.raw_pacing_admitted_ms/60000
    AND s.reserved_units=52 AND s.total_admissions=p.raw_pacing_total_admissions);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_pending p WHERE p.round_id=NEW.round_id
   AND p.raw_receipt_digest=NEW.raw_receipt_digest AND p.raw_operation_token=NEW.raw_operation_token AND p.raw_lease_token=NEW.raw_lease_token
   AND p.raw_admitted_at<=NEW.approved_at AND NEW.expires_at<=p.raw_lease_until
   AND ((NEW.mode='DISPATCH' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_attempts a WHERE a.round_id=p.round_id))
    OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_spent s
      WHERE s.round_id=p.round_id AND s.raw_receipt_digest=p.raw_receipt_digest AND s.raw_operation_token=p.raw_operation_token
        AND s.raw_lease_token=p.raw_lease_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.raw_receipt_digest<>NEW.raw_receipt_digest
 OR OLD.raw_operation_token<>NEW.raw_operation_token OR OLD.raw_lease_token<>NEW.raw_lease_token
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_grants
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_attempts t WHERE t.rowid=NEW.rowid OR t.round_id=NEW.round_id
   OR t.grant_digest=NEW.grant_digest OR t.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a WHERE a.round_id=NEW.round_id
   AND a.pause_grant_digest=NEW.grant_digest AND a.mode='DISPATCH' AND NEW.pause_stamp>a.c_ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',a.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find',a.c_ready_status,'replacement','พักแก้ไฟล์','matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',a.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',a.c_ready_stamp,'replacement',NEW.pause_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a JOIN serial_pilot_release_c_raw_pause_attempts t
   ON t.round_id=a.round_id AND t.grant_digest=a.pause_grant_digest
   WHERE a.round_id=NEW.round_id AND a.mode='DISPATCH' AND t.attempt_token=NEW.attempt_token
     AND t.request_digest=NEW.request_digest AND t.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_result_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token
   OR r.observation_grant_digest=NEW.observation_grant_digest OR r.pause_digest=NEW.pause_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a JOIN serial_pilot_release_c_raw_pause_spent s
   ON s.round_id=a.round_id AND s.raw_receipt_digest=a.raw_receipt_digest AND s.raw_operation_token=a.raw_operation_token
   AND s.raw_lease_token=a.raw_lease_token
   WHERE a.round_id=NEW.round_id AND a.mode='OBSERVE' AND a.pause_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.attempt_token=a.observer_attempt_token
     AND s.dispatch_approved_at>=a.raw_admitted_at AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE receipt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_result_apply
AFTER INSERT ON serial_pilot_release_c_raw_pause_results
BEGIN
  UPDATE stable_workbook_claims SET notice_stamp=t.pause_stamp,notice_identity=b.origin_notice_identity,updated_at=NEW.verified_at
    FROM serial_pilot_release_c_raw_admissions a
    JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
    JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=a.round_id AND t.attempt_token=NEW.attempt_token
    WHERE a.round_id=NEW.round_id AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id
      AND stable_workbook_claims.operation_token=a.operation_token AND stable_workbook_claims.state='HELD'
      AND stable_workbook_claims.phase='SERIAL_PILOT_ADOPTED' AND stable_workbook_claims.updated_at=a.admitted_at
      AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
      AND stable_workbook_claims.notice_identity IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C RAW PAUSE claim unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_spends
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_spends
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_results
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_results
BEGIN SELECT RAISE(ABORT,'release C RAW PAUSE evidence immutable'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_raw_claim_update;
CREATE TRIGGER serial_pilot_release_c_raw_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_raw_admissions a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r
     JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=r.round_id AND a.operation_token=OLD.operation_token
     JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_after_b_adoptions origin ON origin.round_id=r.round_id
     JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_claim_token=origin.c_claim_token
       AND reserved.reserved_at=OLD.created_at
     JOIN sync_jobs j ON j.job_id=origin.c_job_id AND j.status='PROCESSING' AND j.attempt_count=2
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
     JOIN stable_recovery_operations o ON o.epoch_id=origin.c_epoch_id AND o.operation_token=a.operation_token
       AND o.state='ADMITTED' AND o.admitted_at=a.admitted_at AND o.verified_at IS NULL
     WHERE a.admitted_at=OLD.updated_at AND r.verified_at=NEW.updated_at AND t.pause_stamp=NEW.notice_stamp
       AND b.origin_notice_identity=NEW.notice_identity))
BEGIN SELECT RAISE(ABORT,'release C RAW claim fenced'); END;

DROP VIEW IF EXISTS serial_pilot_release_c_raw_catalogue;
CREATE VIEW serial_pilot_release_c_raw_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_raw_grants','serial_pilot_release_c_raw_grants',
  'CREATE TABLE serial_pilot_release_c_raw_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_ready_results(round_id),
  c_job_id TEXT NOT NULL,
  ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_ready_results(ready_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT'),
 ('table','serial_pilot_release_c_raw_admissions','serial_pilot_release_c_raw_admissions',
  'CREATE TABLE serial_pilot_release_c_raw_admissions (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_daily_ready_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_grants(grant_digest),
  operation_token TEXT NOT NULL UNIQUE CHECK(length(operation_token)=36),
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  pacing_limit INTEGER NOT NULL CHECK(pacing_limit BETWEEN 52 AND 60),
  pacing_total_admissions INTEGER NOT NULL CHECK(pacing_total_admissions>1),
  receipt_digest TEXT NOT NULL UNIQUE CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB ''*[^a-f0-9]*''),
  admitted_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',admitted_at) IS admitted_at),
  lease_until TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',admitted_at,''+15 minutes'') IS lease_until)
) STRICT'),
 ('view','serial_pilot_release_c_raw_pending','serial_pilot_release_c_raw_pending',
  'CREATE VIEW serial_pilot_release_c_raw_pending AS
SELECT p.*
FROM serial_pilot_release_c_daily_ready_cursor p
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.last_admission_ms=p.pacing_admitted_ms
    AND s.window_minute=p.pacing_admitted_ms/60000 AND s.reserved_units=52 AND s.total_admissions=p.pacing_total_admissions)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token<>p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid AND (q.operation_token=p.c_claim_token OR
    (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.marker_rowid AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>p.evidence_rowid AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE'' AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token=p.c_claim_token OR
    q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_authority','serial_pilot_release_c_raw_authority',
  'CREATE VIEW serial_pilot_release_c_raw_authority AS
SELECT p.*,g.grant_digest AS raw_grant_digest,g.worker_version AS raw_worker,g.reader_digest AS raw_reader,g.external_fence_digest AS raw_fence
FROM serial_pilot_release_c_raw_pending p
JOIN serial_pilot_release_c_raw_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id AND g.ready_digest=p.c_ready_digest
  AND p.c_ready_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_raw_lineage','serial_pilot_release_c_raw_lineage',
  'CREATE VIEW serial_pilot_release_c_raw_lineage AS
SELECT p.*,a.operation_token AS raw_operation_token,a.lease_token AS raw_lease_token,a.lease_until AS raw_lease_until,
  a.admitted_at AS raw_admitted_at,a.pacing_limit AS raw_pacing_limit,a.pacing_total_admissions AS raw_pacing_total_admissions,
  CAST(round(unixepoch(a.admitted_at,''subsec'')*1000) AS INTEGER) AS raw_pacing_admitted_ms,a.receipt_digest AS raw_receipt_digest,
  g.grant_digest AS raw_grant_digest,g.worker_version AS raw_worker,g.reader_digest AS raw_reader,g.external_fence_digest AS raw_fence,
  g.expires_at AS raw_grant_expires_at,g.revoked_at AS raw_grant_revoked_at
FROM serial_pilot_release_c_daily_ready_positive p
JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=p.round_id AND a.pacing_total_admissions=p.pacing_total_admissions+1
JOIN serial_pilot_release_c_raw_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id AND g.c_job_id=p.c_job_id
  AND g.ready_digest=p.c_ready_digest AND p.c_ready_verified_at<=g.approved_at AND g.approved_at<=a.admitted_at
  AND a.admitted_at<g.expires_at AND (g.revoked_at IS NULL OR a.admitted_at<=g.revoked_at)
WHERE EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.c_claim_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.adopted_at AND o.verified_at=p.c_ready_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=a.operation_token
    AND o.admitted_at=a.admitted_at AND (o.state=''ADMITTED'' OR (o.state=''VERIFIED'' AND o.verified_at>=o.admitted_at)))'),
 ('view','serial_pilot_release_c_raw_initial','serial_pilot_release_c_raw_initial',
  'CREATE VIEW serial_pilot_release_c_raw_initial AS
SELECT p.*
FROM serial_pilot_release_c_raw_lineage p
WHERE p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=p.round_id AND r.state=''OPEN'')
  AND EXISTS(SELECT 1 FROM stable_source_revision s WHERE s.singleton=1 AND s.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1 AND e.state=''ARMED'')
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=p.raw_admitted_at
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.raw_lease_token AND j.lease_until=p.raw_lease_until)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.raw_operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=p.raw_admitted_at
    AND c.notice_stamp IS NULL AND c.notice_identity IS NULL)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id
    AND s.last_admission_ms=p.raw_pacing_admitted_ms AND s.window_minute=p.raw_pacing_admitted_ms/60000
    AND s.reserved_units=52 AND s.total_admissions=p.raw_pacing_total_admissions)'),
 ('trigger','serial_pilot_release_c_raw_grant_guard','serial_pilot_release_c_raw_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pending p WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id
   AND p.c_ready_digest=NEW.ready_digest AND p.c_ready_verified_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release C RAW grant unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_grant_update','serial_pilot_release_c_raw_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.ready_digest<>NEW.ready_digest OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C RAW grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_grant_no_delete','serial_pilot_release_c_raw_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_grants
BEGIN SELECT RAISE(ABORT,''release C RAW grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_admission_guard','serial_pilot_release_c_raw_admissions',
  'CREATE TRIGGER serial_pilot_release_c_raw_admission_guard
BEFORE INSERT ON serial_pilot_release_c_raw_admissions
WHEN NEW.admitted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.receipt_digest=NEW.receipt_digest
   OR a.operation_token IN (NEW.operation_token,NEW.lease_token) OR a.lease_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token IN (NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_authority p WHERE p.round_id=NEW.round_id AND p.raw_grant_digest=NEW.grant_digest
   AND p.pacing_total_admissions+1=NEW.pacing_total_admissions AND p.lease_token NOT IN (NEW.operation_token,NEW.lease_token))
BEGIN SELECT RAISE(ABORT,''release C RAW admission unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_admission_apply','serial_pilot_release_c_raw_admissions',
  'CREATE TRIGGER serial_pilot_release_c_raw_admission_apply
AFTER INSERT ON serial_pilot_release_c_raw_admissions
BEGIN
  UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
    reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
    last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER),total_admissions=total_admissions+1
    FROM serial_pilot_release_c_after_b_adoptions a JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
    WHERE a.round_id=NEW.round_id AND stable_sheet_pacing.spreadsheet_id=b.spreadsheet_id
      AND stable_sheet_pacing.last_admission_ms=a.pacing_admitted_ms AND stable_sheet_pacing.total_admissions=NEW.pacing_total_admissions-1
      AND CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER)-stable_sheet_pacing.last_admission_ms>=75000
      AND (CASE WHEN stable_sheet_pacing.window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN stable_sheet_pacing.reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW pacing unapplied'') END;
  UPDATE sync_jobs SET status=''PROCESSING'',attempt_count=2,last_error=NULL,next_attempt_at=NULL,
    lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_after_b_adoptions a JOIN serial_pilot_release_c_daily_ready_results ready ON ready.round_id=a.round_id
    WHERE a.round_id=NEW.round_id AND sync_jobs.job_id=a.c_job_id AND sync_jobs.status=''PENDING'' AND sync_jobs.attempt_count=1
      AND sync_jobs.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND sync_jobs.updated_at=ready.verified_at
      AND sync_jobs.lease_token IS NULL AND sync_jobs.lease_until IS NULL AND sync_jobs.next_attempt_at IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW lease unapplied'') END;
  UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,notice_stamp=NULL,notice_identity=NULL,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_after_b_adoptions a JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
    WHERE a.round_id=NEW.round_id AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id
      AND stable_workbook_claims.operation_token=a.c_claim_token AND stable_workbook_claims.state=''HELD''
      AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED'' AND stable_workbook_claims.updated_at=a.adopted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW claim unapplied'') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT NEW.operation_token,a.c_epoch_id,''ADMITTED'',NEW.admitted_at FROM serial_pilot_release_c_after_b_adoptions a
    WHERE a.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_raw_admission_no_update','serial_pilot_release_c_raw_admissions',
  'CREATE TRIGGER serial_pilot_release_c_raw_admission_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_admissions
BEGIN SELECT RAISE(ABORT,''release C RAW admission immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_admission_no_delete','serial_pilot_release_c_raw_admissions',
  'CREATE TRIGGER serial_pilot_release_c_raw_admission_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_admissions
BEGIN SELECT RAISE(ABORT,''release C RAW admission immutable''); END'),
 ('view','serial_pilot_release_c_raw_transition','serial_pilot_release_c_raw_transition',
  'CREATE VIEW serial_pilot_release_c_raw_transition AS
SELECT a.*,old.c_job_id,old.c_claim_token,old.c_epoch_id,old.adopted_at,p.c_expense_id,p.reserved_at,
  original.c_trace_id,b.spreadsheet_id,b.origin_notice_identity,notice.pause_stamp,result.verified_at AS ready_at
FROM serial_pilot_release_c_raw_admissions a
JOIN serial_pilot_release_c_daily_ready_results result ON result.round_id=a.round_id AND result.next_stage=''EXPENSE_RAW''
JOIN serial_pilot_release_c_after_b_adoptions old ON old.round_id=a.round_id
JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=old.round_id AND p.c_claim_token=old.c_claim_token
JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
JOIN serial_pilot_release_c_pause_results pause ON pause.c_claim_token=old.c_claim_token AND pause.observation_digest=old.pause_digest
JOIN serial_pilot_release_c_pause_attempts notice ON notice.c_claim_token=pause.c_claim_token AND notice.attempt_token=pause.attempt_token
JOIN stable_recovery_operations o ON o.epoch_id=old.c_epoch_id AND o.operation_token=old.c_claim_token
  AND o.state=''VERIFIED'' AND o.admitted_at=old.adopted_at AND o.verified_at=result.verified_at'),
 ('trigger','serial_pilot_release_c_raw_claim_insert','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_raw_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=a.operation_token
    AND (c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id)))
BEGIN SELECT RAISE(ABORT,''release C RAW claim fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_raw_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_raw_admissions a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r
     JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=r.round_id AND a.operation_token=OLD.operation_token
     JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_after_b_adoptions origin ON origin.round_id=r.round_id
     JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_claim_token=origin.c_claim_token
       AND reserved.reserved_at=OLD.created_at
     JOIN sync_jobs j ON j.job_id=origin.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
     JOIN stable_recovery_operations o ON o.epoch_id=origin.c_epoch_id AND o.operation_token=a.operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.admitted_at AND o.verified_at IS NULL
     WHERE a.admitted_at=OLD.updated_at AND r.verified_at=NEW.updated_at AND t.pause_stamp=NEW.notice_stamp
       AND b.origin_notice_identity=NEW.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C RAW claim fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_raw_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW claim fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_operation_replace','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_raw_operation_replace
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN serial_pilot_release_c_raw_admissions a ON a.operation_token=o.operation_token
  WHERE o.operation_token=NEW.operation_token OR o.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,''release C RAW operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_cancel','stable_expense_cancellation_writes',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_cancel
BEFORE INSERT ON stable_expense_cancellation_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_daily_evidence','continuous_daily_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_daily_evidence
BEFORE INSERT ON continuous_daily_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_notice','continuous_notice_dispatches',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_notice
BEFORE INSERT ON continuous_notice_dispatches
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_handoff','continuous_normal_notice_handoffs',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_handoff
BEFORE INSERT ON continuous_normal_notice_handoffs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_final_notice','continuous_final_notice_evidence',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_final_notice
BEFORE INSERT ON continuous_final_notice_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_job_update','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type=''EXPENSE'' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.last_error IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_job_id=OLD.job_id AND p.c_expense_id=OLD.entity_key AND original.c_trace_id=OLD.trace_id AND OLD.updated_at=original.c_updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=a.c_claim_token OR o.epoch_id=a.c_epoch_id)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND OLD.attempt_count=1 AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL
   AND NEW.status=''PENDING'' AND NEW.attempt_count=1 AND NEW.last_error=''ISSUE348_RELEASE_C_RAW_READY''
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id AND a.c_job_id=OLD.job_id
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest AND original.c_trace_id=OLD.trace_id
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at AND o.verified_at IS NULL
     WHERE a.lease_token=OLD.lease_token AND a.lease_until=OLD.lease_until AND a.adopted_at=OLD.updated_at
       AND r.verified_at=NEW.updated_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=1 AND OLD.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND OLD.next_attempt_at IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status=''PROCESSING'' AND NEW.attempt_count=2
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.adopted_at
     WHERE a.c_job_id=OLD.job_id AND a.c_expense_id=OLD.entity_key AND a.c_trace_id=OLD.trace_id
       AND a.ready_at=OLD.updated_at AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.admitted_at=NEW.updated_at))
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_after_b_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_after_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_after_b_reservations p ON p.c_claim_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
      OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_pause_results result ON result.c_claim_token=a.c_claim_token AND result.observation_digest=a.pause_digest
     JOIN serial_pilot_release_c_pause_attempts original ON original.c_claim_token=result.c_claim_token AND original.attempt_token=result.attempt_token
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     WHERE a.c_claim_token=OLD.operation_token AND OLD.created_at=p.reserved_at AND OLD.updated_at=p.reserved_at
       AND NEW.updated_at=a.adopted_at AND NEW.notice_stamp=original.pause_stamp AND NEW.notice_identity=b.origin_notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE a.spreadsheet_id=OLD.spreadsheet_id AND a.c_claim_token=OLD.operation_token AND a.operation_token=NEW.operation_token
       AND a.reserved_at=OLD.created_at AND a.adopted_at=OLD.updated_at AND a.admitted_at=NEW.updated_at
       AND a.pause_stamp=OLD.notice_stamp AND a.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_operation','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o
     WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.c_claim_token=NEW.operation_token AND a.adopted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
      OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=a.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.operation_token=NEW.operation_token AND a.admitted_at=NEW.admitted_at))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_pause_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_raw_pause_grants','serial_pilot_release_c_raw_pause_grants',
  'CREATE TABLE serial_pilot_release_c_raw_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(round_id),
  raw_receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(receipt_digest),
  raw_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  raw_lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_raw_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_c_raw_pause_attempts','serial_pilot_release_c_raw_pause_attempts',
  'CREATE TABLE serial_pilot_release_c_raw_pause_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_admissions(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_raw_pause_spends','serial_pilot_release_c_raw_pause_spends',
  'CREATE TABLE serial_pilot_release_c_raw_pause_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_pause_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_c_raw_pause_results','serial_pilot_release_c_raw_pause_results',
  'CREATE TABLE serial_pilot_release_c_raw_pause_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_pause_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_grants(grant_digest),
  pause_digest TEXT NOT NULL UNIQUE CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_raw_pause_pending','serial_pilot_release_c_raw_pause_pending',
  'CREATE VIEW serial_pilot_release_c_raw_pause_pending AS
SELECT p.round_id, p.grant_digest, p.c_job_id, p.c_claim_token, p.c_epoch_id, p.pause_digest, p.lease_token,
  p.adopted_at, p.lease_until, p.pacing_admitted_ms, p.pacing_total_admissions, p.adoption_digest,
  p.spreadsheet_id, p.receipt_digest, p.c_source_revision, p.c_source_digest, p.c_expense_id, p.c_trace_id,
  p.incident_fingerprint, p.b_job_id, p.close_token, p.close_digest, p.posting_month, p.c_pause_stamp,
  p.c_pause_attempt_token, p.c_pause_request_digest, p.c_pause_dispatch_token, p.origin_notice_identity,
  p.notice_style_digest, p.notice_sheet_id, p.notice_sheet_name, p.daily_sheet_id, p.daily_sheet_name,
  p.raw_sheet_id, p.raw_sheet_name, p.detail_sheet_id, p.detail_sheet_name, p.worker_version, p.writer_digest,
  p.external_fence_digest, p.prepare_token, p.marker, p.target_row, p.before_rows, p.before_columns, p.blank_tail,
  p.before_digest, p.payload_digest, p.request_body, p.request_digest, p.daily_grant_digest, p.daily_fence,
  p.journal_rowid, p.journal_state, p.dispatch_token, p.proof_grant_digest, p.proof_worker, p.proof_reader,
  p.proof_fence, p.preimage_digest, p.proof_digest, p.verified_at, p.c_ready_attempt_token,
  p.c_ready_dispatch_token, p.c_ready_status, p.c_ready_stamp, p.c_ready_request_body, p.c_ready_request_digest,
  p.c_ready_dispatch_grant_digest, p.c_ready_dispatch_fence, p.c_ready_observer_grant_digest,
  p.c_ready_observer_fence, p.c_ready_digest, p.c_ready_verified_at, p.c_ready_next_stage, p.raw_operation_token,
  p.raw_lease_token, p.raw_lease_until, p.raw_admitted_at, p.raw_pacing_limit, p.raw_pacing_total_admissions,
  p.raw_pacing_admitted_ms, p.raw_receipt_digest, p.raw_grant_digest, p.raw_worker, p.raw_reader, p.raw_fence
FROM serial_pilot_release_c_raw_initial p
WHERE p.raw_lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r WHERE r.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.marker_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>p.evidence_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token IN(p.c_claim_token,p.raw_operation_token)
    OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_pause_authority','serial_pilot_release_c_raw_pause_authority',
  'CREATE VIEW serial_pilot_release_c_raw_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_raw_pause_pending p
JOIN serial_pilot_release_c_raw_pause_grants g ON g.round_id=p.round_id AND g.raw_receipt_digest=p.raw_receipt_digest
  AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND p.raw_admitted_at<=g.approved_at AND g.expires_at<=p.raw_lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_raw_pause_spent','serial_pilot_release_c_raw_pause_spent',
  'CREATE VIEW serial_pilot_release_c_raw_pause_spent AS
SELECT a.round_id,a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.raw_receipt_digest,g.raw_operation_token,g.raw_lease_token,g.approved_at AS dispatch_approved_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_raw_pause_attempts a
JOIN serial_pilot_release_c_raw_pause_spends s ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token
  AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_c_raw_pause_grants g ON g.grant_digest=a.grant_digest AND g.round_id=a.round_id AND g.mode=''DISPATCH''
  AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_raw_pause_positive','serial_pilot_release_c_raw_pause_positive',
  'CREATE VIEW serial_pilot_release_c_raw_pause_positive AS
SELECT p.round_id, p.grant_digest, p.c_job_id, p.c_claim_token, p.c_epoch_id, p.pause_digest, p.lease_token,
  p.adopted_at, p.lease_until, p.pacing_admitted_ms, p.pacing_total_admissions, p.adoption_digest,
  p.spreadsheet_id, p.receipt_digest, p.c_source_revision, p.c_source_digest, p.c_expense_id, p.c_trace_id,
  p.incident_fingerprint, p.b_job_id, p.close_token, p.close_digest, p.posting_month, p.c_pause_stamp,
  p.c_pause_attempt_token, p.c_pause_request_digest, p.c_pause_dispatch_token, p.origin_notice_identity,
  p.notice_style_digest, p.notice_sheet_id, p.notice_sheet_name, p.daily_sheet_id, p.daily_sheet_name,
  p.raw_sheet_id, p.raw_sheet_name, p.detail_sheet_id, p.detail_sheet_name, p.worker_version, p.writer_digest,
  p.external_fence_digest, p.prepare_token, p.marker, p.target_row, p.before_rows, p.before_columns, p.blank_tail,
  p.before_digest, p.payload_digest, p.request_body, p.request_digest, p.daily_grant_digest, p.daily_fence,
  p.journal_rowid, p.journal_state, p.dispatch_token, p.proof_grant_digest, p.proof_worker, p.proof_reader,
  p.proof_fence, p.preimage_digest, p.proof_digest, p.verified_at, p.c_ready_attempt_token,
  p.c_ready_dispatch_token, p.c_ready_status, p.c_ready_stamp, p.c_ready_request_body, p.c_ready_request_digest,
  p.c_ready_dispatch_grant_digest, p.c_ready_dispatch_fence, p.c_ready_observer_grant_digest,
  p.c_ready_observer_fence, p.c_ready_digest, p.c_ready_verified_at, p.c_ready_next_stage, p.raw_operation_token,
  p.raw_lease_token, p.raw_lease_until, p.raw_admitted_at, p.raw_pacing_limit, p.raw_pacing_total_admissions,
  p.raw_pacing_admitted_ms, p.raw_receipt_digest, p.raw_grant_digest, p.raw_worker, p.raw_reader, p.raw_fence,
  s.attempt_token AS raw_pause_attempt_token,s.dispatch_token AS raw_pause_dispatch_token,
  s.pause_stamp AS raw_pause_stamp,s.request_body AS raw_pause_request_body,s.request_digest AS raw_pause_request_digest,
  s.dispatch_grant_digest AS raw_pause_dispatch_grant_digest,s.dispatch_fence AS raw_pause_dispatch_fence,
  g.grant_digest AS raw_pause_observer_grant_digest,g.external_fence_digest AS raw_pause_observer_fence,
  r.pause_digest AS raw_pause_digest,r.verified_at AS raw_pause_verified_at
FROM serial_pilot_release_c_raw_lineage p
JOIN serial_pilot_release_c_raw_pause_results r ON r.round_id=p.round_id
JOIN serial_pilot_release_c_raw_pause_spent s ON s.round_id=p.round_id AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.raw_receipt_digest=p.raw_receipt_digest AND s.raw_operation_token=p.raw_operation_token
  AND s.raw_lease_token=p.raw_lease_token AND p.raw_admitted_at<=s.dispatch_approved_at AND s.dispatch_expires_at<=p.raw_lease_until
JOIN serial_pilot_release_c_raw_pause_grants g ON g.grant_digest=r.observation_grant_digest AND g.round_id=p.round_id
  AND g.raw_receipt_digest=p.raw_receipt_digest AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token AND s.started_at<=g.approved_at AND g.expires_at<=p.raw_lease_until
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_raw_pause_attached','serial_pilot_release_c_raw_pause_attached',
  'CREATE VIEW serial_pilot_release_c_raw_pause_attached AS
SELECT p.* FROM serial_pilot_release_c_raw_pause_positive p
WHERE p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=p.round_id AND r.state=''OPEN'')
  AND EXISTS(SELECT 1 FROM stable_source_revision s WHERE s.singleton=1 AND s.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1 AND e.state=''ARMED'')
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=p.raw_admitted_at
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.raw_lease_token AND j.lease_until=p.raw_lease_until)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.raw_operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=p.raw_pause_verified_at
    AND c.notice_stamp=p.raw_pause_stamp AND c.notice_identity=p.origin_notice_identity)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id
    AND s.last_admission_ms=p.raw_pacing_admitted_ms AND s.window_minute=p.raw_pacing_admitted_ms/60000
    AND s.reserved_units=52 AND s.total_admissions=p.raw_pacing_total_admissions)'),
 ('trigger','serial_pilot_release_c_raw_pause_grant_guard','serial_pilot_release_c_raw_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_pending p WHERE p.round_id=NEW.round_id
   AND p.raw_receipt_digest=NEW.raw_receipt_digest AND p.raw_operation_token=NEW.raw_operation_token AND p.raw_lease_token=NEW.raw_lease_token
   AND p.raw_admitted_at<=NEW.approved_at AND NEW.expires_at<=p.raw_lease_until
   AND ((NEW.mode=''DISPATCH'' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_attempts a WHERE a.round_id=p.round_id))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_spent s
      WHERE s.round_id=p.round_id AND s.raw_receipt_digest=p.raw_receipt_digest AND s.raw_operation_token=p.raw_operation_token
        AND s.raw_lease_token=p.raw_lease_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE grant unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_grant_update','serial_pilot_release_c_raw_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.raw_receipt_digest<>NEW.raw_receipt_digest
 OR OLD.raw_operation_token<>NEW.raw_operation_token OR OLD.raw_lease_token<>NEW.raw_lease_token
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_grant_no_delete','serial_pilot_release_c_raw_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_grants
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_attempt_guard','serial_pilot_release_c_raw_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_attempts t WHERE t.rowid=NEW.rowid OR t.round_id=NEW.round_id
   OR t.grant_digest=NEW.grant_digest OR t.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a WHERE a.round_id=NEW.round_id
   AND a.pause_grant_digest=NEW.grant_digest AND a.mode=''DISPATCH'' AND NEW.pause_stamp>a.c_ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',a.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',a.c_ready_status,''replacement'',''พักแก้ไฟล์'',''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',a.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',a.c_ready_stamp,''replacement'',NEW.pause_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_spend_guard','serial_pilot_release_c_raw_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a JOIN serial_pilot_release_c_raw_pause_attempts t
   ON t.round_id=a.round_id AND t.grant_digest=a.pause_grant_digest
   WHERE a.round_id=NEW.round_id AND a.mode=''DISPATCH'' AND t.attempt_token=NEW.attempt_token
     AND t.request_digest=NEW.request_digest AND t.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE spend unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_result_guard','serial_pilot_release_c_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_result_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token
   OR r.observation_grant_digest=NEW.observation_grant_digest OR r.pause_digest=NEW.pause_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a JOIN serial_pilot_release_c_raw_pause_spent s
   ON s.round_id=a.round_id AND s.raw_receipt_digest=a.raw_receipt_digest AND s.raw_operation_token=a.raw_operation_token
   AND s.raw_lease_token=a.raw_lease_token
   WHERE a.round_id=NEW.round_id AND a.mode=''OBSERVE'' AND a.pause_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.attempt_token=a.observer_attempt_token
     AND s.dispatch_approved_at>=a.raw_admitted_at AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE receipt unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_result_apply','serial_pilot_release_c_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_result_apply
AFTER INSERT ON serial_pilot_release_c_raw_pause_results
BEGIN
  UPDATE stable_workbook_claims SET notice_stamp=t.pause_stamp,notice_identity=b.origin_notice_identity,updated_at=NEW.verified_at
    FROM serial_pilot_release_c_raw_admissions a
    JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
    JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=a.round_id AND t.attempt_token=NEW.attempt_token
    WHERE a.round_id=NEW.round_id AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id
      AND stable_workbook_claims.operation_token=a.operation_token AND stable_workbook_claims.state=''HELD''
      AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED'' AND stable_workbook_claims.updated_at=a.admitted_at
      AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
      AND stable_workbook_claims.notice_identity IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW PAUSE claim unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_raw_pause_attempt_no_update','serial_pilot_release_c_raw_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_attempt_no_delete','serial_pilot_release_c_raw_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_spend_no_update','serial_pilot_release_c_raw_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_spends
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_spend_no_delete','serial_pilot_release_c_raw_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_spends
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_result_no_update','serial_pilot_release_c_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_results
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_result_no_delete','serial_pilot_release_c_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_results
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_raw_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_raw_admissions a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r
     JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=r.round_id AND a.operation_token=OLD.operation_token
     JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_after_b_adoptions origin ON origin.round_id=r.round_id
     JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_claim_token=origin.c_claim_token
       AND reserved.reserved_at=OLD.created_at
     JOIN sync_jobs j ON j.job_id=origin.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
     JOIN stable_recovery_operations o ON o.epoch_id=origin.c_epoch_id AND o.operation_token=a.operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.admitted_at AND o.verified_at IS NULL
     WHERE a.admitted_at=OLD.updated_at AND r.verified_at=NEW.updated_at AND t.pause_stamp=NEW.notice_stamp
       AND b.origin_notice_identity=NEW.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C RAW claim fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_pause_integrity AS
SELECT verified FROM serial_pilot_release_c_raw_integrity
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_catalogue);
