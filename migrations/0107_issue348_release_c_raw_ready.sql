-- One notice-only READY send and an independently observed DETAIL cursor.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_raw_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_proofs(round_id),
  proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_proofs(proof_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_raw_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_raw_ready_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_proofs(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN ('พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ')),
  ready_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_raw_ready_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ready_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_raw_ready_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ready_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_grants(grant_digest),
  ready_digest TEXT NOT NULL UNIQUE CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB '*[^a-f0-9]*'),
  next_stage TEXT NOT NULL CHECK(next_stage='DETAIL'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
) STRICT;

-- Keep current reads separate from the historical receipt. The original RAW
-- lease may age in place while a later independent reader verifies the notice.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_ready_hold AS
SELECT h.round_id,h.spreadsheet_id,h.c_job_id,h.c_expense_id,h.c_trace_id,h.c_epoch_id,h.c_source_revision,h.c_source_digest,
  h.incident_fingerprint,h.posting_month,h.notice_sheet_id,h.notice_sheet_name,h.daily_sheet_id,h.daily_sheet_name,
  h.raw_sheet_id,h.raw_sheet_name,h.detail_sheet_id,h.detail_sheet_name,h.origin_notice_identity,h.notice_style_digest,
  h.raw_receipt_digest,h.raw_pause_digest,h.raw_pause_stamp,h.raw_operation_token,h.raw_lease_token,h.raw_lease_until,
  h.raw_pacing_admitted_ms,h.raw_pacing_total_admissions,p.raw_proof_digest,p.raw_preimage_digest,p.raw_proof_verified_at,
  p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,p.ledger_journal_rowid,p.preimage_digest,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
    THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status
FROM serial_pilot_release_c_raw_ledger_hold h
JOIN serial_pilot_release_c_raw_proof_positive p ON p.round_id=h.round_id AND p.spreadsheet_id=h.spreadsheet_id
  AND p.c_job_id=h.c_job_id AND p.c_epoch_id=h.c_epoch_id AND p.c_expense_id=h.c_expense_id AND p.c_source_revision=h.c_source_revision
  AND p.c_source_digest=h.c_source_digest AND p.proof_digest=h.proof_digest AND p.preimage_digest=h.preimage_digest
  AND p.raw_receipt_digest=h.raw_receipt_digest AND p.raw_pause_digest=h.raw_pause_digest AND p.raw_pause_stamp=h.raw_pause_stamp
  AND p.raw_operation_token=h.raw_operation_token AND p.raw_lease_token=h.raw_lease_token AND p.raw_lease_until=h.raw_lease_until
  AND p.raw_pacing_admitted_ms=h.raw_pacing_admitted_ms AND p.raw_pacing_total_admissions=h.raw_pacing_total_admissions
  AND p.origin_notice_identity=h.origin_notice_identity AND p.notice_style_digest=h.notice_style_digest
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes q WHERE q.round_id=h.round_id AND q.spreadsheet_id=h.spreadsheet_id
    AND q.fingerprint=h.incident_fingerprint AND q.source_revision=h.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=h.round_id AND m.ordinal=1 AND m.job_id=h.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=h.c_expense_id AND x.version=1 AND x.status='CONFIRMED'
    AND date(x.transaction_date,'+0 days')=x.transaction_date AND substr(x.transaction_date,1,7)=h.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=h.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=h.notice_sheet_id AND w.legacy_sheet_name=h.notice_sheet_name
    AND w.continuous_sheet_id=h.daily_sheet_id AND w.continuous_sheet_name=h.daily_sheet_name
    AND w.raw_sheet_id=h.raw_sheet_id AND w.raw_sheet_name=h.raw_sheet_name
    AND w.detail_sheet_id=h.detail_sheet_id AND w.detail_sheet_name=h.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=h.c_expense_id AND q.spreadsheet_id=h.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=h.c_epoch_id
    AND o.operation_token NOT IN(h.c_claim_token,h.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING' AND q.job_id<>h.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key=h.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||h.c_expense_id||':1','EXPENSE:'||h.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid NOT IN(h.journal_rowid,p.ledger_journal_rowid)
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR (q.entity_type='EXPENSE' AND
      (q.entity_id=h.c_expense_id OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR q.entity_id=h.c_expense_id
      OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=h.c_expense_id OR substr(q.entity_key,1,length(h.c_expense_id)+1)=h.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=h.c_expense_id OR q.epoch_id=h.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=h.c_expense_id
    OR (q.spreadsheet_id=h.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=h.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_ready_authority AS
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_raw_ready_hold p
JOIN serial_pilot_release_c_raw_ready_grants g ON g.round_id=p.round_id AND g.proof_digest=p.raw_proof_digest
  AND g.operation_token=p.raw_operation_token AND g.lease_token=p.raw_lease_token AND p.raw_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND (g.mode='OBSERVE' OR g.expires_at<=p.raw_lease_until)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results r WHERE r.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_ready_spent AS
SELECT t.round_id,t.attempt_token,t.ready_status,t.ready_stamp,t.request_body,t.request_digest,t.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.proof_digest,g.operation_token,g.lease_token,g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_raw_ready_attempts t
JOIN serial_pilot_release_c_raw_ready_spends s ON s.round_id=t.round_id AND s.attempt_token=t.attempt_token
  AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at
JOIN serial_pilot_release_c_raw_ready_grants g ON g.grant_digest=t.grant_digest AND g.round_id=t.round_id AND g.mode='DISPATCH'
  AND g.approved_at<=t.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_ready_positive AS
SELECT p.*,r.ready_digest AS raw_ready_digest,r.verified_at AS raw_ready_verified_at,r.next_stage AS raw_ready_next_stage,
  s.attempt_token AS raw_ready_attempt_token,s.dispatch_token AS raw_ready_dispatch_token,s.ready_status AS raw_ready_status,
  s.ready_stamp AS raw_ready_stamp,s.request_body AS raw_ready_request_body,s.request_digest AS raw_ready_request_digest,
  s.dispatch_grant_digest AS raw_ready_dispatch_grant_digest,s.dispatch_fence AS raw_ready_dispatch_fence,
  g.grant_digest AS raw_ready_observer_grant_digest,g.external_fence_digest AS raw_ready_observer_fence,
  origin.incident_fingerprint
FROM serial_pilot_release_c_raw_ready_results r
JOIN serial_pilot_release_c_raw_ready_spent s ON s.round_id=r.round_id AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_raw_proof_positive p ON p.round_id=r.round_id AND p.raw_proof_digest=s.proof_digest
  AND p.raw_operation_token=s.operation_token AND p.raw_lease_token=s.lease_token
  AND p.raw_proof_verified_at<=s.prepared_at AND s.dispatch_expires_at<=p.raw_lease_until
JOIN serial_pilot_release_b_reservations origin ON origin.round_id=p.round_id AND origin.spreadsheet_id=p.spreadsheet_id
JOIN serial_pilot_release_c_raw_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.round_id=r.round_id AND g.mode='OBSERVE'
  AND g.observer_attempt_token=s.attempt_token AND g.grant_digest<>s.dispatch_grant_digest AND g.proof_digest=s.proof_digest
  AND g.operation_token=s.operation_token AND g.lease_token=s.lease_token AND s.started_at<=g.approved_at
  AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_ready_cursor AS
SELECT p.*
FROM serial_pilot_release_c_raw_ready_positive p
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_hold h WHERE h.round_id=p.round_id AND h.spreadsheet_id=p.spreadsheet_id
  AND h.raw_proof_digest=p.raw_proof_digest AND h.raw_operation_token=p.raw_operation_token AND h.raw_lease_token=p.raw_lease_token
  AND h.raw_pause_stamp=p.raw_pause_stamp AND h.raw_pacing_admitted_ms=p.raw_pacing_admitted_ms
  AND h.raw_pacing_total_admissions=p.raw_pacing_total_admissions);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_hold p WHERE p.round_id=NEW.round_id AND p.raw_proof_digest=NEW.proof_digest
   AND p.raw_operation_token=NEW.operation_token AND p.raw_lease_token=NEW.lease_token AND p.raw_proof_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results WHERE round_id=p.round_id)
   AND ((NEW.mode='DISPATCH' AND NEW.expires_at<=p.raw_lease_until
       AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_attempts WHERE round_id=p.round_id))
     OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_spent s
       WHERE s.round_id=p.round_id AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
         AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,'release C RAW READY grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.proof_digest<>NEW.proof_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C RAW READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_grants
BEGIN SELECT RAISE(ABORT,'release C RAW READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_attempts a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority p WHERE p.round_id=NEW.round_id
   AND p.ready_grant_digest=NEW.grant_digest AND p.mode='DISPATCH' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.raw_pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find','พักแก้ไฟล์','replacement',NEW.ready_status,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',p.raw_pause_stamp,'replacement',NEW.ready_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release C RAW READY attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority p
   JOIN serial_pilot_release_c_raw_ready_attempts a ON a.round_id=p.round_id AND a.grant_digest=p.ready_grant_digest
     AND a.ready_status=p.next_ready_status
   WHERE p.round_id=NEW.round_id AND p.mode='DISPATCH' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release C RAW READY spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_result_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.ready_digest=NEW.ready_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority p
   JOIN serial_pilot_release_c_raw_ready_spent s ON s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token
     AND s.proof_digest=p.raw_proof_digest AND s.operation_token=p.raw_operation_token AND s.lease_token=p.raw_lease_token
     AND s.ready_status=p.next_ready_status AND s.prepared_at>=p.raw_proof_verified_at
   WHERE p.round_id=NEW.round_id AND p.mode='OBSERVE' AND p.ready_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,'release C RAW READY result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,'release C RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,'release C RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_spends
BEGIN SELECT RAISE(ABORT,'release C RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_spends
BEGIN SELECT RAISE(ABORT,'release C RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_results
BEGIN SELECT RAISE(ABORT,'release C RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_raw_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_results
BEGIN SELECT RAISE(ABORT,'release C RAW READY evidence retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_raw_ready_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_raw_ready_grants','serial_pilot_release_c_raw_ready_grants',
  'CREATE TABLE serial_pilot_release_c_raw_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_proofs(round_id),
  proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_proofs(proof_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_raw_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_c_raw_ready_attempts','serial_pilot_release_c_raw_ready_attempts',
  'CREATE TABLE serial_pilot_release_c_raw_ready_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_proofs(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN (''พร้อมแก้ไข'',''พร้อมแก้ไข • มีรายการรอตรวจ'')),
  ready_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_raw_ready_spends','serial_pilot_release_c_raw_ready_spends',
  'CREATE TABLE serial_pilot_release_c_raw_ready_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ready_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_c_raw_ready_results','serial_pilot_release_c_raw_ready_results',
  'CREATE TABLE serial_pilot_release_c_raw_ready_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ready_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_grants(grant_digest),
  ready_digest TEXT NOT NULL UNIQUE CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB ''*[^a-f0-9]*''),
  next_stage TEXT NOT NULL CHECK(next_stage=''DETAIL''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_raw_ready_hold','serial_pilot_release_c_raw_ready_hold',
  'CREATE VIEW serial_pilot_release_c_raw_ready_hold AS
SELECT h.round_id,h.spreadsheet_id,h.c_job_id,h.c_expense_id,h.c_trace_id,h.c_epoch_id,h.c_source_revision,h.c_source_digest,
  h.incident_fingerprint,h.posting_month,h.notice_sheet_id,h.notice_sheet_name,h.daily_sheet_id,h.daily_sheet_name,
  h.raw_sheet_id,h.raw_sheet_name,h.detail_sheet_id,h.detail_sheet_name,h.origin_notice_identity,h.notice_style_digest,
  h.raw_receipt_digest,h.raw_pause_digest,h.raw_pause_stamp,h.raw_operation_token,h.raw_lease_token,h.raw_lease_until,
  h.raw_pacing_admitted_ms,h.raw_pacing_total_admissions,p.raw_proof_digest,p.raw_preimage_digest,p.raw_proof_verified_at,
  p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,p.ledger_journal_rowid,p.preimage_digest,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
    THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_c_raw_ledger_hold h
JOIN serial_pilot_release_c_raw_proof_positive p ON p.round_id=h.round_id AND p.spreadsheet_id=h.spreadsheet_id
  AND p.c_job_id=h.c_job_id AND p.c_epoch_id=h.c_epoch_id AND p.c_expense_id=h.c_expense_id AND p.c_source_revision=h.c_source_revision
  AND p.c_source_digest=h.c_source_digest AND p.proof_digest=h.proof_digest AND p.preimage_digest=h.preimage_digest
  AND p.raw_receipt_digest=h.raw_receipt_digest AND p.raw_pause_digest=h.raw_pause_digest AND p.raw_pause_stamp=h.raw_pause_stamp
  AND p.raw_operation_token=h.raw_operation_token AND p.raw_lease_token=h.raw_lease_token AND p.raw_lease_until=h.raw_lease_until
  AND p.raw_pacing_admitted_ms=h.raw_pacing_admitted_ms AND p.raw_pacing_total_admissions=h.raw_pacing_total_admissions
  AND p.origin_notice_identity=h.origin_notice_identity AND p.notice_style_digest=h.notice_style_digest
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes q WHERE q.round_id=h.round_id AND q.spreadsheet_id=h.spreadsheet_id
    AND q.fingerprint=h.incident_fingerprint AND q.source_revision=h.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=h.round_id AND m.ordinal=1 AND m.job_id=h.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=h.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=h.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=h.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=h.notice_sheet_id AND w.legacy_sheet_name=h.notice_sheet_name
    AND w.continuous_sheet_id=h.daily_sheet_id AND w.continuous_sheet_name=h.daily_sheet_name
    AND w.raw_sheet_id=h.raw_sheet_id AND w.raw_sheet_name=h.raw_sheet_name
    AND w.detail_sheet_id=h.detail_sheet_id AND w.detail_sheet_name=h.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=h.c_expense_id AND q.spreadsheet_id=h.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=h.c_epoch_id
    AND o.operation_token NOT IN(h.c_claim_token,h.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>h.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=h.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||h.c_expense_id||'':1'',''EXPENSE:''||h.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid NOT IN(h.journal_rowid,p.ledger_journal_rowid)
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=h.c_expense_id OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR q.entity_id=h.c_expense_id
      OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=h.c_expense_id OR substr(q.entity_key,1,length(h.c_expense_id)+1)=h.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=h.c_expense_id OR q.epoch_id=h.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=h.c_expense_id
    OR (q.spreadsheet_id=h.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=h.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_ready_authority','serial_pilot_release_c_raw_ready_authority',
  'CREATE VIEW serial_pilot_release_c_raw_ready_authority AS
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_raw_ready_hold p
JOIN serial_pilot_release_c_raw_ready_grants g ON g.round_id=p.round_id AND g.proof_digest=p.raw_proof_digest
  AND g.operation_token=p.raw_operation_token AND g.lease_token=p.raw_lease_token AND p.raw_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR g.expires_at<=p.raw_lease_until)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results r WHERE r.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_raw_ready_spent','serial_pilot_release_c_raw_ready_spent',
  'CREATE VIEW serial_pilot_release_c_raw_ready_spent AS
SELECT t.round_id,t.attempt_token,t.ready_status,t.ready_stamp,t.request_body,t.request_digest,t.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.proof_digest,g.operation_token,g.lease_token,g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_raw_ready_attempts t
JOIN serial_pilot_release_c_raw_ready_spends s ON s.round_id=t.round_id AND s.attempt_token=t.attempt_token
  AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at
JOIN serial_pilot_release_c_raw_ready_grants g ON g.grant_digest=t.grant_digest AND g.round_id=t.round_id AND g.mode=''DISPATCH''
  AND g.approved_at<=t.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_raw_ready_positive','serial_pilot_release_c_raw_ready_positive',
  'CREATE VIEW serial_pilot_release_c_raw_ready_positive AS
SELECT p.*,r.ready_digest AS raw_ready_digest,r.verified_at AS raw_ready_verified_at,r.next_stage AS raw_ready_next_stage,
  s.attempt_token AS raw_ready_attempt_token,s.dispatch_token AS raw_ready_dispatch_token,s.ready_status AS raw_ready_status,
  s.ready_stamp AS raw_ready_stamp,s.request_body AS raw_ready_request_body,s.request_digest AS raw_ready_request_digest,
  s.dispatch_grant_digest AS raw_ready_dispatch_grant_digest,s.dispatch_fence AS raw_ready_dispatch_fence,
  g.grant_digest AS raw_ready_observer_grant_digest,g.external_fence_digest AS raw_ready_observer_fence,
  origin.incident_fingerprint
FROM serial_pilot_release_c_raw_ready_results r
JOIN serial_pilot_release_c_raw_ready_spent s ON s.round_id=r.round_id AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_raw_proof_positive p ON p.round_id=r.round_id AND p.raw_proof_digest=s.proof_digest
  AND p.raw_operation_token=s.operation_token AND p.raw_lease_token=s.lease_token
  AND p.raw_proof_verified_at<=s.prepared_at AND s.dispatch_expires_at<=p.raw_lease_until
JOIN serial_pilot_release_b_reservations origin ON origin.round_id=p.round_id AND origin.spreadsheet_id=p.spreadsheet_id
JOIN serial_pilot_release_c_raw_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.round_id=r.round_id AND g.mode=''OBSERVE''
  AND g.observer_attempt_token=s.attempt_token AND g.grant_digest<>s.dispatch_grant_digest AND g.proof_digest=s.proof_digest
  AND g.operation_token=s.operation_token AND g.lease_token=s.lease_token AND s.started_at<=g.approved_at
  AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_raw_ready_cursor','serial_pilot_release_c_raw_ready_cursor',
  'CREATE VIEW serial_pilot_release_c_raw_ready_cursor AS
SELECT p.*
FROM serial_pilot_release_c_raw_ready_positive p
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_hold h WHERE h.round_id=p.round_id AND h.spreadsheet_id=p.spreadsheet_id
  AND h.raw_proof_digest=p.raw_proof_digest AND h.raw_operation_token=p.raw_operation_token AND h.raw_lease_token=p.raw_lease_token
  AND h.raw_pause_stamp=p.raw_pause_stamp AND h.raw_pacing_admitted_ms=p.raw_pacing_admitted_ms
  AND h.raw_pacing_total_admissions=p.raw_pacing_total_admissions)'),
 ('trigger','serial_pilot_release_c_raw_ready_grant_guard','serial_pilot_release_c_raw_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_hold p WHERE p.round_id=NEW.round_id AND p.raw_proof_digest=NEW.proof_digest
   AND p.raw_operation_token=NEW.operation_token AND p.raw_lease_token=NEW.lease_token AND p.raw_proof_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results WHERE round_id=p.round_id)
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.raw_lease_until
       AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_attempts WHERE round_id=p.round_id))
     OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_spent s
       WHERE s.round_id=p.round_id AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
         AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release C RAW READY grant unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_grant_update','serial_pilot_release_c_raw_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.proof_digest<>NEW.proof_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C RAW READY grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_grant_no_delete','serial_pilot_release_c_raw_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_grants
BEGIN SELECT RAISE(ABORT,''release C RAW READY grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_attempt_guard','serial_pilot_release_c_raw_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_attempts a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority p WHERE p.round_id=NEW.round_id
   AND p.ready_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.raw_pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.raw_pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C RAW READY attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_spend_guard','serial_pilot_release_c_raw_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority p
   JOIN serial_pilot_release_c_raw_ready_attempts a ON a.round_id=p.round_id AND a.grant_digest=p.ready_grant_digest
     AND a.ready_status=p.next_ready_status
   WHERE p.round_id=NEW.round_id AND p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C RAW READY spend unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_result_guard','serial_pilot_release_c_raw_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_result_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.ready_digest=NEW.ready_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority p
   JOIN serial_pilot_release_c_raw_ready_spent s ON s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token
     AND s.proof_digest=p.raw_proof_digest AND s.operation_token=p.raw_operation_token AND s.lease_token=p.raw_lease_token
     AND s.ready_status=p.next_ready_status AND s.prepared_at>=p.raw_proof_verified_at
   WHERE p.round_id=NEW.round_id AND p.mode=''OBSERVE'' AND p.ready_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C RAW READY result unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_attempt_no_update','serial_pilot_release_c_raw_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_attempt_no_delete','serial_pilot_release_c_raw_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_spend_no_update','serial_pilot_release_c_raw_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_spends
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_spend_no_delete','serial_pilot_release_c_raw_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_spends
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_result_no_update','serial_pilot_release_c_raw_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_results
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ready_result_no_delete','serial_pilot_release_c_raw_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_results
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END')
)
SELECT verified FROM serial_pilot_release_c_raw_proof_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));
