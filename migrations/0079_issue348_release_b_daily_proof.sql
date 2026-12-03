-- Positive proof for the original DAILY spend. A verification grant cannot
-- acquire a lease, authorize a provider write, or release the workbook claim.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_daily_verification_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_daily_dispatches(round_id),
  dispatch_token TEXT NOT NULL REFERENCES serial_pilot_release_b_daily_dispatches(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_daily_proofs (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_daily_dispatches(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_daily_verification_grants(grant_digest),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_daily_dispatches(dispatch_token),
  preimage_digest TEXT NOT NULL CHECK(length(preimage_digest)=64 AND preimage_digest NOT GLOB '*[^a-f0-9]*'),
  proof_digest TEXT NOT NULL CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
) STRICT;

-- This identity survives lease expiry, sender replacement and grant revocation.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_daily_proof_intents AS
SELECT b.*,a.lease_token,l.lease_until,d.prepare_token,d.request_digest,s.dispatch_token,
  d.marker,d.target_row,d.before_rows,d.before_columns,d.source_digest,d.before_digest,d.payload_digest,d.prepared_at,
  g.notice_sheet_name,g.daily_sheet_name,g.raw_sheet_name,g.detail_sheet_name,
  p.rowid AS projection_rowid,p.state AS projection_state,p.updated_at AS projection_updated_at,
  m.rowid AS marker_rowid,w.rowid AS evidence_rowid
FROM serial_pilot_release_b_reservations b
JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest AND g.round_id=b.round_id
  AND g.worker_version=b.worker_version AND g.writer_digest=b.writer_digest AND g.provider_proof_digest=b.provider_proof_digest
JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.pause_style_digest=b.notice_style_digest
JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=a.lease_token
  AND l.job_id=b.job_id AND l.epoch_id=b.epoch_id AND l.stage='DAILY' AND l.issued_at=a.adopted_at
  AND l.worker_version=b.worker_version AND l.writer_digest=b.writer_digest AND l.owner_grant_digest=b.owner_grant_digest
JOIN serial_pilot_release_b_daily_preparations d ON d.round_id=b.round_id AND d.lease_token=l.lease_token
  AND d.source_revision=b.source_revision
JOIN serial_pilot_release_b_daily_dispatches s ON s.round_id=b.round_id AND s.prepare_token=d.prepare_token
  AND s.lease_token=d.lease_token AND s.request_digest=d.request_digest
  AND s.started_at>=d.prepared_at AND s.started_at>=l.issued_at AND s.started_at<l.lease_until
  AND s.started_at>=g.approved_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)
JOIN stable_projection_writes p ON p.spreadsheet_id=b.spreadsheet_id AND p.entity_type='EXPENSE'
  AND p.entity_id=b.expense_id AND p.projection='DAILY' AND p.sheet_id=b.daily_sheet_id AND p.sheet_name=g.daily_sheet_name
  AND p.source_version=b.source_version AND p.source_digest=d.source_digest AND p.operation_token=b.claim_token
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=b.spreadsheet_id AND m.sheet_id=b.daily_sheet_id
  AND m.entity_id=b.expense_id AND m.source_version=b.source_version AND m.operation_token=b.claim_token
  AND m.marker=d.marker AND m.created_at=d.prepared_at
JOIN continuous_daily_write_evidence w ON w.spreadsheet_id=b.spreadsheet_id AND w.entity_id=b.expense_id
  AND w.sheet_id=b.daily_sheet_id AND w.sheet_name=g.daily_sheet_name AND w.source_version=b.source_version
  AND w.source_digest=d.source_digest AND w.operation_token=b.claim_token AND w.marker=d.marker AND w.target_row=d.target_row
  AND w.before_rows=d.before_rows AND w.before_columns=d.before_columns AND w.before_digest=d.before_digest
  AND w.payload_digest=d.payload_digest AND w.created_at=d.prepared_at;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_daily_proof_candidates AS
SELECT i.*,g.grant_digest,g.worker_version AS verification_worker_version,g.reader_digest
FROM serial_pilot_release_b_daily_proof_intents i
JOIN serial_pilot_release_b_daily_verification_grants g ON g.round_id=i.round_id AND g.dispatch_token=i.dispatch_token
  AND g.request_digest=i.request_digest
JOIN serial_pilot_rounds r ON r.round_id=i.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes rs ON rs.round_id=i.round_id AND rs.spreadsheet_id=i.spreadsheet_id
  AND rs.fingerprint=i.incident_fingerprint AND rs.source_revision=i.source_revision
JOIN serial_pilot_round_items ri ON ri.round_id=i.round_id AND ri.ordinal=0 AND ri.job_id=i.job_id
JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_key=i.expense_id AND j.entity_version=i.source_version
  AND j.trace_id=i.trace_id AND j.status='PROCESSING' AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until
  AND j.attempt_count=1 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.claim_token AND c.state='HELD'
  AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp=i.origin_notice_stamp AND c.notice_identity=i.origin_notice_identity
JOIN serial_pilot_release_b_adoptions a ON a.round_id=i.round_id AND a.adopted_at=c.updated_at AND a.adopted_at=j.updated_at
JOIN stable_recovery_operations o ON o.epoch_id=i.epoch_id AND o.operation_token=i.claim_token
  AND o.state='ADMITTED' AND o.admitted_at=a.adopted_at
JOIN stable_recovery_epochs e ON e.epoch_id=i.epoch_id AND e.spreadsheet_id=i.spreadsheet_id AND e.state='ARMED'
  AND e.target_type='EXPENSE' AND e.target_key=i.expense_id AND e.target_version=i.source_version
JOIN continuous_normal_recovery_admissions n ON n.epoch_id=i.epoch_id AND n.spreadsheet_id=i.spreadsheet_id
  AND n.expense_id=i.expense_id AND n.source_version=i.source_version
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=i.source_revision
JOIN stable_sync_cutover s ON s.singleton=1 AND s.state='ACTIVE'
JOIN expense_events x ON x.expense_id=i.expense_id AND x.version=i.source_version AND x.status='CONFIRMED'
  AND substr(x.transaction_date,1,7)=i.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=i.spreadsheet_id AND post.expense_id=i.expense_id
JOIN continuous_daily_cutovers cd ON cd.spreadsheet_id=i.spreadsheet_id AND cd.state='ACTIVE'
  AND cd.legacy_sheet_id=i.notice_sheet_id AND cd.legacy_sheet_name=i.notice_sheet_name
  AND cd.continuous_sheet_id=i.daily_sheet_id AND cd.continuous_sheet_name=i.daily_sheet_name
  AND cd.raw_sheet_id=i.raw_sheet_id AND cd.raw_sheet_name=i.raw_sheet_name
  AND cd.detail_sheet_id=i.detail_sheet_id AND cd.detail_sheet_name=i.detail_sheet_name
WHERE i.source_version=1 AND i.projection_state='IN_FLIGHT' AND i.projection_updated_at=i.prepared_at
  AND g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p WHERE p.round_id=i.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources s WHERE s.entity_type='EXPENSE' AND s.entity_id=i.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=i.expense_id AND j.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||i.expense_id||':1','EXPENSE:'||i.expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=i.expense_id OR substr(w.entity_id,1,length(i.expense_id)+1)=i.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j
    WHERE j.entity_key=i.expense_id OR substr(j.entity_key,1,length(i.expense_id)+1)=i.expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.rowid<>i.projection_rowid
    AND (p.operation_token=i.claim_token OR
      (p.entity_type='EXPENSE' AND (p.entity_id=i.expense_id OR substr(p.entity_id,1,length(i.expense_id)+1)=i.expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid<>i.marker_rowid
    AND (m.operation_token=i.claim_token OR m.entity_id=i.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid<>i.evidence_rowid
    AND (w.operation_token=i.claim_token OR w.entity_id=i.expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages p WHERE p.spreadsheet_id=i.spreadsheet_id
    AND p.entity_type='EXPENSE' AND p.entity_id=i.expense_id AND p.projection='DAILY')
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=i.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_verification_grant_insert
BEFORE INSERT ON serial_pilot_release_b_daily_verification_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_verification_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest)
  OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proofs p WHERE p.round_id=NEW.round_id)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proof_integrity)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proof_intents i WHERE i.round_id=NEW.round_id
    AND i.dispatch_token=NEW.dispatch_token AND i.request_digest=NEW.request_digest AND i.projection_state='IN_FLIGHT')
BEGIN SELECT RAISE(ABORT,'release B DAILY verification grant rejected'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_verification_grant_update
BEFORE UPDATE ON serial_pilot_release_b_daily_verification_grants
WHEN NEW.rowid<>OLD.rowid OR NEW.grant_digest<>OLD.grant_digest OR NEW.round_id<>OLD.round_id
  OR NEW.dispatch_token<>OLD.dispatch_token OR NEW.request_digest<>OLD.request_digest
  OR NEW.worker_version<>OLD.worker_version OR NEW.reader_digest<>OLD.reader_digest
  OR NEW.approved_at<>OLD.approved_at OR NEW.expires_at<>OLD.expires_at
  OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B DAILY verification grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_verification_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_daily_verification_grants
BEGIN SELECT RAISE(ABORT,'release B DAILY verification grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_proof_guard
BEFORE INSERT ON serial_pilot_release_b_daily_proofs
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proofs p WHERE p.rowid=NEW.rowid OR p.round_id=NEW.round_id
   OR p.grant_digest=NEW.grant_digest OR p.dispatch_token=NEW.dispatch_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proof_candidates i
   WHERE i.round_id=NEW.round_id AND i.grant_digest=NEW.grant_digest AND i.dispatch_token=NEW.dispatch_token)
BEGIN SELECT RAISE(ABORT,'release B DAILY proof rejected'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_proof_apply
AFTER INSERT ON serial_pilot_release_b_daily_proofs
BEGIN
  UPDATE stable_projection_writes SET state='VERIFIED',updated_at=NEW.verified_at
    WHERE rowid=(SELECT i.projection_rowid FROM serial_pilot_release_b_daily_proof_candidates i
      WHERE i.round_id=NEW.round_id AND i.grant_digest=NEW.grant_digest AND i.dispatch_token=NEW.dispatch_token);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DAILY proof journal unapplied') END;
  INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,
    source_version,source_digest,preimage_width,preimage_digest,created_at)
    SELECT spreadsheet_id,'EXPENSE',expense_id,'DAILY',daily_sheet_id,daily_sheet_name,
      source_version,source_digest,before_columns,NEW.preimage_digest,NEW.verified_at
    FROM serial_pilot_release_b_daily_proof_intents WHERE round_id=NEW.round_id AND dispatch_token=NEW.dispatch_token
      AND projection_state='VERIFIED' AND projection_updated_at=NEW.verified_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DAILY proof preimage unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_proof_no_update
BEFORE UPDATE ON serial_pilot_release_b_daily_proofs
BEGIN SELECT RAISE(ABORT,'release B DAILY proof immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_proof_no_delete
BEFORE DELETE ON serial_pilot_release_b_daily_proofs
BEGIN SELECT RAISE(ABORT,'release B DAILY proof retained'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_daily_no_projection_update;
CREATE TRIGGER serial_pilot_release_b_daily_no_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE OLD.operation_token=b.claim_token OR NEW.operation_token=b.claim_token OR
    (OLD.spreadsheet_id=b.spreadsheet_id AND OLD.entity_type='EXPENSE'
      AND (OLD.entity_id=b.expense_id OR substr(OLD.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|')))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.state='IN_FLIGHT' AND NEW.state='VERIFIED' AND EXISTS(
   SELECT 1 FROM serial_pilot_release_b_daily_proof_candidates i
   JOIN serial_pilot_release_b_daily_proofs p ON p.round_id=i.round_id AND p.dispatch_token=i.dispatch_token AND p.grant_digest=i.grant_digest
   WHERE i.projection_rowid=OLD.rowid AND p.verified_at=NEW.updated_at))
-- The canonical transition guard still pins every immutable journal field.
BEGIN SELECT RAISE(ABORT,'release B provider journal fenced'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_daily_proof_integrity AS
SELECT verified FROM serial_pilot_release_b_daily_integrity
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='view' AND name IN (
  'serial_pilot_release_b_daily_proof_intents','serial_pilot_release_b_daily_proof_candidates'))=2
 AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'serial_pilot_release_b_daily_verification_grant_insert','serial_pilot_release_b_daily_verification_grant_update',
  'serial_pilot_release_b_daily_verification_grant_no_delete','serial_pilot_release_b_daily_proof_guard',
  'serial_pilot_release_b_daily_proof_apply','serial_pilot_release_b_daily_proof_no_update',
  'serial_pilot_release_b_daily_proof_no_delete'))=7;
