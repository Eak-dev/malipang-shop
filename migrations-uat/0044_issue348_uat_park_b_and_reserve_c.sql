CREATE TABLE IF NOT EXISTS issue348_uat_parked_b_transfer_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  b_audit_id TEXT NOT NULL REFERENCES serial_pilot_reservation_snapshots(audit_id),
  successor_job_id TEXT NOT NULL,
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);

CREATE TABLE IF NOT EXISTS issue348_uat_parked_b_transfers (
  round_id TEXT PRIMARY KEY NOT NULL REFERENCES serial_pilot_rounds(round_id),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_parked_b_transfer_grants(grant_id),
  b_audit_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_reservation_snapshots(audit_id),
  c_audit_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_reservation_snapshots(audit_id),
  claim_token TEXT NOT NULL UNIQUE CHECK(length(claim_token)=36),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  transferred_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',transferred_at) IS transferred_at)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_parked_b_transfer_grant_insert BEFORE INSERT ON issue348_uat_parked_b_transfer_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_parked_b_transfer_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots b
   JOIN issue348_uat_binding_guard binding ON binding.singleton=1 AND binding.binding_sha256=NEW.binding_sha256
   JOIN serial_pilot_rounds round ON round.round_id=b.round_id AND round.state='OPEN' AND round.recovery_of IS NULL
   JOIN serial_pilot_round_items first ON first.round_id=b.round_id AND first.job_id=b.job_id AND first.ordinal=0
   JOIN serial_pilot_round_items next ON next.round_id=b.round_id AND next.job_id=NEW.successor_job_id AND next.ordinal=1
   JOIN admin_audit a ON a.id=b.audit_id AND a.action='ISSUE296_PAUSED_NOTICE_HANDOVER'
   JOIN stable_recovery_epochs eb ON eb.epoch_id=b.epoch_id AND eb.state='ARMED'
   JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='PENDING' AND j.attempt_count=0 AND j.serial_lease_generation=0
     AND j.serial_provenance_version=1 AND j.lease_token IS NULL AND j.lease_until IS NULL
   JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=json_extract(a.after_json,'$.token')
     AND c.state='HELD' AND c.phase='PILOT_RESERVED' AND c.notice_identity IS NULL AND c.notice_stamp IS NULL
   WHERE b.audit_id=NEW.b_audit_id AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=b.epoch_id))
BEGIN SELECT RAISE(ABORT,'UAT parked B transfer grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_parked_b_transfer_grant_revoke BEFORE UPDATE ON issue348_uat_parked_b_transfer_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.b_audit_id IS NOT NEW.b_audit_id
 OR OLD.successor_job_id IS NOT NEW.successor_job_id OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT parked B transfer grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_parked_b_transfer_grant_no_delete BEFORE DELETE ON issue348_uat_parked_b_transfer_grants
BEGIN SELECT RAISE(ABORT,'UAT parked B transfer grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_parked_b_transfer_insert BEFORE INSERT ON issue348_uat_parked_b_transfers
WHEN EXISTS(SELECT 1 FROM issue348_uat_parked_b_transfers WHERE rowid=NEW.rowid OR round_id=NEW.round_id OR grant_id=NEW.grant_id
   OR b_audit_id=NEW.b_audit_id OR c_audit_id=NEW.c_audit_id OR claim_token=NEW.claim_token)
 OR EXISTS(SELECT 1 FROM issue348_uat_c_reservations reserved WHERE reserved.round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_parked_b_transfer_grants permit
   JOIN serial_pilot_reservation_snapshots b ON b.audit_id=permit.b_audit_id AND b.round_id=NEW.round_id
   JOIN serial_pilot_reservation_snapshots c ON c.audit_id=NEW.c_audit_id AND c.round_id=b.round_id AND c.spreadsheet_id=b.spreadsheet_id
     AND c.job_id=permit.successor_job_id AND c.worker_version=permit.worker_version AND c.source_revision=b.source_revision
   JOIN admin_audit a ON a.id=c.audit_id AND a.action='ISSUE296_SERIAL_EXPENSE_HANDOVER'
     AND json_extract(a.before_json,'$.predecessorJobId')=b.job_id AND json_extract(a.before_json,'$.proof')=NEW.proof_sha256
     AND json_extract(a.after_json,'$.token')=NEW.claim_token
   JOIN sync_jobs predecessor ON predecessor.job_id=b.job_id AND predecessor.status='REVIEW' AND predecessor.last_error='SERIAL_PILOT_B_REVIEW'
     AND predecessor.serial_lease_generation=0 AND predecessor.attempt_count=0 AND predecessor.lease_token IS NULL AND predecessor.lease_until IS NULL
   JOIN stable_recovery_epochs eb ON eb.epoch_id=b.epoch_id AND eb.state='CLOSED'
   JOIN stable_recovery_epochs ec ON ec.epoch_id=c.epoch_id AND ec.state='ARMED' AND ec.spreadsheet_id=b.spreadsheet_id
   JOIN continuous_normal_recovery_admissions n ON n.epoch_id=ec.epoch_id AND n.spreadsheet_id=ec.spreadsheet_id
     AND n.expense_id=ec.target_key AND n.source_version=ec.target_version
   JOIN stable_workbook_claims claim ON claim.spreadsheet_id=b.spreadsheet_id AND claim.operation_token=NEW.claim_token
     AND claim.state='HELD' AND claim.phase='PILOT_RESERVED' AND claim.notice_stamp IS NULL AND claim.notice_identity IS NULL
   WHERE permit.grant_id=NEW.grant_id AND permit.b_audit_id=NEW.b_audit_id AND permit.revoked_at IS NULL
     AND permit.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations op WHERE op.epoch_id=b.epoch_id))
BEGIN SELECT RAISE(ABORT,'UAT parked B transfer invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_parked_b_transfer_no_update BEFORE UPDATE ON issue348_uat_parked_b_transfers
BEGIN SELECT RAISE(ABORT,'UAT parked B transfer retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_parked_b_transfer_no_delete BEFORE DELETE ON issue348_uat_parked_b_transfers
BEGIN SELECT RAISE(ABORT,'UAT parked B transfer retained'); END;
