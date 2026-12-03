CREATE TABLE IF NOT EXISTS serial_pilot_release_round_retirements (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_round_scopes(round_id),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  origin_superseded INTEGER NOT NULL CHECK(origin_superseded IN (0,1)),
  retired_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',retired_at) IS retired_at)
);

CREATE TABLE IF NOT EXISTS serial_pilot_release_round_reopens (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_round_scopes(round_id),
  previous_round_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_round_retirements(round_id),
  spreadsheet_id TEXT NOT NULL,
  incident_job_id TEXT NOT NULL,
  incident_token TEXT NOT NULL,
  preimage_digest TEXT NOT NULL,
  opened_by_version TEXT NOT NULL CHECK(length(opened_by_version)=36)
);

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_open_sources AS
SELECT round_id,spreadsheet_id,incident_job_id,incident_token,preimage_digest,opened_by_version,NULL AS previous_round_id
FROM serial_pilot_release_round_open_receipts
UNION ALL
SELECT round_id,spreadsheet_id,incident_job_id,incident_token,preimage_digest,opened_by_version,previous_round_id
FROM serial_pilot_release_round_reopens;

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_held_origin AS
SELECT s.round_id,s.spreadsheet_id,s.fingerprint,r.state,rev.revision,o.incident_job_id,o.incident_token,o.preimage_digest,
  j.entity_key AS incident_expense_id,j.entity_version AS incident_version
FROM serial_pilot_release_round_scopes s
JOIN serial_pilot_rounds r ON r.round_id=s.round_id
JOIN serial_pilot_release_round_open_sources o ON o.round_id=r.round_id AND o.spreadsheet_id=s.spreadsheet_id
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision>=s.source_revision
JOIN stable_workbook_claims a ON a.spreadsheet_id=s.spreadsheet_id AND a.operation_token=o.incident_token
  AND a.state='REVIEW' AND a.phase='OPERATION' AND a.notice_stamp IS NOT NULL AND a.notice_identity IS NOT NULL
JOIN sync_jobs j ON j.job_id=o.incident_job_id AND j.entity_type='EXPENSE' AND j.status='REVIEW'
  AND j.lease_token IS NULL AND j.lease_until IS NULL
JOIN stable_projection_writes w ON w.spreadsheet_id=a.spreadsheet_id AND w.operation_token=a.operation_token
  AND w.entity_type=j.entity_type AND w.entity_id=j.entity_key AND w.source_version=j.entity_version
  AND w.projection='DAILY' AND w.state='VERIFIED'
JOIN stable_expense_projection_preimages p ON p.spreadsheet_id=w.spreadsheet_id AND p.entity_type=w.entity_type
  AND p.entity_id=w.entity_id AND p.projection=w.projection AND p.source_version=w.source_version
  AND p.source_digest=w.source_digest AND p.sheet_id=w.sheet_id AND p.sheet_name=w.sheet_name
  AND p.preimage_digest=o.preimage_digest;

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_retire_ready AS
SELECT s.round_id,s.spreadsheet_id,s.fingerprint,s.revision,s.incident_job_id,s.incident_token,s.preimage_digest,
  (e.version>s.incident_version) AS origin_superseded
FROM serial_pilot_release_round_held_origin s
JOIN expense_events e ON e.expense_id=s.incident_expense_id
WHERE s.state='OPEN' AND EXISTS(SELECT 1 FROM serial_pilot_release_round_retirement_integrity)
  AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='serial_pilot_round_fence_activation')
  AND ((e.status='CONFIRMED' AND e.version=s.incident_version)
    OR (e.status='CANCELLED' AND e.version>s.incident_version AND 1=(
      SELECT count(*) FROM expense_audit_log a WHERE a.expense_id=e.expense_id AND a.action='UNDO' AND a.created_at=e.updated_at
        AND CASE WHEN json_valid(a.before_json) AND json_valid(a.after_json) THEN
          json_extract(a.before_json,'$.status')='CONFIRMED' AND json_extract(a.before_json,'$.version')=s.incident_version
          AND json_extract(a.after_json,'$.status')='CANCELLED' AND json_extract(a.after_json,'$.version')=e.version END)))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_items i LEFT JOIN sync_jobs member ON member.job_id=i.job_id
    WHERE i.round_id=s.round_id AND (member.job_id IS NULL OR member.status='PROCESSING'
      OR member.lease_token IS NOT NULL OR member.lease_until IS NOT NULL
      OR EXISTS(SELECT 1 FROM stable_recovery_epochs ep
        WHERE ep.spreadsheet_id=s.spreadsheet_id AND ep.target_type=member.entity_type
          AND ep.target_key=member.entity_key AND ep.target_version=member.entity_version
          AND ep.state IN ('ARMED','REVIEW'))))
  AND NOT EXISTS(SELECT 1 FROM admin_audit a WHERE a.action IN ('ISSUE296_PAUSED_NOTICE_HANDOVER','ISSUE296_SERIAL_EXPENSE_HANDOVER')
    AND (CASE WHEN json_valid(a.after_json) THEN json_extract(a.after_json,'$.roundId') END=s.round_id
      OR a.id='issue296:parked:'||s.incident_token));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_reopen_insert
BEFORE INSERT ON serial_pilot_release_round_reopens
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_round_reopens
    WHERE rowid=NEW.rowid OR round_id=NEW.round_id OR previous_round_id=NEW.previous_round_id)
  OR EXISTS(SELECT 1 FROM serial_pilot_round_bindings b JOIN serial_pilot_rounds r ON r.round_id=b.round_id
    WHERE b.spreadsheet_id=NEW.spreadsheet_id AND r.state='OPEN')
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_held_origin p
    JOIN serial_pilot_release_round_retirements t ON t.round_id=p.round_id AND t.origin_superseded=0
    JOIN expense_events e ON e.expense_id=p.incident_expense_id AND e.version=p.incident_version AND e.status='CONFIRMED'
    JOIN serial_pilot_rounds r ON r.recovery_of=t.round_id AND r.state='PREPARING'
    JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id AND s.spreadsheet_id=p.spreadsheet_id
      AND s.source_revision=p.revision
    WHERE t.round_id=NEW.previous_round_id AND r.round_id=NEW.round_id AND p.state='CLOSED'
      AND p.spreadsheet_id=NEW.spreadsheet_id AND p.incident_job_id=NEW.incident_job_id
      AND p.incident_token=NEW.incident_token AND p.preimage_digest=NEW.preimage_digest
      AND (SELECT count(*) FROM serial_pilot_round_items WHERE round_id=r.round_id)=r.selected_count
      AND EXISTS(SELECT 1 FROM serial_pilot_release_round_retirement_integrity))
BEGIN SELECT RAISE(ABORT,'release round successor unverified'); END;

-- An activated draft fence disallows recovery_of, so admitting a release
-- scope to any database with that draft schema could strand a retained A.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_open_draft_exclusion
BEFORE UPDATE OF state ON serial_pilot_rounds
WHEN NEW.state='OPEN' AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes WHERE round_id=NEW.round_id)
  AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='serial_pilot_round_fence_activation')
BEGIN SELECT RAISE(ABORT,'release round requires release schema'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_reopen_no_update
BEFORE UPDATE ON serial_pilot_release_round_reopens
BEGIN SELECT RAISE(ABORT,'release round successor immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_reopen_no_delete
BEFORE DELETE ON serial_pilot_release_round_reopens
BEGIN SELECT RAISE(ABORT,'release round successor retained'); END;

-- Extend the close gate for a typed retirement in this transaction. The
-- prior CLOSE predicate and the seal that writes all results are unchanged.
DROP TRIGGER IF EXISTS serial_pilot_release_receipt_insert;
CREATE TRIGGER serial_pilot_release_receipt_insert BEFORE INSERT ON serial_pilot_release_round_closes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE rowid=NEW.rowid OR round_id=NEW.round_id)
  OR (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_ready WHERE round_id=NEW.round_id AND revision=NEW.source_revision)
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retire_ready v
        JOIN serial_pilot_release_round_retirements t ON t.round_id=v.round_id AND t.source_revision=v.revision
          AND t.origin_superseded=v.origin_superseded
        WHERE t.round_id=NEW.round_id AND t.source_revision=NEW.source_revision AND t.retired_at=NEW.closed_at))
BEGIN SELECT RAISE(ABORT,'release round close unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_retirement_insert
BEFORE INSERT ON serial_pilot_release_round_retirements
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE rowid=NEW.rowid OR round_id=NEW.round_id)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retire_ready
    WHERE round_id=NEW.round_id AND revision=NEW.source_revision AND origin_superseded=NEW.origin_superseded)
BEGIN SELECT RAISE(ABORT,'release round retirement unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_retirement_seal
AFTER INSERT ON serial_pilot_release_round_retirements
BEGIN
  INSERT INTO serial_pilot_release_round_closes(round_id,source_revision,closed_at)
    VALUES(NEW.round_id,NEW.source_revision,NEW.retired_at);
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_retirement_no_update
BEFORE UPDATE ON serial_pilot_release_round_retirements
BEGIN SELECT RAISE(ABORT,'release round retirement immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_retirement_no_delete
BEFORE DELETE ON serial_pilot_release_round_retirements
BEGIN SELECT RAISE(ABORT,'release round retirement retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_retired_legacy_root_fence
BEFORE INSERT ON admin_audit
WHEN NEW.action='ISSUE296_PAUSED_NOTICE_HANDOVER'
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_open_sources o
    JOIN serial_pilot_release_round_retirements t ON t.round_id=o.round_id
    WHERE NEW.id='issue296:parked:'||o.incident_token
      AND CASE WHEN json_valid(NEW.before_json) THEN
        json_extract(NEW.before_json,'$.book')=o.spreadsheet_id
        AND json_extract(NEW.before_json,'$.oldToken')=o.incident_token
        AND json_extract(NEW.before_json,'$.job')=o.incident_job_id
      END)
BEGIN SELECT RAISE(ABORT,'release round owns original claim'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_retirement_integrity AS
SELECT verified FROM serial_pilot_release_round_open_fenced
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND (
  (tbl_name='serial_pilot_release_round_retirements' AND name IN ('serial_pilot_release_round_retirement_insert',
    'serial_pilot_release_round_retirement_seal','serial_pilot_release_round_retirement_no_update',
    'serial_pilot_release_round_retirement_no_delete'))
  OR (tbl_name='serial_pilot_release_round_reopens' AND name IN ('serial_pilot_release_round_reopen_insert',
    'serial_pilot_release_round_reopen_no_update','serial_pilot_release_round_reopen_no_delete'))
  OR (tbl_name='serial_pilot_rounds' AND name='serial_pilot_release_open_draft_exclusion')
  OR (tbl_name='admin_audit' AND name='serial_pilot_release_retired_legacy_root_fence')
))=9;
