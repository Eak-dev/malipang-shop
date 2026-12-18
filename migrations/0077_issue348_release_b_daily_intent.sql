-- PREPARED is a retained intent, not a receipt from Sheets. Dispatch history
-- records that the original request may still run and cannot be spent again.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_daily_preparations (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_adoptions(round_id),
  prepare_token TEXT NOT NULL UNIQUE CHECK(length(prepare_token)=36),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_b_adoptions(lease_token),
  source_revision INTEGER NOT NULL,
  source_digest TEXT NOT NULL CHECK(length(source_digest)=64 AND source_digest NOT GLOB '*[^a-f0-9]*'),
  marker TEXT NOT NULL UNIQUE CHECK(length(marker)=39 AND substr(marker,1,7)='INSERT_' AND substr(marker,8) NOT GLOB '*[^a-f0-9]*'),
  target_row INTEGER NOT NULL CHECK(target_row>=5 AND target_row<=before_rows),
  before_rows INTEGER NOT NULL CHECK(before_rows>=5 AND before_rows<5000),
  before_columns INTEGER NOT NULL CHECK(before_columns BETWEEN 29 AND 100),
  before_digest TEXT NOT NULL CHECK(length(before_digest)=64 AND before_digest NOT GLOB '*[^a-f0-9]*'),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^a-f0-9]*'),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_daily_dispatches (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_daily_preparations(round_id),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_daily_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_b_adoptions(lease_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_adopted_daily_scope AS
SELECT b.*,a.lease_token,g.daily_sheet_name,g.notice_sheet_name,g.raw_sheet_name,g.detail_sheet_name
FROM serial_pilot_release_b_reservations b
JOIN serial_pilot_rounds r ON r.round_id=b.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes rs ON rs.round_id=b.round_id AND rs.spreadsheet_id=b.spreadsheet_id
  AND rs.fingerprint=b.incident_fingerprint AND rs.source_revision=b.source_revision
JOIN serial_pilot_round_items ri ON ri.round_id=b.round_id AND ri.ordinal=0 AND ri.job_id=b.job_id
JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest AND g.round_id=b.round_id
  AND g.spreadsheet_id=b.spreadsheet_id AND g.worker_version=b.worker_version AND g.writer_digest=b.writer_digest
  AND g.provider_proof_digest=b.provider_proof_digest AND g.job_id=b.job_id AND g.source_revision=b.source_revision
  AND g.expense_id=b.expense_id AND g.source_version=b.source_version AND g.trace_id=b.trace_id
  AND g.incident_fingerprint=b.incident_fingerprint AND g.origin_job_id=b.origin_job_id
  AND g.origin_claim_token=b.origin_claim_token AND g.preimage_digest=b.preimage_digest
  AND g.notice_style_digest=b.notice_style_digest AND g.daily_sheet_id=b.daily_sheet_id AND g.raw_sheet_id=b.raw_sheet_id
  AND g.detail_sheet_id=b.detail_sheet_id AND g.notice_sheet_id=b.notice_sheet_id AND g.posting_month=b.posting_month
JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.pause_style_digest=b.notice_style_digest
-- Canonical reads do not advance per-workbook admission pacing. Only the
-- original adoption reserved this stage's 52 units, with at least 75s between
-- admissions, so its original window never contains a second allowance.
JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=b.spreadsheet_id AND pace.last_admission_ms=a.pacing_admitted_ms
  AND pace.window_minute=a.pacing_admitted_ms/60000 AND pace.reserved_units=52 AND pace.total_admissions>0
JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=a.lease_token AND l.job_id=b.job_id
  AND l.stage='DAILY' AND l.issued_at=a.adopted_at AND l.epoch_id=b.epoch_id AND l.worker_version=b.worker_version
  AND l.writer_digest=b.writer_digest AND l.owner_grant_digest=b.owner_grant_digest
JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp=b.origin_notice_stamp
  AND c.notice_identity=b.origin_notice_identity AND c.updated_at=a.adopted_at
JOIN stable_recovery_operations o ON o.epoch_id=b.epoch_id AND o.operation_token=b.claim_token
  AND o.state='ADMITTED' AND o.admitted_at=a.adopted_at
JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.spreadsheet_id=b.spreadsheet_id AND e.state='ARMED'
  AND e.target_type='EXPENSE' AND e.target_key=b.expense_id AND e.target_version=b.source_version
JOIN continuous_normal_recovery_admissions n ON n.epoch_id=b.epoch_id AND n.spreadsheet_id=b.spreadsheet_id
  AND n.expense_id=b.expense_id AND n.source_version=b.source_version
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=b.source_revision
JOIN stable_sync_cutover s ON s.singleton=1 AND s.state='ACTIVE'
JOIN expense_events x ON x.expense_id=b.expense_id AND x.version=b.source_version AND x.status='CONFIRMED'
  AND substr(x.transaction_date,1,7)=b.posting_month
JOIN continuous_daily_post_cutover_expenses p ON p.spreadsheet_id=b.spreadsheet_id AND p.expense_id=b.expense_id
JOIN continuous_daily_cutovers cutover ON cutover.spreadsheet_id=b.spreadsheet_id AND cutover.state='ACTIVE'
  AND cutover.legacy_sheet_id=b.notice_sheet_id AND cutover.legacy_sheet_name=g.notice_sheet_name
  AND cutover.continuous_sheet_id=b.daily_sheet_id AND cutover.continuous_sheet_name=g.daily_sheet_name
  AND cutover.raw_sheet_id=b.raw_sheet_id AND cutover.raw_sheet_name=g.raw_sheet_name
  AND cutover.detail_sheet_id=b.detail_sheet_id AND cutover.detail_sheet_name=g.detail_sheet_name
JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id
  AND j.entity_version=b.source_version AND j.trace_id=b.trace_id AND j.lease_token=l.lease_token AND j.lease_until=l.lease_until
  AND j.status='PROCESSING' AND j.attempt_count=1 AND j.updated_at=l.issued_at AND j.last_error IS NULL AND j.next_attempt_at IS NULL
WHERE b.source_version=1 AND b.posting_month=strftime('%Y-%m','now','+7 hours')
  AND l.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources old WHERE old.entity_type='EXPENSE' AND old.entity_id=b.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=b.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||b.expense_id||':1','EXPENSE:'||b.expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=b.expense_id OR substr(w.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=b.expense_id
    OR substr(i.entity_key,1,length(b.expense_id)+1)=b.expense_id||'|')
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=b.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_prepare_guard
BEFORE INSERT ON serial_pilot_release_b_daily_preparations
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations d
   WHERE d.round_id=NEW.round_id OR d.rowid=NEW.rowid OR d.prepare_token=NEW.prepare_token OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_adopted_daily_scope b
   WHERE b.round_id=NEW.round_id AND b.source_revision=NEW.source_revision AND b.lease_token=NEW.lease_token
     AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.operation_token=b.claim_token OR
       (p.entity_type='EXPENSE' AND (p.entity_id=b.expense_id OR substr(p.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')))
     AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.operation_token=b.claim_token OR w.entity_id=b.expense_id)
     AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.operation_token=b.claim_token OR m.entity_id=b.expense_id))
BEGIN SELECT RAISE(ABORT,'release B DAILY prepare fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_prepare_apply
AFTER INSERT ON serial_pilot_release_b_daily_preparations
BEGIN
  INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
    SELECT spreadsheet_id,daily_sheet_id,NEW.marker,expense_id,source_version,claim_token,NEW.prepared_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DAILY marker unapplied') END;
  INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,operation_token,state,updated_at)
    SELECT b.spreadsheet_id,'EXPENSE',b.expense_id,'DAILY',b.daily_sheet_id,g.daily_sheet_name,b.source_version,
      NEW.source_digest,b.claim_token,'IN_FLIGHT',NEW.prepared_at FROM serial_pilot_release_b_reservations b
      JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest WHERE b.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DAILY journal unapplied') END;
  INSERT INTO continuous_daily_write_evidence(spreadsheet_id,entity_id,sheet_id,sheet_name,source_version,source_digest,
    operation_token,marker,target_row,before_rows,before_columns,before_digest,payload_digest,created_at)
    SELECT b.spreadsheet_id,b.expense_id,b.daily_sheet_id,g.daily_sheet_name,b.source_version,NEW.source_digest,
      b.claim_token,NEW.marker,NEW.target_row,NEW.before_rows,NEW.before_columns,NEW.before_digest,NEW.payload_digest,NEW.prepared_at
    FROM serial_pilot_release_b_reservations b JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest
    WHERE b.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DAILY evidence unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_b_daily_preparations
BEGIN SELECT RAISE(ABORT,'release B DAILY preparation immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_b_daily_preparations
BEGIN SELECT RAISE(ABORT,'release B DAILY preparation retained'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_adoption_no_projection;
CREATE TRIGGER serial_pilot_release_b_adoption_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.claim_token=NEW.operation_token
  OR (b.spreadsheet_id=NEW.spreadsheet_id AND NEW.entity_type='EXPENSE'
    AND (NEW.entity_id=b.expense_id OR substr(NEW.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')))
 AND NOT (NEW.entity_type='EXPENSE' AND NEW.projection='DAILY' AND NEW.state='IN_FLIGHT'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest
     JOIN serial_pilot_release_b_daily_preparations d ON d.round_id=b.round_id
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=b.spreadsheet_id AND m.sheet_id=b.daily_sheet_id
       AND m.entity_id=b.expense_id AND m.source_version=b.source_version AND m.marker=d.marker AND m.operation_token=b.claim_token
     WHERE NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=b.expense_id AND NEW.source_version=b.source_version
       AND NEW.sheet_id=b.daily_sheet_id AND NEW.sheet_name=g.daily_sheet_name AND NEW.operation_token=b.claim_token
       AND NEW.source_digest=d.source_digest AND NEW.updated_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,'release B provider journal fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_no_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE OLD.operation_token=b.claim_token OR NEW.operation_token=b.claim_token OR
    (OLD.spreadsheet_id=b.spreadsheet_id AND OLD.entity_type='EXPENSE'
      AND (OLD.entity_id=b.expense_id OR substr(OLD.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')))
BEGIN SELECT RAISE(ABORT,'release B provider journal fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_marker_fence
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.claim_token=NEW.operation_token
  OR (b.spreadsheet_id=NEW.spreadsheet_id AND b.expense_id=NEW.entity_id)
  OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid=NEW.rowid
    AND (m.operation_token=b.claim_token OR (m.spreadsheet_id=b.spreadsheet_id AND m.entity_id=b.expense_id))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  JOIN serial_pilot_release_b_daily_preparations d ON d.round_id=b.round_id
  WHERE NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=b.expense_id AND NEW.source_version=b.source_version
    AND NEW.sheet_id=b.daily_sheet_id AND NEW.operation_token=b.claim_token AND NEW.marker=d.marker AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,'release B DAILY marker fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_evidence_fence
BEFORE INSERT ON continuous_daily_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b WHERE b.claim_token=NEW.operation_token
  OR (b.spreadsheet_id=NEW.spreadsheet_id AND b.expense_id=NEW.entity_id))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest
  JOIN serial_pilot_release_b_daily_preparations d ON d.round_id=b.round_id
  WHERE NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=b.expense_id AND NEW.source_version=b.source_version
    AND NEW.sheet_id=b.daily_sheet_id AND NEW.sheet_name=g.daily_sheet_name AND NEW.operation_token=b.claim_token
    AND NEW.source_digest=d.source_digest AND NEW.marker=d.marker AND NEW.target_row=d.target_row
    AND NEW.before_rows=d.before_rows AND NEW.before_columns=d.before_columns AND NEW.before_digest=d.before_digest
    AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,'release B DAILY evidence fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_dispatch_guard
BEFORE INSERT ON serial_pilot_release_b_daily_dispatches
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches d
   WHERE d.round_id=NEW.round_id OR d.rowid=NEW.rowid OR d.prepare_token=NEW.prepare_token OR d.dispatch_token=NEW.dispatch_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_adopted_daily_scope b
   JOIN serial_pilot_release_b_daily_preparations d ON d.round_id=b.round_id AND d.lease_token=b.lease_token
     AND d.source_revision=b.source_revision AND d.prepared_at<=NEW.started_at
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=b.spreadsheet_id AND m.sheet_id=b.daily_sheet_id
     AND m.entity_id=b.expense_id AND m.source_version=b.source_version AND m.marker=d.marker
     AND m.operation_token=b.claim_token AND m.created_at=d.prepared_at
   JOIN stable_projection_writes p ON p.spreadsheet_id=b.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=b.expense_id
     AND p.projection='DAILY' AND p.sheet_id=b.daily_sheet_id AND p.sheet_name=b.daily_sheet_name
     AND p.source_version=b.source_version AND p.source_digest=d.source_digest AND p.operation_token=b.claim_token
     AND p.state='IN_FLIGHT' AND p.updated_at=d.prepared_at
   JOIN continuous_daily_write_evidence w ON w.spreadsheet_id=b.spreadsheet_id AND w.entity_id=b.expense_id
     AND w.sheet_id=b.daily_sheet_id AND w.sheet_name=b.daily_sheet_name AND w.source_version=b.source_version
     AND w.source_digest=d.source_digest AND w.operation_token=b.claim_token AND w.marker=d.marker
     AND w.target_row=d.target_row AND w.before_rows=d.before_rows AND w.before_columns=d.before_columns
     AND w.before_digest=d.before_digest AND w.payload_digest=d.payload_digest AND w.created_at=d.prepared_at
   WHERE b.round_id=NEW.round_id AND b.lease_token=NEW.lease_token
     AND d.prepare_token=NEW.prepare_token AND d.request_digest=NEW.request_digest
     AND NOT EXISTS(SELECT 1 FROM stable_projection_writes other WHERE other.rowid<>p.rowid AND
       (other.operation_token=b.claim_token OR (other.entity_type='EXPENSE'
         AND (other.entity_id=b.expense_id OR substr(other.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|'))))
     AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations other WHERE other.rowid<>m.rowid
       AND (other.operation_token=b.claim_token OR other.entity_id=b.expense_id))
     AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence other WHERE other.rowid<>w.rowid
       AND (other.operation_token=b.claim_token OR other.entity_id=b.expense_id)))
BEGIN SELECT RAISE(ABORT,'release B DAILY dispatch fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_dispatch_no_update
BEFORE UPDATE ON serial_pilot_release_b_daily_dispatches
BEGIN SELECT RAISE(ABORT,'release B DAILY dispatch immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_dispatch_no_delete
BEFORE DELETE ON serial_pilot_release_b_daily_dispatches
BEGIN SELECT RAISE(ABORT,'release B DAILY dispatch retained'); END;

-- Keep all of the canonical writer's transaction guards and the original
-- recovery retention dependencies present at both scoped DAILY writes.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_daily_integrity AS
SELECT verified FROM serial_pilot_release_b_adoption_integrity
WHERE EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='serial_pilot_release_b_adopted_daily_scope')
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
    'serial_pilot_release_b_daily_prepare_guard','serial_pilot_release_b_daily_prepare_apply',
    'serial_pilot_release_b_daily_prepare_no_update','serial_pilot_release_b_daily_prepare_no_delete',
    'serial_pilot_release_b_adoption_no_projection','serial_pilot_release_b_daily_no_projection_update',
    'serial_pilot_release_b_daily_marker_fence','serial_pilot_release_b_daily_evidence_fence',
    'serial_pilot_release_b_daily_dispatch_guard','serial_pilot_release_b_daily_dispatch_no_update',
    'serial_pilot_release_b_daily_dispatch_no_delete'))=11
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
    'stable_source_revision_no_delete','stable_source_revision_no_replace','stable_source_revision_monotonic',
    'stable_source_revision_expense_events_insert','stable_source_revision_expense_events_update','stable_source_revision_expense_events_delete',
    'stable_source_revision_expense_documents_insert','stable_source_revision_expense_documents_update','stable_source_revision_expense_documents_delete',
    'stable_source_revision_expense_document_links_insert','stable_source_revision_expense_document_links_update',
    'stable_source_revision_expense_document_links_delete','stable_source_revision_expense_document_items_insert',
    'stable_source_revision_expense_document_items_update','stable_source_revision_expense_document_items_delete',
    'stable_source_revision_owner_personal_transactions_insert','stable_source_revision_owner_personal_transactions_update',
    'stable_source_revision_owner_personal_transactions_delete',
    'stable_pre_cutover_no_delete','stable_pre_cutover_no_update','stable_pre_cutover_no_replace',
    'stable_cutover_no_delete','stable_cutover_no_replace','stable_cutover_transition',
    'stable_projection_no_delete','stable_projection_no_replace','stable_projection_transition'))=27
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
    'continuous_daily_cutover_prepared','continuous_daily_cutover_no_delete','continuous_daily_cutover_no_replace',
    'continuous_daily_cutover_transition','continuous_daily_snapshot_prepared','continuous_daily_snapshot_no_delete',
    'continuous_daily_snapshot_no_update','continuous_daily_snapshot_no_replace','continuous_daily_record_post_cutover',
    'continuous_daily_post_no_delete','continuous_daily_post_no_update','continuous_daily_post_no_replace',
    'continuous_expense_projection_target_fence','continuous_expense_cutover_no_processing',
    'continuous_report_attempt_insert','continuous_report_attempt_transition','continuous_report_attempt_no_delete',
    'continuous_report_attempt_no_replace','continuous_daily_admission_insert','continuous_daily_admission_no_delete',
    'continuous_daily_admission_no_update','continuous_daily_admission_no_replace'))=22
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND (
    (tbl_name='atomic_daily_marker_reservations' AND name IN
      ('atomic_daily_marker_no_delete','atomic_daily_marker_no_update','atomic_daily_marker_no_replace')) OR
    (tbl_name='stable_expense_projection_preimages' AND name IN
      ('stable_expense_preimage_verified_source','stable_expense_preimage_no_update',
       'stable_expense_preimage_no_delete','stable_expense_preimage_no_replace')) OR
    (tbl_name='continuous_daily_write_evidence' AND name IN
      ('continuous_daily_evidence_source','continuous_daily_evidence_no_delete',
       'continuous_daily_evidence_no_update','continuous_daily_evidence_no_replace'))))=11
  AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
    'stable_recovery_epoch_no_delete','stable_recovery_epoch_transition',
    'stable_recovery_operation_no_delete','stable_recovery_operation_transition'))=4
  AND (SELECT count(*) FROM sqlite_schema WHERE type='index' AND name IN (
    'stable_recovery_one_active_epoch','stable_recovery_one_unverified_operation'))=2;
