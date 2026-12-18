-- Sealed PAUSE for an already reserved completed-B C, before any C lease.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(round_id),
  c_job_id TEXT NOT NULL,
  c_claim_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(c_claim_token),
  c_epoch_id TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(c_epoch_id),
  reservation_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(receipt_digest),
  b_close_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_final_closes(close_digest),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_pause_attempts (
  c_claim_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_after_b_reservations(c_claim_token),
  round_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36 AND attempt_token<>c_claim_token),
  pause_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_pause_spends (
  c_claim_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_pause_attempts(c_claim_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token NOT IN (c_claim_token,attempt_token)),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_pause_results (
  c_claim_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_pause_spends(c_claim_token),
  round_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(round_id),
  c_job_id TEXT NOT NULL UNIQUE,
  c_epoch_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(c_epoch_id),
  reservation_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(receipt_digest),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_grants(grant_digest),
  observation_digest TEXT NOT NULL UNIQUE CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_pause_scope AS
SELECT p.*
FROM serial_pilot_release_c_after_b_lineage p
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id AND s.spreadsheet_id=p.spreadsheet_id
  AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision
JOIN stable_source_revision v ON v.singleton=1 AND v.revision=p.c_source_revision
JOIN stable_sync_cutover state ON state.singleton=1 AND state.state='ACTIVE'
JOIN stable_recovery_epochs e ON e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id AND e.target_type='EXPENSE'
  AND e.target_key=p.c_expense_id AND e.target_version=1 AND e.state='ARMED' AND e.updated_at=p.reserved_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.c_claim_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
  AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id AND j.entity_version=1
  AND j.trace_id=p.c_trace_id AND j.updated_at=p.c_updated_at AND j.status='PENDING' AND j.attempt_count=0
  AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL
  AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=p.spreadsheet_id AND cut.state='ACTIVE'
  AND cut.legacy_sheet_id=p.notice_sheet_id AND cut.legacy_sheet_name=p.notice_sheet_name
  AND cut.continuous_sheet_id=p.daily_sheet_id AND cut.continuous_sheet_name=p.daily_sheet_name
  AND cut.raw_sheet_id=p.raw_sheet_id AND cut.raw_sheet_name=p.raw_sheet_name
  AND cut.detail_sheet_id=p.detail_sheet_id AND cut.detail_sheet_name=p.detail_sheet_name
JOIN expense_events b ON b.expense_id=p.expense_id AND b.version=p.source_version AND b.status='CONFIRMED'
  AND date(b.transaction_date,'+0 days')=b.transaction_date AND substr(b.transaction_date,1,7)=p.posting_month
JOIN expense_events successor ON successor.expense_id=p.c_expense_id AND successor.version=1 AND successor.status='CONFIRMED'
  AND date(successor.transaction_date,'+0 days')=successor.transaction_date AND substr(successor.transaction_date,1,7)=p.posting_month
JOIN continuous_daily_post_cutover_expenses prior ON prior.expense_id=p.expense_id AND prior.spreadsheet_id=p.spreadsheet_id
JOIN continuous_daily_post_cutover_expenses selected ON selected.expense_id=p.c_expense_id AND selected.spreadsheet_id=p.spreadsheet_id
WHERE p.source_version=1 AND p.c_source_revision=p.source_revision AND p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND (SELECT count(*) FROM serial_pilot_round_items member WHERE member.round_id=r.round_id)=r.selected_count
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs other WHERE other.spreadsheet_id=p.spreadsheet_id AND other.epoch_id<>p.c_epoch_id
    AND (other.state IN ('ARMED','REVIEW') OR (other.target_type='EXPENSE' AND other.target_key=p.c_expense_id AND other.target_version=1)))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN stable_recovery_epochs active ON active.epoch_id=o.epoch_id
    WHERE active.spreadsheet_id=p.spreadsheet_id AND o.state='ADMITTED')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id OR q.c_job_id=p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type='EXPENSE' AND pre.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key IN (p.expense_id,p.c_expense_id) AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN
    ('EXPENSE:'||p.expense_id||':1','EXPENSE:'||p.expense_id||':2','EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id IN (p.c_expense_id,p.expense_id)
     OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|' OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w
    WHERE w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w
    WHERE w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index i
    WHERE i.entity_key=p.c_expense_id OR substr(i.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h WHERE h.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence h WHERE h.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches h WHERE h.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.entity_id IN (p.c_expense_id,p.expense_id)
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_pause_scope p
JOIN serial_pilot_release_c_pause_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id AND g.c_claim_token=p.c_claim_token
  AND g.c_epoch_id=p.c_epoch_id AND g.reservation_digest=p.receipt_digest AND g.b_close_digest=p.close_digest
  AND g.c_source_revision=p.c_source_revision AND g.c_source_digest=p.c_source_digest AND p.reserved_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_grants other WHERE (other.round_id=g.round_id OR other.c_claim_token=g.c_claim_token)
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_pause_spent AS
SELECT a.c_claim_token,a.round_id,a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,s.dispatch_token,s.started_at,
  g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence
FROM serial_pilot_release_c_pause_attempts a
JOIN serial_pilot_release_c_pause_spends s ON s.c_claim_token=a.c_claim_token AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
  AND s.started_at>=a.prepared_at
JOIN serial_pilot_release_c_pause_grants g ON g.grant_digest=a.grant_digest AND g.mode='DISPATCH' AND g.c_claim_token=a.c_claim_token AND g.round_id=a.round_id
  AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_pause_positive AS
SELECT p.spreadsheet_id,p.round_id,p.incident_fingerprint,p.job_id,p.operation_token,p.lease_token,p.epoch_id,
  p.expense_id,p.trace_id,p.source_version,p.source_revision,p.source_digest,p.posting_month,p.admission_token,
  p.stage_index,p.item_count,p.plan_digest,p.plan_json,p.plan_ready_digest,p.predecessor_ready_digest,p.predecessor_proof_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,p.raw_rows,
  p.detail_sheet_id,p.detail_sheet_name,p.detail_rows,p.origin_notice_identity,p.notice_style_digest,
  p.ready_status,p.ready_stamp,p.attempt_token,p.dispatch_token,p.request_body,p.request_digest,p.pause_stamp,p.pause_digest,
  p.dispatch_grant_digest,p.dispatch_fence,p.observation_grant_digest,p.observer_fence,
  p.final_proof_grant_digest,p.final_proof_fence,p.seal_token,p.proof_digest,p.projection_manifest,p.manifest_digest,p.provider_digest,
  p.close_token,p.close_digest,p.recorded_ready_status,p.recorded_ready_stamp,p.ready_attempt_token,p.ready_dispatch_token,
  p.ready_request_body,p.ready_request_digest,p.close_observer_grant_digest,p.close_observer_fence,
  p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_updated_at,p.c_claim_token,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.receipt_digest,p.reserved_at,p.successor_worker,p.successor_grant_digest,p.successor_fence,
  s.attempt_token AS c_pause_attempt_token,s.pause_stamp AS c_pause_stamp,s.request_body AS c_pause_request_body,s.request_digest AS c_pause_request_digest,
  s.dispatch_token AS c_pause_dispatch_token,s.dispatch_grant_digest AS c_pause_dispatch_grant_digest,s.dispatch_fence AS c_pause_dispatch_fence,
  observer.grant_digest AS c_pause_observer_grant_digest,observer.external_fence_digest AS c_pause_observer_fence,
  r.observation_digest AS c_pause_digest,r.verified_at AS c_pause_verified_at
FROM serial_pilot_release_c_after_b_lineage p
JOIN serial_pilot_release_c_pause_results r ON r.round_id=p.round_id AND r.c_claim_token=p.c_claim_token AND r.c_job_id=p.c_job_id
  AND r.c_epoch_id=p.c_epoch_id AND r.reservation_digest=p.receipt_digest
JOIN serial_pilot_release_c_pause_spent s ON s.round_id=p.round_id AND s.c_claim_token=p.c_claim_token
  AND s.attempt_token=r.attempt_token AND s.dispatch_token=r.dispatch_token
JOIN serial_pilot_release_c_pause_grants original ON original.grant_digest=s.dispatch_grant_digest AND original.round_id=p.round_id AND original.c_job_id=p.c_job_id AND original.c_claim_token=p.c_claim_token
  AND original.c_epoch_id=p.c_epoch_id AND original.reservation_digest=p.receipt_digest AND original.b_close_digest=p.close_digest
  AND original.c_source_revision=p.c_source_revision AND original.c_source_digest=p.c_source_digest
  AND p.reserved_at<=original.approved_at
JOIN serial_pilot_release_c_pause_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.mode='OBSERVE' AND observer.round_id=p.round_id AND observer.c_job_id=p.c_job_id AND observer.c_claim_token=p.c_claim_token
  AND observer.c_epoch_id=p.c_epoch_id AND observer.reservation_digest=p.receipt_digest AND observer.b_close_digest=p.close_digest
  AND observer.c_source_revision=p.c_source_revision AND observer.c_source_digest=p.c_source_digest
  AND observer.observer_attempt_token=s.attempt_token AND s.started_at<=observer.approved_at
  AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_c_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.round_id=NEW.round_id OR g.c_claim_token=NEW.c_claim_token) AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_scope p WHERE NEW.round_id=p.round_id AND NEW.c_job_id=p.c_job_id AND NEW.c_claim_token=p.c_claim_token
  AND NEW.c_epoch_id=p.c_epoch_id AND NEW.reservation_digest=p.receipt_digest AND NEW.b_close_digest=p.close_digest
  AND NEW.c_source_revision=p.c_source_revision AND NEW.c_source_digest=p.c_source_digest AND p.reserved_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_results r WHERE r.c_claim_token=p.c_claim_token)
   AND ((NEW.mode='DISPATCH' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_attempts a WHERE a.c_claim_token=p.c_claim_token))
    OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_spent s JOIN serial_pilot_release_c_pause_grants original
      ON original.grant_digest=s.dispatch_grant_digest AND original.round_id=p.round_id AND original.c_job_id=p.c_job_id AND original.c_claim_token=p.c_claim_token
  AND original.c_epoch_id=p.c_epoch_id AND original.reservation_digest=p.receipt_digest AND original.b_close_digest=p.close_digest
  AND original.c_source_revision=p.c_source_revision AND original.c_source_digest=p.c_source_digest
      WHERE s.c_claim_token=p.c_claim_token AND s.round_id=p.round_id AND s.attempt_token=NEW.observer_attempt_token
        AND s.started_at<=NEW.approved_at AND p.reserved_at<=original.approved_at))))
BEGIN SELECT RAISE(ABORT,'release C PAUSE grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_c_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.c_job_id<>NEW.c_job_id OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_epoch_id<>NEW.c_epoch_id
 OR OLD.reservation_digest<>NEW.reservation_digest OR OLD.b_close_digest<>NEW.b_close_digest
 OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_pause_grants
BEGIN SELECT RAISE(ABORT,'release C PAUSE grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_pause_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_attempts a WHERE a.rowid=NEW.rowid OR a.c_claim_token=NEW.c_claim_token
   OR a.round_id=NEW.round_id OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_authority p WHERE p.round_id=NEW.round_id AND p.c_claim_token=NEW.c_claim_token
   AND p.pause_grant_digest=NEW.grant_digest AND p.mode='DISPATCH'
   AND NEW.pause_stamp NOT IN (p.recorded_ready_stamp,p.pause_stamp)
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find',p.recorded_ready_status,'replacement','พักแก้ไฟล์','matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',p.recorded_ready_stamp,'replacement',NEW.pause_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release C PAUSE attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_c_pause_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_spends s WHERE s.rowid=NEW.rowid OR s.c_claim_token=NEW.c_claim_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_authority p JOIN serial_pilot_release_c_pause_attempts a ON a.c_claim_token=p.c_claim_token
   AND a.round_id=p.round_id AND a.grant_digest=p.pause_grant_digest
   WHERE p.c_claim_token=NEW.c_claim_token AND p.mode='DISPATCH'
     AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release C PAUSE spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_result_guard
BEFORE INSERT ON serial_pilot_release_c_pause_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_results r WHERE r.rowid=NEW.rowid OR r.c_claim_token=NEW.c_claim_token OR r.round_id=NEW.round_id
   OR r.c_job_id=NEW.c_job_id OR r.c_epoch_id=NEW.c_epoch_id OR r.reservation_digest=NEW.reservation_digest
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token
   OR r.observation_grant_digest=NEW.observation_grant_digest OR r.observation_digest=NEW.observation_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_authority p
   JOIN serial_pilot_release_c_pause_spent s ON s.c_claim_token=p.c_claim_token AND s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_c_pause_grants original ON original.grant_digest=s.dispatch_grant_digest AND original.round_id=p.round_id AND original.c_job_id=p.c_job_id AND original.c_claim_token=p.c_claim_token
  AND original.c_epoch_id=p.c_epoch_id AND original.reservation_digest=p.receipt_digest AND original.b_close_digest=p.close_digest
  AND original.c_source_revision=p.c_source_revision AND original.c_source_digest=p.c_source_digest
   WHERE p.mode='OBSERVE' AND p.pause_grant_digest=NEW.observation_grant_digest AND p.c_claim_token=NEW.c_claim_token
     AND p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id AND p.c_epoch_id=NEW.c_epoch_id AND p.receipt_digest=NEW.reservation_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,'release C PAUSE receipt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_pause_attempts
BEGIN SELECT RAISE(ABORT,'release C PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_pause_attempts
BEGIN SELECT RAISE(ABORT,'release C PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_pause_spends
BEGIN SELECT RAISE(ABORT,'release C PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_pause_spends
BEGIN SELECT RAISE(ABORT,'release C PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_pause_results
BEGIN SELECT RAISE(ABORT,'release C PAUSE evidence immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_pause_results
BEGIN SELECT RAISE(ABORT,'release C PAUSE evidence immutable'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_pause_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_pause_grants','serial_pilot_release_c_pause_grants',
  'CREATE TABLE serial_pilot_release_c_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(round_id),
  c_job_id TEXT NOT NULL,
  c_claim_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(c_claim_token),
  c_epoch_id TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(c_epoch_id),
  reservation_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(receipt_digest),
  b_close_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_final_closes(close_digest),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT'),
 ('table','serial_pilot_release_c_pause_attempts','serial_pilot_release_c_pause_attempts',
  'CREATE TABLE serial_pilot_release_c_pause_attempts (
  c_claim_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_after_b_reservations(c_claim_token),
  round_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36 AND attempt_token<>c_claim_token),
  pause_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_pause_spends','serial_pilot_release_c_pause_spends',
  'CREATE TABLE serial_pilot_release_c_pause_spends (
  c_claim_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_pause_attempts(c_claim_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token NOT IN (c_claim_token,attempt_token)),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_c_pause_results','serial_pilot_release_c_pause_results',
  'CREATE TABLE serial_pilot_release_c_pause_results (
  c_claim_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_pause_spends(c_claim_token),
  round_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(round_id),
  c_job_id TEXT NOT NULL UNIQUE,
  c_epoch_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(c_epoch_id),
  reservation_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(receipt_digest),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_pause_grants(grant_digest),
  observation_digest TEXT NOT NULL UNIQUE CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT'),
 ('view','serial_pilot_release_c_pause_scope','serial_pilot_release_c_pause_scope',
  'CREATE VIEW serial_pilot_release_c_pause_scope AS
SELECT p.*
FROM serial_pilot_release_c_after_b_lineage p
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state=''OPEN''
JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id AND s.spreadsheet_id=p.spreadsheet_id
  AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision
JOIN stable_source_revision v ON v.singleton=1 AND v.revision=p.c_source_revision
JOIN stable_sync_cutover state ON state.singleton=1 AND state.state=''ACTIVE''
JOIN stable_recovery_epochs e ON e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id AND e.target_type=''EXPENSE''
  AND e.target_key=p.c_expense_id AND e.target_version=1 AND e.state=''ARMED'' AND e.updated_at=p.reserved_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.c_claim_token
  AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
  AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id AND j.entity_version=1
  AND j.trace_id=p.c_trace_id AND j.updated_at=p.c_updated_at AND j.status=''PENDING'' AND j.attempt_count=0
  AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL
  AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=p.spreadsheet_id AND cut.state=''ACTIVE''
  AND cut.legacy_sheet_id=p.notice_sheet_id AND cut.legacy_sheet_name=p.notice_sheet_name
  AND cut.continuous_sheet_id=p.daily_sheet_id AND cut.continuous_sheet_name=p.daily_sheet_name
  AND cut.raw_sheet_id=p.raw_sheet_id AND cut.raw_sheet_name=p.raw_sheet_name
  AND cut.detail_sheet_id=p.detail_sheet_id AND cut.detail_sheet_name=p.detail_sheet_name
JOIN expense_events b ON b.expense_id=p.expense_id AND b.version=p.source_version AND b.status=''CONFIRMED''
  AND date(b.transaction_date,''+0 days'')=b.transaction_date AND substr(b.transaction_date,1,7)=p.posting_month
JOIN expense_events successor ON successor.expense_id=p.c_expense_id AND successor.version=1 AND successor.status=''CONFIRMED''
  AND date(successor.transaction_date,''+0 days'')=successor.transaction_date AND substr(successor.transaction_date,1,7)=p.posting_month
JOIN continuous_daily_post_cutover_expenses prior ON prior.expense_id=p.expense_id AND prior.spreadsheet_id=p.spreadsheet_id
JOIN continuous_daily_post_cutover_expenses selected ON selected.expense_id=p.c_expense_id AND selected.spreadsheet_id=p.spreadsheet_id
WHERE p.source_version=1 AND p.c_source_revision=p.source_revision AND p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND (SELECT count(*) FROM serial_pilot_round_items member WHERE member.round_id=r.round_id)=r.selected_count
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs other WHERE other.spreadsheet_id=p.spreadsheet_id AND other.epoch_id<>p.c_epoch_id
    AND (other.state IN (''ARMED'',''REVIEW'') OR (other.target_type=''EXPENSE'' AND other.target_key=p.c_expense_id AND other.target_version=1)))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN stable_recovery_epochs active ON active.epoch_id=o.epoch_id
    WHERE active.spreadsheet_id=p.spreadsheet_id AND o.state=''ADMITTED'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id OR q.c_job_id=p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type=''EXPENSE'' AND pre.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key IN (p.expense_id,p.c_expense_id) AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN
    (''EXPENSE:''||p.expense_id||'':1'',''EXPENSE:''||p.expense_id||'':2'',''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id IN (p.c_expense_id,p.expense_id)
     OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'' OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w
    WHERE w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w
    WHERE w.entity_id=p.c_expense_id OR substr(w.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index i
    WHERE i.entity_key=p.c_expense_id OR substr(i.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h WHERE h.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence h WHERE h.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches h WHERE h.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.entity_id IN (p.c_expense_id,p.expense_id)
    OR (w.spreadsheet_id=p.spreadsheet_id AND w.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_pause_authority','serial_pilot_release_c_pause_authority',
  'CREATE VIEW serial_pilot_release_c_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_pause_scope p
JOIN serial_pilot_release_c_pause_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id AND g.c_claim_token=p.c_claim_token
  AND g.c_epoch_id=p.c_epoch_id AND g.reservation_digest=p.receipt_digest AND g.b_close_digest=p.close_digest
  AND g.c_source_revision=p.c_source_revision AND g.c_source_digest=p.c_source_digest AND p.reserved_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_grants other WHERE (other.round_id=g.round_id OR other.c_claim_token=g.c_claim_token)
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_pause_spent','serial_pilot_release_c_pause_spent',
  'CREATE VIEW serial_pilot_release_c_pause_spent AS
SELECT a.c_claim_token,a.round_id,a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,s.dispatch_token,s.started_at,
  g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence
FROM serial_pilot_release_c_pause_attempts a
JOIN serial_pilot_release_c_pause_spends s ON s.c_claim_token=a.c_claim_token AND s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
  AND s.started_at>=a.prepared_at
JOIN serial_pilot_release_c_pause_grants g ON g.grant_digest=a.grant_digest AND g.mode=''DISPATCH'' AND g.c_claim_token=a.c_claim_token AND g.round_id=a.round_id
  AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_pause_positive','serial_pilot_release_c_pause_positive',
  'CREATE VIEW serial_pilot_release_c_pause_positive AS
SELECT p.spreadsheet_id,p.round_id,p.incident_fingerprint,p.job_id,p.operation_token,p.lease_token,p.epoch_id,
  p.expense_id,p.trace_id,p.source_version,p.source_revision,p.source_digest,p.posting_month,p.admission_token,
  p.stage_index,p.item_count,p.plan_digest,p.plan_json,p.plan_ready_digest,p.predecessor_ready_digest,p.predecessor_proof_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,p.raw_rows,
  p.detail_sheet_id,p.detail_sheet_name,p.detail_rows,p.origin_notice_identity,p.notice_style_digest,
  p.ready_status,p.ready_stamp,p.attempt_token,p.dispatch_token,p.request_body,p.request_digest,p.pause_stamp,p.pause_digest,
  p.dispatch_grant_digest,p.dispatch_fence,p.observation_grant_digest,p.observer_fence,
  p.final_proof_grant_digest,p.final_proof_fence,p.seal_token,p.proof_digest,p.projection_manifest,p.manifest_digest,p.provider_digest,
  p.close_token,p.close_digest,p.recorded_ready_status,p.recorded_ready_stamp,p.ready_attempt_token,p.ready_dispatch_token,
  p.ready_request_body,p.ready_request_digest,p.close_observer_grant_digest,p.close_observer_fence,
  p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_updated_at,p.c_claim_token,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.receipt_digest,p.reserved_at,p.successor_worker,p.successor_grant_digest,p.successor_fence,
  s.attempt_token AS c_pause_attempt_token,s.pause_stamp AS c_pause_stamp,s.request_body AS c_pause_request_body,s.request_digest AS c_pause_request_digest,
  s.dispatch_token AS c_pause_dispatch_token,s.dispatch_grant_digest AS c_pause_dispatch_grant_digest,s.dispatch_fence AS c_pause_dispatch_fence,
  observer.grant_digest AS c_pause_observer_grant_digest,observer.external_fence_digest AS c_pause_observer_fence,
  r.observation_digest AS c_pause_digest,r.verified_at AS c_pause_verified_at
FROM serial_pilot_release_c_after_b_lineage p
JOIN serial_pilot_release_c_pause_results r ON r.round_id=p.round_id AND r.c_claim_token=p.c_claim_token AND r.c_job_id=p.c_job_id
  AND r.c_epoch_id=p.c_epoch_id AND r.reservation_digest=p.receipt_digest
JOIN serial_pilot_release_c_pause_spent s ON s.round_id=p.round_id AND s.c_claim_token=p.c_claim_token
  AND s.attempt_token=r.attempt_token AND s.dispatch_token=r.dispatch_token
JOIN serial_pilot_release_c_pause_grants original ON original.grant_digest=s.dispatch_grant_digest AND original.round_id=p.round_id AND original.c_job_id=p.c_job_id AND original.c_claim_token=p.c_claim_token
  AND original.c_epoch_id=p.c_epoch_id AND original.reservation_digest=p.receipt_digest AND original.b_close_digest=p.close_digest
  AND original.c_source_revision=p.c_source_revision AND original.c_source_digest=p.c_source_digest
  AND p.reserved_at<=original.approved_at
JOIN serial_pilot_release_c_pause_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.mode=''OBSERVE'' AND observer.round_id=p.round_id AND observer.c_job_id=p.c_job_id AND observer.c_claim_token=p.c_claim_token
  AND observer.c_epoch_id=p.c_epoch_id AND observer.reservation_digest=p.receipt_digest AND observer.b_close_digest=p.close_digest
  AND observer.c_source_revision=p.c_source_revision AND observer.c_source_digest=p.c_source_digest
  AND observer.observer_attempt_token=s.attempt_token AND s.started_at<=observer.approved_at
  AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at)'),
 ('trigger','serial_pilot_release_c_pause_grant_guard','serial_pilot_release_c_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_c_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.round_id=NEW.round_id OR g.c_claim_token=NEW.c_claim_token) AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_scope p WHERE NEW.round_id=p.round_id AND NEW.c_job_id=p.c_job_id AND NEW.c_claim_token=p.c_claim_token
  AND NEW.c_epoch_id=p.c_epoch_id AND NEW.reservation_digest=p.receipt_digest AND NEW.b_close_digest=p.close_digest
  AND NEW.c_source_revision=p.c_source_revision AND NEW.c_source_digest=p.c_source_digest AND p.reserved_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_results r WHERE r.c_claim_token=p.c_claim_token)
   AND ((NEW.mode=''DISPATCH'' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_attempts a WHERE a.c_claim_token=p.c_claim_token))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_spent s JOIN serial_pilot_release_c_pause_grants original
      ON original.grant_digest=s.dispatch_grant_digest AND original.round_id=p.round_id AND original.c_job_id=p.c_job_id AND original.c_claim_token=p.c_claim_token
  AND original.c_epoch_id=p.c_epoch_id AND original.reservation_digest=p.receipt_digest AND original.b_close_digest=p.close_digest
  AND original.c_source_revision=p.c_source_revision AND original.c_source_digest=p.c_source_digest
      WHERE s.c_claim_token=p.c_claim_token AND s.round_id=p.round_id AND s.attempt_token=NEW.observer_attempt_token
        AND s.started_at<=NEW.approved_at AND p.reserved_at<=original.approved_at))))
BEGIN SELECT RAISE(ABORT,''release C PAUSE grant unverified''); END'),
 ('trigger','serial_pilot_release_c_pause_grant_update','serial_pilot_release_c_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_c_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.c_job_id<>NEW.c_job_id OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_epoch_id<>NEW.c_epoch_id
 OR OLD.reservation_digest<>NEW.reservation_digest OR OLD.b_close_digest<>NEW.b_close_digest
 OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_pause_grant_no_delete','serial_pilot_release_c_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_pause_grants
BEGIN SELECT RAISE(ABORT,''release C PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_pause_attempt_guard','serial_pilot_release_c_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_pause_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_attempts a WHERE a.rowid=NEW.rowid OR a.c_claim_token=NEW.c_claim_token
   OR a.round_id=NEW.round_id OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_authority p WHERE p.round_id=NEW.round_id AND p.c_claim_token=NEW.c_claim_token
   AND p.pause_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH''
   AND NEW.pause_stamp NOT IN (p.recorded_ready_stamp,p.pause_stamp)
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',p.recorded_ready_status,''replacement'',''พักแก้ไฟล์'',''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.recorded_ready_stamp,''replacement'',NEW.pause_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C PAUSE attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_pause_spend_guard','serial_pilot_release_c_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_c_pause_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_spends s WHERE s.rowid=NEW.rowid OR s.c_claim_token=NEW.c_claim_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_authority p JOIN serial_pilot_release_c_pause_attempts a ON a.c_claim_token=p.c_claim_token
   AND a.round_id=p.round_id AND a.grant_digest=p.pause_grant_digest
   WHERE p.c_claim_token=NEW.c_claim_token AND p.mode=''DISPATCH''
     AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C PAUSE spend unverified''); END'),
 ('trigger','serial_pilot_release_c_pause_result_guard','serial_pilot_release_c_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_pause_result_guard
BEFORE INSERT ON serial_pilot_release_c_pause_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_results r WHERE r.rowid=NEW.rowid OR r.c_claim_token=NEW.c_claim_token OR r.round_id=NEW.round_id
   OR r.c_job_id=NEW.c_job_id OR r.c_epoch_id=NEW.c_epoch_id OR r.reservation_digest=NEW.reservation_digest
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token
   OR r.observation_grant_digest=NEW.observation_grant_digest OR r.observation_digest=NEW.observation_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_authority p
   JOIN serial_pilot_release_c_pause_spent s ON s.c_claim_token=p.c_claim_token AND s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_c_pause_grants original ON original.grant_digest=s.dispatch_grant_digest AND original.round_id=p.round_id AND original.c_job_id=p.c_job_id AND original.c_claim_token=p.c_claim_token
  AND original.c_epoch_id=p.c_epoch_id AND original.reservation_digest=p.receipt_digest AND original.b_close_digest=p.close_digest
  AND original.c_source_revision=p.c_source_revision AND original.c_source_digest=p.c_source_digest
   WHERE p.mode=''OBSERVE'' AND p.pause_grant_digest=NEW.observation_grant_digest AND p.c_claim_token=NEW.c_claim_token
     AND p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id AND p.c_epoch_id=NEW.c_epoch_id AND p.receipt_digest=NEW.reservation_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release C PAUSE receipt unverified''); END'),
 ('trigger','serial_pilot_release_c_pause_attempt_no_update','serial_pilot_release_c_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_pause_attempt_no_delete','serial_pilot_release_c_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_pause_spend_no_update','serial_pilot_release_c_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_pause_spends
BEGIN SELECT RAISE(ABORT,''release C PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_pause_spend_no_delete','serial_pilot_release_c_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_pause_spends
BEGIN SELECT RAISE(ABORT,''release C PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_pause_result_no_update','serial_pilot_release_c_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_pause_results
BEGIN SELECT RAISE(ABORT,''release C PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_pause_result_no_delete','serial_pilot_release_c_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_pause_results
BEGIN SELECT RAISE(ABORT,''release C PAUSE evidence immutable''); END')
)
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_pause_integrity AS
SELECT verified FROM serial_pilot_release_c_after_b_integrity
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_catalogue);
