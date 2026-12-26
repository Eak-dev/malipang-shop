-- Preserve the typed PARKED_UNADOPTED edge and the original C adoption. The
-- bridge reads under a new grant; it opens no lease and writes nothing to Sheets.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_park_bridge_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_adoptions(round_id),
  c_job_id TEXT NOT NULL,
  c_claim_token TEXT NOT NULL REFERENCES serial_pilot_release_c_park_reservations(c_claim_token),
  c_epoch_id TEXT NOT NULL REFERENCES serial_pilot_release_c_park_reservations(c_epoch_id),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_adoptions(lease_token),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_park_bridges (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_adoptions(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_park_bridge_grants(grant_digest),
  receipt_token TEXT NOT NULL UNIQUE CHECK(length(receipt_token)=36),
  receipt_digest TEXT NOT NULL UNIQUE CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB '*[^a-f0-9]*'),
  pacing_total_admissions INTEGER NOT NULL CHECK(pacing_total_admissions>0),
  recorded_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',recorded_at) IS recorded_at)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_history AS
SELECT p.round_id,p.parked_at,p.c_job_id,p.c_expense_id,park.c_trace_id,p.c_claim_token,p.c_epoch_id,p.pause_style_digest,
  b.job_id AS b_job_id,b.expense_id AS b_expense_id,b.trace_id AS b_trace_id,b.epoch_id AS b_epoch_id,
  b.source_revision AS c_source_revision,b.spreadsheet_id,b.incident_fingerprint,b.posting_month,b.notice_sheet_id,b.daily_sheet_id,b.raw_sheet_id,
  b.detail_sheet_id,b.origin_notice_identity,b.origin_notice_stamp,
  a.lease_token,a.adopted_at,a.lease_until,a.pacing_admitted_ms,a.grant_digest AS adoption_grant_digest,
  park.grant_digest AS park_grant_digest,park.proof_digest AS park_proof_digest,
  historical.notice_sheet_name,historical.daily_sheet_name,historical.raw_sheet_name,historical.detail_sheet_name
FROM serial_pilot_release_c_adoptions a
JOIN serial_pilot_release_c_park_reservations p ON p.round_id=a.round_id
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.claim_token=p.b_claim_token AND b.notice_style_digest=p.pause_style_digest
JOIN serial_pilot_release_b_writer_grants historical ON historical.grant_digest=b.owner_grant_digest
  AND historical.round_id=b.round_id AND historical.spreadsheet_id=b.spreadsheet_id AND historical.job_id=b.job_id
JOIN serial_pilot_release_c_park_grants park ON park.round_id=p.round_id AND park.grant_digest=p.grant_digest
  AND park.c_job_id=p.c_job_id AND park.c_expense_id=p.c_expense_id AND park.approved_at<=p.parked_at AND p.parked_at<park.expires_at
  AND (park.revoked_at IS NULL OR park.revoked_at>=p.parked_at)
JOIN serial_pilot_release_c_adoption_grants adoption ON adoption.round_id=a.round_id AND adoption.grant_digest=a.grant_digest
  AND adoption.c_job_id=p.c_job_id AND adoption.approved_at<=a.adopted_at AND a.adopted_at<adoption.expires_at
  AND (adoption.revoked_at IS NULL OR adoption.revoked_at>=a.adopted_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_scope AS
SELECT a.*,pace.total_admissions AS pacing_total_admissions
FROM serial_pilot_release_c_park_bridge_history a
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=a.round_id AND scope.spreadsheet_id=a.spreadsheet_id
  AND scope.fingerprint=a.incident_fingerprint AND scope.source_revision=a.c_source_revision
JOIN serial_pilot_rounds r ON r.round_id=scope.round_id AND r.state='OPEN'
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=a.c_source_revision
JOIN stable_sync_cutover cutover ON cutover.singleton=1 AND cutover.state='ACTIVE'
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=a.spreadsheet_id AND cut.state='ACTIVE'
  AND cut.legacy_sheet_id=a.notice_sheet_id AND cut.legacy_sheet_name=a.notice_sheet_name
  AND cut.continuous_sheet_id=a.daily_sheet_id AND cut.continuous_sheet_name=a.daily_sheet_name
  AND cut.raw_sheet_id=a.raw_sheet_id AND cut.raw_sheet_name=a.raw_sheet_name
  AND cut.detail_sheet_id=a.detail_sheet_id AND cut.detail_sheet_name=a.detail_sheet_name
JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=a.c_expense_id AND j.entity_version=1
  AND j.trace_id=a.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=1 AND j.updated_at=a.adopted_at
  AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
JOIN sync_jobs b ON b.job_id=a.b_job_id AND b.entity_type='EXPENSE' AND b.entity_key=a.b_expense_id AND b.entity_version=1
  AND b.trace_id=a.b_trace_id AND b.status='REVIEW' AND b.attempt_count=0 AND b.updated_at=a.parked_at
  AND b.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED' AND b.next_attempt_at IS NULL AND b.lease_token IS NULL AND b.lease_until IS NULL
JOIN stable_recovery_epochs ended ON ended.epoch_id=a.b_epoch_id AND ended.spreadsheet_id=a.spreadsheet_id
  AND ended.target_type='EXPENSE' AND ended.target_key=a.b_expense_id AND ended.target_version=1
  AND ended.state='CLOSED' AND ended.updated_at=a.parked_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.created_at=a.parked_at
  AND c.updated_at=a.adopted_at AND c.notice_stamp=a.origin_notice_stamp AND c.notice_identity=a.origin_notice_identity
JOIN stable_recovery_epochs e ON e.epoch_id=a.c_epoch_id AND e.spreadsheet_id=a.spreadsheet_id
  AND e.target_type='EXPENSE' AND e.target_key=a.c_expense_id AND e.target_version=1 AND e.state='ARMED'
JOIN stable_recovery_operations o ON o.operation_token=a.c_claim_token AND o.epoch_id=a.c_epoch_id AND o.state='ADMITTED'
  AND o.admitted_at=a.adopted_at AND o.verified_at IS NULL
JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=a.spreadsheet_id AND pace.last_admission_ms=a.pacing_admitted_ms
  AND pace.reserved_units=52 AND pace.window_minute=a.pacing_admitted_ms/60000 AND pace.total_admissions>0
JOIN expense_events src ON src.expense_id=a.c_expense_id AND src.version=1 AND src.status='CONFIRMED'
  AND date(src.transaction_date,'+0 days')=src.transaction_date AND substr(src.transaction_date,1,7)=a.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=a.spreadsheet_id AND post.expense_id=a.c_expense_id
WHERE a.posting_month=strftime('%Y-%m','now','+7 hours') AND a.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_closes q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING' AND q.job_id<>a.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||a.c_expense_id||':1','EXPENSE:'||a.c_expense_id||':2','EXPENSE:'||a.b_expense_id||':1','EXPENSE:'||a.b_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key IN(a.c_expense_id,a.b_expense_id) AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations q WHERE q.epoch_id=a.b_epoch_id
    OR (q.epoch_id=a.c_epoch_id AND q.operation_token<>a.c_claim_token))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.entity_type='EXPENSE'
    AND (w.operation_token=a.c_claim_token OR w.entity_id IN(a.c_expense_id,a.b_expense_id)
      OR substr(w.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||'|'
      OR substr(w.entity_id,1,length(a.b_expense_id)+1)=a.b_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.entity_id IN(a.c_expense_id,a.b_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.entity_id IN(a.c_expense_id,a.b_expense_id)
    OR (w.spreadsheet_id=a.spreadsheet_id AND w.state IN ('IN_FLIGHT','REVIEW')))
  AND NOT EXISTS(SELECT 1 FROM monthly_report_intents i JOIN monthly_report_runs m ON m.run_id=i.run_id
    WHERE m.spreadsheet_id=a.spreadsheet_id AND i.state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_authority AS
SELECT p.*,g.c_source_digest,g.grant_digest,g.worker_version,g.reader_digest,g.external_fence_digest
FROM serial_pilot_release_c_park_bridge_scope p
JOIN serial_pilot_release_c_park_bridge_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id AND g.c_claim_token=p.c_claim_token
  AND g.c_epoch_id=p.c_epoch_id AND g.lease_token=p.lease_token AND g.c_source_revision=p.c_source_revision
  AND g.approved_at>=p.adopted_at AND g.expires_at<=p.lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridges b WHERE b.round_id=p.round_id);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_bridge_grant_guard
BEFORE INSERT ON serial_pilot_release_c_park_bridge_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integrity)
  OR NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridges b WHERE b.round_id=NEW.round_id)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_scope p WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id
    AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.lease_token=NEW.lease_token
    AND p.c_source_revision=NEW.c_source_revision AND p.adopted_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until)
BEGIN SELECT RAISE(ABORT,'release parked-B C bridge grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_bridge_guard
BEFORE INSERT ON serial_pilot_release_c_park_bridges
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integrity)
  OR NEW.recorded_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridges b WHERE b.rowid=NEW.rowid OR b.round_id=NEW.round_id
    OR b.grant_digest=NEW.grant_digest OR b.receipt_token=NEW.receipt_token OR b.receipt_digest=NEW.receipt_digest)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_authority p WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest
    AND p.pacing_total_admissions=NEW.pacing_total_admissions AND NEW.receipt_token NOT IN(p.c_claim_token,p.lease_token))
BEGIN SELECT RAISE(ABORT,'release parked-B C bridge unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_bridge_grant_update
BEFORE UPDATE ON serial_pilot_release_c_park_bridge_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.c_job_id<>NEW.c_job_id
  OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_epoch_id<>NEW.c_epoch_id OR OLD.lease_token<>NEW.lease_token
  OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
  OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
  OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
  OR NEW.revoked_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release parked-B C bridge grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_bridge_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_park_bridge_grants
BEGIN SELECT RAISE(ABORT,'release parked-B C bridge grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_bridge_no_update
BEFORE UPDATE ON serial_pilot_release_c_park_bridges
BEGIN SELECT RAISE(ABORT,'release parked-B C bridge receipt immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_bridge_no_delete
BEFORE DELETE ON serial_pilot_release_c_park_bridges
BEGIN SELECT RAISE(ABORT,'release parked-B C bridge receipt retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_receipts AS
SELECT p.*,g.grant_digest,g.c_source_digest,g.worker_version,g.reader_digest,g.external_fence_digest,
  b.receipt_token,b.receipt_digest,b.recorded_at,b.pacing_total_admissions
FROM serial_pilot_release_c_park_bridges b
JOIN serial_pilot_release_c_park_bridge_grants g ON g.grant_digest=b.grant_digest AND g.round_id=b.round_id
  AND g.approved_at<=b.recorded_at AND b.recorded_at<g.expires_at AND (g.revoked_at IS NULL OR b.recorded_at<=g.revoked_at)
JOIN serial_pilot_release_c_park_bridge_history p ON p.round_id=g.round_id AND p.c_job_id=g.c_job_id
  AND p.c_claim_token=g.c_claim_token AND p.c_epoch_id=g.c_epoch_id AND p.lease_token=g.lease_token
  AND g.c_source_revision=p.c_source_revision AND g.approved_at>=p.adopted_at AND g.expires_at<=p.lease_until;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_integrity AS
WITH expected(type,name,tbl_name,sql) AS (VALUES
 ('view','serial_pilot_release_c_park_bridge_authority','serial_pilot_release_c_park_bridge_authority','CREATE VIEW serial_pilot_release_c_park_bridge_authority AS
SELECT p.*,g.c_source_digest,g.grant_digest,g.worker_version,g.reader_digest,g.external_fence_digest
FROM serial_pilot_release_c_park_bridge_scope p
JOIN serial_pilot_release_c_park_bridge_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id AND g.c_claim_token=p.c_claim_token
  AND g.c_epoch_id=p.c_epoch_id AND g.lease_token=p.lease_token AND g.c_source_revision=p.c_source_revision
  AND g.approved_at>=p.adopted_at AND g.expires_at<=p.lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridges b WHERE b.round_id=p.round_id)'),
 ('trigger','serial_pilot_release_c_park_bridge_grant_guard','serial_pilot_release_c_park_bridge_grants','CREATE TRIGGER serial_pilot_release_c_park_bridge_grant_guard
BEFORE INSERT ON serial_pilot_release_c_park_bridge_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integrity)
  OR NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridges b WHERE b.round_id=NEW.round_id)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_scope p WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id
    AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.lease_token=NEW.lease_token
    AND p.c_source_revision=NEW.c_source_revision AND p.adopted_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until)
BEGIN SELECT RAISE(ABORT,''release parked-B C bridge grant unverified''); END'),
 ('trigger','serial_pilot_release_c_park_bridge_grant_no_delete','serial_pilot_release_c_park_bridge_grants','CREATE TRIGGER serial_pilot_release_c_park_bridge_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_park_bridge_grants
BEGIN SELECT RAISE(ABORT,''release parked-B C bridge grant retained''); END'),
 ('trigger','serial_pilot_release_c_park_bridge_grant_update','serial_pilot_release_c_park_bridge_grants','CREATE TRIGGER serial_pilot_release_c_park_bridge_grant_update
BEFORE UPDATE ON serial_pilot_release_c_park_bridge_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.c_job_id<>NEW.c_job_id
  OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_epoch_id<>NEW.c_epoch_id OR OLD.lease_token<>NEW.lease_token
  OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
  OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
  OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
  OR NEW.revoked_at IS NOT strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release parked-B C bridge grant retained''); END'),
 ('table','serial_pilot_release_c_park_bridge_grants','serial_pilot_release_c_park_bridge_grants','CREATE TABLE serial_pilot_release_c_park_bridge_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_adoptions(round_id),
  c_job_id TEXT NOT NULL,
  c_claim_token TEXT NOT NULL REFERENCES serial_pilot_release_c_park_reservations(c_claim_token),
  c_epoch_id TEXT NOT NULL REFERENCES serial_pilot_release_c_park_reservations(c_epoch_id),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_adoptions(lease_token),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT'),
 ('trigger','serial_pilot_release_c_park_bridge_guard','serial_pilot_release_c_park_bridges','CREATE TRIGGER serial_pilot_release_c_park_bridge_guard
BEFORE INSERT ON serial_pilot_release_c_park_bridges
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integrity)
  OR NEW.recorded_at IS NOT strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridges b WHERE b.rowid=NEW.rowid OR b.round_id=NEW.round_id
    OR b.grant_digest=NEW.grant_digest OR b.receipt_token=NEW.receipt_token OR b.receipt_digest=NEW.receipt_digest)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_authority p WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest
    AND p.pacing_total_admissions=NEW.pacing_total_admissions AND NEW.receipt_token NOT IN(p.c_claim_token,p.lease_token))
BEGIN SELECT RAISE(ABORT,''release parked-B C bridge unverified''); END'),
 ('view','serial_pilot_release_c_park_bridge_history','serial_pilot_release_c_park_bridge_history','CREATE VIEW serial_pilot_release_c_park_bridge_history AS
SELECT p.round_id,p.parked_at,p.c_job_id,p.c_expense_id,park.c_trace_id,p.c_claim_token,p.c_epoch_id,p.pause_style_digest,
  b.job_id AS b_job_id,b.expense_id AS b_expense_id,b.trace_id AS b_trace_id,b.epoch_id AS b_epoch_id,
  b.source_revision AS c_source_revision,b.spreadsheet_id,b.incident_fingerprint,b.posting_month,b.notice_sheet_id,b.daily_sheet_id,b.raw_sheet_id,
  b.detail_sheet_id,b.origin_notice_identity,b.origin_notice_stamp,
  a.lease_token,a.adopted_at,a.lease_until,a.pacing_admitted_ms,a.grant_digest AS adoption_grant_digest,
  park.grant_digest AS park_grant_digest,park.proof_digest AS park_proof_digest,
  historical.notice_sheet_name,historical.daily_sheet_name,historical.raw_sheet_name,historical.detail_sheet_name
FROM serial_pilot_release_c_adoptions a
JOIN serial_pilot_release_c_park_reservations p ON p.round_id=a.round_id
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.claim_token=p.b_claim_token AND b.notice_style_digest=p.pause_style_digest
JOIN serial_pilot_release_b_writer_grants historical ON historical.grant_digest=b.owner_grant_digest
  AND historical.round_id=b.round_id AND historical.spreadsheet_id=b.spreadsheet_id AND historical.job_id=b.job_id
JOIN serial_pilot_release_c_park_grants park ON park.round_id=p.round_id AND park.grant_digest=p.grant_digest
  AND park.c_job_id=p.c_job_id AND park.c_expense_id=p.c_expense_id AND park.approved_at<=p.parked_at AND p.parked_at<park.expires_at
  AND (park.revoked_at IS NULL OR park.revoked_at>=p.parked_at)
JOIN serial_pilot_release_c_adoption_grants adoption ON adoption.round_id=a.round_id AND adoption.grant_digest=a.grant_digest
  AND adoption.c_job_id=p.c_job_id AND adoption.approved_at<=a.adopted_at AND a.adopted_at<adoption.expires_at
  AND (adoption.revoked_at IS NULL OR adoption.revoked_at>=a.adopted_at)'),
 ('trigger','serial_pilot_release_c_park_bridge_no_delete','serial_pilot_release_c_park_bridges','CREATE TRIGGER serial_pilot_release_c_park_bridge_no_delete
BEFORE DELETE ON serial_pilot_release_c_park_bridges
BEGIN SELECT RAISE(ABORT,''release parked-B C bridge receipt retained''); END'),
 ('trigger','serial_pilot_release_c_park_bridge_no_update','serial_pilot_release_c_park_bridges','CREATE TRIGGER serial_pilot_release_c_park_bridge_no_update
BEFORE UPDATE ON serial_pilot_release_c_park_bridges
BEGIN SELECT RAISE(ABORT,''release parked-B C bridge receipt immutable''); END'),
 ('view','serial_pilot_release_c_park_bridge_receipts','serial_pilot_release_c_park_bridge_receipts','CREATE VIEW serial_pilot_release_c_park_bridge_receipts AS
SELECT p.*,g.grant_digest,g.c_source_digest,g.worker_version,g.reader_digest,g.external_fence_digest,
  b.receipt_token,b.receipt_digest,b.recorded_at,b.pacing_total_admissions
FROM serial_pilot_release_c_park_bridges b
JOIN serial_pilot_release_c_park_bridge_grants g ON g.grant_digest=b.grant_digest AND g.round_id=b.round_id
  AND g.approved_at<=b.recorded_at AND b.recorded_at<g.expires_at AND (g.revoked_at IS NULL OR b.recorded_at<=g.revoked_at)
JOIN serial_pilot_release_c_park_bridge_history p ON p.round_id=g.round_id AND p.c_job_id=g.c_job_id
  AND p.c_claim_token=g.c_claim_token AND p.c_epoch_id=g.c_epoch_id AND p.lease_token=g.lease_token
  AND g.c_source_revision=p.c_source_revision AND g.approved_at>=p.adopted_at AND g.expires_at<=p.lease_until'),
 ('view','serial_pilot_release_c_park_bridge_scope','serial_pilot_release_c_park_bridge_scope','CREATE VIEW serial_pilot_release_c_park_bridge_scope AS
SELECT a.*,pace.total_admissions AS pacing_total_admissions
FROM serial_pilot_release_c_park_bridge_history a
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=a.round_id AND scope.spreadsheet_id=a.spreadsheet_id
  AND scope.fingerprint=a.incident_fingerprint AND scope.source_revision=a.c_source_revision
JOIN serial_pilot_rounds r ON r.round_id=scope.round_id AND r.state=''OPEN''
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=a.c_source_revision
JOIN stable_sync_cutover cutover ON cutover.singleton=1 AND cutover.state=''ACTIVE''
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=a.spreadsheet_id AND cut.state=''ACTIVE''
  AND cut.legacy_sheet_id=a.notice_sheet_id AND cut.legacy_sheet_name=a.notice_sheet_name
  AND cut.continuous_sheet_id=a.daily_sheet_id AND cut.continuous_sheet_name=a.daily_sheet_name
  AND cut.raw_sheet_id=a.raw_sheet_id AND cut.raw_sheet_name=a.raw_sheet_name
  AND cut.detail_sheet_id=a.detail_sheet_id AND cut.detail_sheet_name=a.detail_sheet_name
JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=a.c_expense_id AND j.entity_version=1
  AND j.trace_id=a.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=1 AND j.updated_at=a.adopted_at
  AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
JOIN sync_jobs b ON b.job_id=a.b_job_id AND b.entity_type=''EXPENSE'' AND b.entity_key=a.b_expense_id AND b.entity_version=1
  AND b.trace_id=a.b_trace_id AND b.status=''REVIEW'' AND b.attempt_count=0 AND b.updated_at=a.parked_at
  AND b.last_error=''ISSUE348_RELEASE_B_PARKED_UNADOPTED'' AND b.next_attempt_at IS NULL AND b.lease_token IS NULL AND b.lease_until IS NULL
JOIN stable_recovery_epochs ended ON ended.epoch_id=a.b_epoch_id AND ended.spreadsheet_id=a.spreadsheet_id
  AND ended.target_type=''EXPENSE'' AND ended.target_key=a.b_expense_id AND ended.target_version=1
  AND ended.state=''CLOSED'' AND ended.updated_at=a.parked_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token
  AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.created_at=a.parked_at
  AND c.updated_at=a.adopted_at AND c.notice_stamp=a.origin_notice_stamp AND c.notice_identity=a.origin_notice_identity
JOIN stable_recovery_epochs e ON e.epoch_id=a.c_epoch_id AND e.spreadsheet_id=a.spreadsheet_id
  AND e.target_type=''EXPENSE'' AND e.target_key=a.c_expense_id AND e.target_version=1 AND e.state=''ARMED''
JOIN stable_recovery_operations o ON o.operation_token=a.c_claim_token AND o.epoch_id=a.c_epoch_id AND o.state=''ADMITTED''
  AND o.admitted_at=a.adopted_at AND o.verified_at IS NULL
JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=a.spreadsheet_id AND pace.last_admission_ms=a.pacing_admitted_ms
  AND pace.reserved_units=52 AND pace.window_minute=a.pacing_admitted_ms/60000 AND pace.total_admissions>0
JOIN expense_events src ON src.expense_id=a.c_expense_id AND src.version=1 AND src.status=''CONFIRMED''
  AND date(src.transaction_date,''+0 days'')=src.transaction_date AND substr(src.transaction_date,1,7)=a.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=a.spreadsheet_id AND post.expense_id=a.c_expense_id
WHERE a.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'') AND a.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_closes q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>a.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||a.c_expense_id||'':1'',''EXPENSE:''||a.c_expense_id||'':2'',''EXPENSE:''||a.b_expense_id||'':1'',''EXPENSE:''||a.b_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key IN(a.c_expense_id,a.b_expense_id) AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations q WHERE q.epoch_id=a.b_epoch_id
    OR (q.epoch_id=a.c_epoch_id AND q.operation_token<>a.c_claim_token))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.operation_token=a.c_claim_token OR w.entity_id IN(a.c_expense_id,a.b_expense_id)
      OR substr(w.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''
      OR substr(w.entity_id,1,length(a.b_expense_id)+1)=a.b_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.entity_id IN(a.c_expense_id,a.b_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.entity_id IN(a.c_expense_id,a.b_expense_id)
    OR (w.spreadsheet_id=a.spreadsheet_id AND w.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND NOT EXISTS(SELECT 1 FROM monthly_report_intents i JOIN monthly_report_runs m ON m.run_id=i.run_id
    WHERE m.spreadsheet_id=a.spreadsheet_id AND i.state IN (''IN_FLIGHT'',''RECEIPT_IN_FLIGHT'',''REVIEW''))'),
 ('table','serial_pilot_release_c_park_bridges','serial_pilot_release_c_park_bridges','CREATE TABLE serial_pilot_release_c_park_bridges (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_adoptions(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_park_bridge_grants(grant_digest),
  receipt_token TEXT NOT NULL UNIQUE CHECK(length(receipt_token)=36),
  receipt_digest TEXT NOT NULL UNIQUE CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB ''*[^a-f0-9]*''),
  pacing_total_admissions INTEGER NOT NULL CHECK(pacing_total_admissions>0),
  recorded_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',recorded_at) IS recorded_at)
) STRICT')
)
SELECT 1 AS verified WHERE NOT EXISTS(
  SELECT 1 FROM expected e WHERE NOT EXISTS(
    SELECT 1 FROM sqlite_schema a WHERE a.type=e.type AND a.name=e.name AND a.tbl_name=e.tbl_name AND a.sql=e.sql
  )
);
