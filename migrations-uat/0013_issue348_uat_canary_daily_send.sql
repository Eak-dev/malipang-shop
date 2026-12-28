-- Immutable send intent and provider acknowledgement for the exact canary pause.
CREATE TABLE IF NOT EXISTS issue348_uat_canary_daily_sends (
    operation_token TEXT PRIMARY KEY REFERENCES issue348_uat_canary_daily_pauses(operation_token),
    started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
    accepted_at TEXT CHECK(accepted_at IS NULL OR
        (strftime('%Y-%m-%dT%H:%M:%fZ',accepted_at) IS accepted_at AND accepted_at>=started_at))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_send_insert BEFORE INSERT ON issue348_uat_canary_daily_sends
WHEN NEW.accepted_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_daily_sends x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_daily_pauses p
    JOIN issue348_uat_canary_daily_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
      AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.state='ARMED'
    JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='ADMITTED'
    JOIN stable_workbook_claims w ON w.spreadsheet_id=e.spreadsheet_id AND w.operation_token=p.operation_token AND w.state='HELD'
      AND w.notice_stamp=p.notice_stamp AND w.notice_identity=p.notice_identity
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
      AND j.status='PROCESSING' AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE p.operation_token=NEW.operation_token AND p.prepared_at IS NOT NULL AND g.revoked_at IS NULL
      AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at
      AND NOT EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.spreadsheet_id=e.spreadsheet_id
        AND x.entity_type=j.entity_type AND x.entity_id=j.entity_key AND x.projection='DAILY'))
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY send invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_send_accept BEFORE UPDATE ON issue348_uat_canary_daily_sends
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.started_at IS NOT NEW.started_at
 OR OLD.accepted_at IS NOT NULL OR NEW.accepted_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_daily_pauses p
   JOIN issue348_uat_canary_daily_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
     AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
   JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.state='ARMED'
   JOIN stable_workbook_claims w ON w.spreadsheet_id=e.spreadsheet_id AND w.operation_token=p.operation_token AND w.state='HELD'
     AND w.notice_stamp=p.notice_stamp AND w.notice_identity=p.notice_identity
   JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
     AND j.status='PROCESSING' AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   JOIN stable_projection_writes x ON x.spreadsheet_id=e.spreadsheet_id AND x.entity_type=j.entity_type
     AND x.entity_id=j.entity_key AND x.source_version=j.entity_version AND x.projection='DAILY'
     AND x.operation_token=p.operation_token AND x.state='IN_FLIGHT'
   JOIN continuous_daily_write_evidence y ON y.spreadsheet_id=x.spreadsheet_id AND y.entity_id=x.entity_id AND y.source_version=x.source_version
     AND y.source_digest=x.source_digest AND y.operation_token=x.operation_token AND y.sheet_id=x.sheet_id AND y.sheet_name=x.sheet_name
   WHERE p.operation_token=NEW.operation_token AND p.prepared_at IS NOT NULL AND g.revoked_at IS NULL
     AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at)
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY acknowledgement invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_send_no_delete BEFORE DELETE ON issue348_uat_canary_daily_sends
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY send retained'); END;
