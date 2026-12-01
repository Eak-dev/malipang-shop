CREATE TABLE IF NOT EXISTS issue348_uat_c_reservation_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  round_id TEXT NOT NULL REFERENCES serial_pilot_rounds(round_id),
  predecessor_job_id TEXT NOT NULL,
  successor_job_id TEXT NOT NULL CHECK(successor_job_id<>predecessor_job_id),
  b_close_token TEXT NOT NULL REFERENCES issue348_uat_b_final_closes(operation_token),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);

CREATE TABLE IF NOT EXISTS issue348_uat_c_reservations (
  round_id TEXT PRIMARY KEY NOT NULL REFERENCES serial_pilot_rounds(round_id),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_c_reservation_grants(grant_id),
  successor_audit_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_reservation_snapshots(audit_id),
  successor_epoch_id TEXT NOT NULL UNIQUE REFERENCES stable_recovery_epochs(epoch_id),
  b_close_token TEXT NOT NULL UNIQUE REFERENCES issue348_uat_b_final_closes(operation_token),
  reserved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',reserved_at) IS reserved_at)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_reservation_grant_insert BEFORE INSERT ON issue348_uat_c_reservation_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_c_reservation_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_final_closes c
   JOIN issue348_uat_b_final_close_grants close_authority ON close_authority.grant_id=c.grant_id AND close_authority.binding_sha256=NEW.binding_sha256
   JOIN issue348_uat_b_projection_steps step ON step.operation_token=c.operation_token
   JOIN issue348_uat_b_adoption_receipts b ON b.claim_token=step.daily_token AND b.epoch_id=step.epoch_id
     AND b.round_id=NEW.round_id AND b.job_id=NEW.predecessor_job_id
   JOIN serial_pilot_rounds round ON round.round_id=b.round_id AND round.state='OPEN' AND round.recovery_of IS NULL
   JOIN serial_pilot_round_items first ON first.round_id=b.round_id AND first.job_id=b.job_id AND first.ordinal=0
   JOIN serial_pilot_round_items next ON next.round_id=first.round_id AND next.job_id=NEW.successor_job_id AND next.ordinal=1
   JOIN stable_recovery_epochs epoch ON epoch.epoch_id=b.epoch_id AND epoch.state='COMPLETE'
   JOIN sync_jobs job ON job.job_id=b.job_id AND job.status='COMPLETED' AND job.lease_token IS NULL AND job.lease_until IS NULL
   JOIN sync_jobs successor ON successor.job_id=next.job_id AND successor.status='PENDING' AND successor.attempt_count=0
     AND successor.serial_provenance_version=1 AND successor.serial_lease_generation=0 AND successor.lease_token IS NULL AND successor.lease_until IS NULL
   WHERE c.operation_token=NEW.b_close_token AND c.verified_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'UAT C reservation grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_reservation_grant_revoke BEFORE UPDATE ON issue348_uat_c_reservation_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.round_id IS NOT NEW.round_id
 OR OLD.predecessor_job_id IS NOT NEW.predecessor_job_id OR OLD.successor_job_id IS NOT NEW.successor_job_id
 OR OLD.b_close_token IS NOT NEW.b_close_token OR OLD.binding_sha256 IS NOT NEW.binding_sha256
 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT C reservation grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_reservation_grant_no_delete BEFORE DELETE ON issue348_uat_c_reservation_grants
BEGIN SELECT RAISE(ABORT,'UAT C reservation grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_reservation_insert BEFORE INSERT ON issue348_uat_c_reservations
WHEN EXISTS(SELECT 1 FROM issue348_uat_c_reservations WHERE rowid=NEW.rowid OR round_id=NEW.round_id OR grant_id=NEW.grant_id
   OR successor_audit_id=NEW.successor_audit_id OR successor_epoch_id=NEW.successor_epoch_id OR b_close_token=NEW.b_close_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_reservation_grants approved
   JOIN issue348_uat_b_final_closes c ON c.operation_token=approved.b_close_token AND c.verified_at IS NOT NULL
   JOIN issue348_uat_b_projection_steps step ON step.operation_token=c.operation_token
   JOIN issue348_uat_b_adoption_receipts b ON b.claim_token=step.daily_token AND b.epoch_id=step.epoch_id
     AND b.round_id=approved.round_id AND b.job_id=approved.predecessor_job_id
   JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=NEW.successor_audit_id
     AND saved.round_id=b.round_id AND saved.job_id=approved.successor_job_id AND saved.epoch_id=NEW.successor_epoch_id
     AND saved.worker_version=approved.worker_version
   JOIN admin_audit a ON a.id=saved.audit_id AND a.action='ISSUE296_SERIAL_EXPENSE_HANDOVER'
     AND json_extract(a.before_json,'$.predecessorJobId')=b.job_id AND json_extract(a.before_json,'$.proof')=c.proof_sha256
     AND json_extract(a.after_json,'$.epoch')=saved.epoch_id AND json_extract(a.after_json,'$.version')=approved.worker_version
   JOIN stable_recovery_epochs e ON e.epoch_id=saved.epoch_id AND e.spreadsheet_id=saved.spreadsheet_id AND e.state='ARMED'
   JOIN continuous_normal_recovery_admissions admission ON admission.epoch_id=e.epoch_id AND admission.spreadsheet_id=e.spreadsheet_id
     AND admission.expense_id=e.target_key AND admission.source_version=e.target_version
   WHERE approved.grant_id=NEW.grant_id AND approved.round_id=NEW.round_id AND approved.b_close_token=NEW.b_close_token
     AND approved.revoked_at IS NULL AND approved.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT C reservation invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_reservation_no_update BEFORE UPDATE ON issue348_uat_c_reservations
BEGIN SELECT RAISE(ABORT,'UAT C reservation retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_reservation_no_delete BEFORE DELETE ON issue348_uat_c_reservations
BEGIN SELECT RAISE(ABORT,'UAT C reservation retained'); END;
