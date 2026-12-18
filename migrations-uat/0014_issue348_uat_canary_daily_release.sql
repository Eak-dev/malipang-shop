-- One exact Ready notice intent and receipt after verified canary DAILY.
CREATE TABLE IF NOT EXISTS issue348_uat_canary_daily_releases (
    operation_token TEXT PRIMARY KEY REFERENCES issue348_uat_canary_daily_sends(operation_token),
    preimage_sha256 TEXT NOT NULL CHECK(length(CAST(preimage_sha256 AS BLOB))=64 AND preimage_sha256 NOT GLOB '*[^0-9a-f]*'),
    style_sha256 TEXT NOT NULL CHECK(length(CAST(style_sha256 AS BLOB))=64 AND style_sha256 NOT GLOB '*[^0-9a-f]*'),
    ready_stamp TEXT NOT NULL CHECK(length(ready_stamp)=19),
    created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
    verified_at TEXT CHECK(verified_at IS NULL OR
        (strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at AND verified_at>=created_at))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_release_insert BEFORE INSERT ON issue348_uat_canary_daily_releases
WHEN NEW.verified_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_daily_releases r
  WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_daily_pauses p
   JOIN issue348_uat_canary_daily_sends s ON s.operation_token=p.operation_token AND s.accepted_at IS NOT NULL
   JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.state='ARMED'
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='ADMITTED'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=e.spreadsheet_id AND c.operation_token=p.operation_token AND c.state='HELD'
     AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
   JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
     AND j.status='PROCESSING' AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   JOIN stable_projection_writes w ON w.spreadsheet_id=e.spreadsheet_id AND w.entity_type=j.entity_type AND w.entity_id=j.entity_key
     AND w.source_version=j.entity_version AND w.projection='DAILY' AND w.operation_token=p.operation_token AND w.state='VERIFIED'
   JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id AND i.entity_type=w.entity_type AND i.entity_id=w.entity_id
     AND i.projection=w.projection AND i.source_version=w.source_version AND i.source_digest=w.source_digest
     AND i.sheet_id=w.sheet_id AND i.sheet_name=w.sheet_name AND i.preimage_digest=NEW.preimage_sha256
   WHERE p.operation_token=NEW.operation_token AND p.prepared_at IS NOT NULL AND p.notice_stamp<>NEW.ready_stamp)
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY release invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_release_verify BEFORE UPDATE ON issue348_uat_canary_daily_releases
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.preimage_sha256 IS NOT NEW.preimage_sha256
 OR OLD.style_sha256 IS NOT NEW.style_sha256 OR OLD.ready_stamp IS NOT NEW.ready_stamp OR OLD.created_at IS NOT NEW.created_at
 OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_daily_pauses p
   JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.state='ARMED'
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='VERIFIED'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=e.spreadsheet_id AND c.operation_token=p.operation_token AND c.state='HELD'
     AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
   JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
     AND j.status='PENDING' AND j.last_error='STABLE_STAGE_CONTINUE' AND j.lease_token IS NULL AND j.lease_until IS NULL
   WHERE p.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY release transition invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_release_no_delete BEFORE DELETE ON issue348_uat_canary_daily_releases
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY release retained'); END;
