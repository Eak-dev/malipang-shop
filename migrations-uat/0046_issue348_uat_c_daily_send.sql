CREATE TABLE IF NOT EXISTS issue348_uat_c_daily_send_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  pause_grant_id TEXT NOT NULL REFERENCES issue348_uat_c_daily_pauses(grant_id),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);

CREATE TABLE IF NOT EXISTS issue348_uat_c_daily_sends (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_c_daily_pauses(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_c_daily_send_grants(grant_id),
  send_token TEXT NOT NULL UNIQUE CHECK(length(send_token)=36),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  accepted_at TEXT CHECK(accepted_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',accepted_at) IS accepted_at AND accepted_at>=started_at)),
  finished_at TEXT CHECK(finished_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',finished_at) IS finished_at AND finished_at>=started_at)),
  CHECK(accepted_at IS NULL OR finished_at IS NULL OR finished_at>=accepted_at)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_send_grant_insert BEFORE INSERT ON issue348_uat_c_daily_send_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_c_daily_send_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_pauses pause
   JOIN issue348_uat_c_daily_pause_grants g ON g.grant_id=pause.grant_id AND g.binding_sha256=NEW.binding_sha256
     AND g.worker_version=NEW.worker_version AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   JOIN issue348_uat_c_admission_roots c ON c.audit_id=pause.c_audit_id AND c.round_id=pause.round_id AND c.binding_sha256=g.binding_sha256
   JOIN stable_workbook_claims w ON w.spreadsheet_id=c.spreadsheet_id AND w.operation_token=pause.operation_token
     AND w.state='HELD' AND w.phase='PILOT_ADOPTED' AND w.notice_stamp=pause.paused_stamp AND w.notice_identity=c.notice_identity
   WHERE pause.grant_id=NEW.pause_grant_id AND pause.paused_stamp IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'UAT C DAILY send grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_send_grant_revoke BEFORE UPDATE ON issue348_uat_c_daily_send_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.pause_grant_id IS NOT NEW.pause_grant_id
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT C DAILY send grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_send_grant_no_delete BEFORE DELETE ON issue348_uat_c_daily_send_grants
BEGIN SELECT RAISE(ABORT,'UAT C DAILY send grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_send_insert BEFORE INSERT ON issue348_uat_c_daily_sends
WHEN NEW.accepted_at IS NOT NULL OR NEW.finished_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_c_daily_sends WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token
   OR grant_id=NEW.grant_id OR send_token=NEW.send_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_send_grants send
   JOIN issue348_uat_c_daily_pauses pause ON pause.grant_id=send.pause_grant_id AND pause.operation_token=NEW.operation_token
     AND pause.paused_stamp IS NOT NULL
   JOIN issue348_uat_c_daily_pause_grants g ON g.grant_id=pause.grant_id AND g.binding_sha256=send.binding_sha256
     AND g.worker_version=send.worker_version AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   JOIN issue348_uat_c_admission_roots c ON c.audit_id=pause.c_audit_id AND c.round_id=pause.round_id AND c.binding_sha256=g.binding_sha256
   JOIN stable_workbook_claims w ON w.spreadsheet_id=c.spreadsheet_id AND w.operation_token=pause.operation_token
     AND w.state='HELD' AND w.phase='PILOT_ADOPTED' AND w.notice_stamp=pause.paused_stamp AND w.notice_identity=c.notice_identity
   JOIN sync_jobs j ON j.job_id=c.job_id AND j.status='PROCESSING' AND j.lease_token=pause.lease_token
     AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND j.serial_lease_generation=1
   JOIN stable_recovery_operations o ON o.operation_token=pause.operation_token AND o.epoch_id=c.epoch_id AND o.state='ADMITTED'
   WHERE send.grant_id=NEW.grant_id AND send.revoked_at IS NULL AND send.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND substr(c.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours'))
BEGIN SELECT RAISE(ABORT,'UAT C DAILY send intent invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_send_mark BEFORE UPDATE ON issue348_uat_c_daily_sends
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.grant_id IS NOT NEW.grant_id
 OR OLD.send_token IS NOT NEW.send_token OR OLD.started_at IS NOT NEW.started_at OR OLD.finished_at IS NOT NULL
 OR NOT ((OLD.accepted_at IS NEW.accepted_at AND NEW.finished_at IS NOT NULL)
   OR (OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL AND NEW.finished_at IS NULL
     AND EXISTS(SELECT 1 FROM stable_projection_writes WHERE operation_token=OLD.operation_token
       AND projection='DAILY' AND entity_type='EXPENSE' AND state='IN_FLIGHT')))
BEGIN SELECT RAISE(ABORT,'UAT C DAILY send retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_send_no_delete BEFORE DELETE ON issue348_uat_c_daily_sends
BEGIN SELECT RAISE(ABORT,'UAT C DAILY send retained'); END;
