CREATE TABLE IF NOT EXISTS issue348_uat_c_projection_send_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  pause_grant_id TEXT NOT NULL REFERENCES issue348_uat_c_projection_steps(grant_id),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);

CREATE TABLE IF NOT EXISTS issue348_uat_c_projection_sends (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_c_projection_steps(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_c_projection_send_grants(grant_id),
  send_token TEXT NOT NULL UNIQUE CHECK(length(send_token)=36),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  finished_at TEXT CHECK(finished_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',finished_at) IS finished_at AND finished_at>=started_at))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_send_grant_insert BEFORE INSERT ON issue348_uat_c_projection_send_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_c_projection_send_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_steps step
   JOIN issue348_uat_c_projection_grants pause ON pause.grant_id=step.grant_id
     AND pause.binding_sha256=NEW.binding_sha256 AND pause.worker_version=NEW.worker_version AND pause.projection IN ('EXPENSE_RAW','DETAIL')
     AND pause.revoked_at IS NULL AND pause.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   JOIN stable_recovery_operations o ON o.operation_token=step.operation_token AND o.epoch_id=step.epoch_id AND o.state='ADMITTED'
   JOIN stable_workbook_claims c ON c.operation_token=step.operation_token AND c.state='HELD'
     AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity
   WHERE step.grant_id=NEW.pause_grant_id AND step.paused_stamp IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'UAT C projection send grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_send_grant_revoke BEFORE UPDATE ON issue348_uat_c_projection_send_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.pause_grant_id IS NOT NEW.pause_grant_id
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT C projection send grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_send_grant_no_delete BEFORE DELETE ON issue348_uat_c_projection_send_grants
BEGIN SELECT RAISE(ABORT,'UAT C projection send grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_send_insert BEFORE INSERT ON issue348_uat_c_projection_sends
WHEN NEW.finished_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_c_projection_sends WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token
   OR grant_id=NEW.grant_id OR send_token=NEW.send_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_send_grants grant
   JOIN issue348_uat_c_projection_steps step ON step.grant_id=grant.pause_grant_id AND step.operation_token=NEW.operation_token
   JOIN issue348_uat_c_projection_grants pause ON pause.grant_id=step.grant_id AND pause.binding_sha256=grant.binding_sha256
     AND pause.worker_version=grant.worker_version AND pause.projection IN ('EXPENSE_RAW','DETAIL')
   JOIN issue348_uat_c_projection_roots adopt ON adopt.daily_token=step.daily_token AND adopt.epoch_id=step.epoch_id
     AND adopt.binding_sha256=grant.binding_sha256
   JOIN sync_jobs j ON j.job_id=adopt.job_id AND j.status='PROCESSING' AND j.lease_token=step.lease_token
     AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND j.serial_lease_generation=step.stage_index+2
   JOIN stable_recovery_epochs epoch ON epoch.epoch_id=step.epoch_id AND epoch.state='ARMED'
   JOIN stable_recovery_operations op ON op.operation_token=step.operation_token AND op.epoch_id=epoch.epoch_id AND op.state='ADMITTED'
   JOIN stable_workbook_claims c ON c.operation_token=op.operation_token AND c.spreadsheet_id=epoch.spreadsheet_id AND c.state='HELD'
     AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity
   WHERE grant.grant_id=NEW.grant_id AND grant.revoked_at IS NULL AND grant.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND pause.revoked_at IS NULL AND pause.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT C projection send invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_send_finish BEFORE UPDATE ON issue348_uat_c_projection_sends
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.grant_id IS NOT NEW.grant_id
 OR OLD.send_token IS NOT NEW.send_token OR OLD.started_at IS NOT NEW.started_at OR OLD.finished_at IS NOT NULL OR NEW.finished_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT C projection send retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_send_no_delete BEFORE DELETE ON issue348_uat_c_projection_sends
BEGIN SELECT RAISE(ABORT,'UAT C projection send retained'); END;
