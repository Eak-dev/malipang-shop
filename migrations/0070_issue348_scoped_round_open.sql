CREATE TABLE IF NOT EXISTS serial_pilot_release_round_open_receipts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_round_scopes(round_id),
  spreadsheet_id TEXT NOT NULL,
  incident_job_id TEXT NOT NULL CHECK(length(incident_job_id) BETWEEN 1 AND 128),
  incident_token TEXT NOT NULL CHECK(length(incident_token) BETWEEN 1 AND 128),
  preimage_digest TEXT NOT NULL CHECK(length(preimage_digest)=64 AND preimage_digest NOT GLOB '*[^a-f0-9]*'),
  opened_by_version TEXT NOT NULL CHECK(length(opened_by_version)=36),
  UNIQUE(spreadsheet_id,incident_token)
);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_open_receipt_insert
BEFORE INSERT ON serial_pilot_release_round_open_receipts
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_round_open_receipts
  WHERE rowid=NEW.rowid OR round_id=NEW.round_id OR (spreadsheet_id=NEW.spreadsheet_id AND incident_token=NEW.incident_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_round_bindings b JOIN serial_pilot_rounds r ON r.round_id=b.round_id
   WHERE b.spreadsheet_id=NEW.spreadsheet_id AND r.state='OPEN')
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s JOIN serial_pilot_rounds r ON r.round_id=s.round_id
   JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=s.source_revision
   JOIN stable_workbook_claims c ON c.spreadsheet_id=s.spreadsheet_id AND c.operation_token=NEW.incident_token
      AND c.state='REVIEW' AND c.phase='OPERATION' AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL
   JOIN sync_jobs j ON j.job_id=NEW.incident_job_id AND j.entity_type='EXPENSE' AND j.status='REVIEW'
      AND j.lease_token IS NULL AND j.lease_until IS NULL
   JOIN stable_projection_writes p ON p.spreadsheet_id=s.spreadsheet_id AND p.entity_type=j.entity_type
      AND p.entity_id=j.entity_key AND p.source_version=j.entity_version AND p.projection='DAILY'
      AND p.operation_token=c.operation_token AND p.state='VERIFIED'
   JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type
      AND i.entity_id=p.entity_id AND i.projection=p.projection AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name
      AND i.source_version=p.source_version AND i.source_digest=p.source_digest AND i.preimage_digest=NEW.preimage_digest
   WHERE s.round_id=NEW.round_id AND s.spreadsheet_id=NEW.spreadsheet_id AND r.state='PREPARING'
     AND (SELECT count(*) FROM serial_pilot_round_items WHERE round_id=r.round_id)=r.selected_count)
BEGIN SELECT RAISE(ABORT,'release round open evidence unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_open_receipt_no_update
BEFORE UPDATE ON serial_pilot_release_round_open_receipts
BEGIN SELECT RAISE(ABORT,'release round open receipt immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_open_receipt_no_delete
BEFORE DELETE ON serial_pilot_release_round_open_receipts
BEGIN SELECT RAISE(ABORT,'release round open receipt retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_open_integrity AS
SELECT 1 AS verified FROM serial_pilot_release_round_integrity
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name='serial_pilot_release_round_open_receipts'
 AND name IN ('serial_pilot_release_open_receipt_insert','serial_pilot_release_open_receipt_no_update',
   'serial_pilot_release_open_receipt_no_delete'))=3;
