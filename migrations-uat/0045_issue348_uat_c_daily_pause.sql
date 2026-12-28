CREATE TABLE IF NOT EXISTS issue348_uat_c_daily_pause_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  c_audit_id TEXT NOT NULL REFERENCES serial_pilot_reservation_snapshots(audit_id),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);

CREATE TABLE IF NOT EXISTS issue348_uat_c_daily_pauses (
  round_id TEXT PRIMARY KEY NOT NULL REFERENCES serial_pilot_rounds(round_id),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_c_daily_pause_grants(grant_id),
  c_audit_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_reservation_snapshots(audit_id),
  operation_token TEXT NOT NULL UNIQUE CHECK(length(operation_token)=36),
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  paused_stamp TEXT CHECK(paused_stamp IS NULL OR length(paused_stamp)=19)
);

CREATE VIEW IF NOT EXISTS issue348_uat_c_admission_roots AS
SELECT c.audit_id,c.round_id,c.job_id,c.epoch_id,c.spreadsheet_id,c.transaction_date,c.source_revision,
       b.job_id AS predecessor_job_id,b.epoch_id AS predecessor_epoch_id,j.entity_key,j.trace_id,
       CASE WHEN verified.round_id IS NULL THEN 'PARKED' ELSE 'VERIFIED' END AS predecessor_kind,
       COALESCE(verified_grant.binding_sha256,parked_grant.binding_sha256) AS binding_sha256,
       edge.reason AS fingerprint,json_extract(edge.before_json,'$.stamp') AS notice_stamp,
       json_extract(edge.before_json,'$.identity') AS notice_identity,json_extract(edge.before_json,'$.style') AS notice_style,
       parked.claim_token AS inherited_claim
FROM serial_pilot_reservation_snapshots c
JOIN admin_audit edge ON edge.id=c.audit_id AND edge.action='ISSUE296_SERIAL_EXPENSE_HANDOVER'
  AND edge.entity_key=c.job_id AND json_extract(edge.after_json,'$.epoch')=c.epoch_id
  AND json_extract(edge.after_json,'$.roundId')=c.round_id AND json_extract(edge.after_json,'$.version')=c.worker_version
  AND json_extract(edge.before_json,'$.book')=c.spreadsheet_id
JOIN serial_pilot_reservation_snapshots b ON b.round_id=c.round_id AND b.spreadsheet_id=c.spreadsheet_id
  AND b.job_id=json_extract(edge.before_json,'$.predecessorJobId') AND b.source_revision=c.source_revision
JOIN serial_pilot_round_bindings round ON round.round_id=c.round_id AND round.spreadsheet_id=c.spreadsheet_id AND round.fingerprint=edge.reason
JOIN serial_pilot_round_items first ON first.round_id=b.round_id AND first.job_id=b.job_id AND first.ordinal=0
JOIN serial_pilot_round_items next ON next.round_id=c.round_id AND next.job_id=c.job_id AND next.ordinal=1
JOIN stable_recovery_epochs ce ON ce.epoch_id=c.epoch_id AND ce.spreadsheet_id=c.spreadsheet_id AND ce.target_type='EXPENSE' AND ce.target_version=1
JOIN continuous_normal_recovery_admissions admitted ON admitted.epoch_id=ce.epoch_id AND admitted.spreadsheet_id=ce.spreadsheet_id
  AND admitted.source_version=ce.target_version AND admitted.expense_id=ce.target_key
JOIN sync_jobs j ON j.job_id=c.job_id AND j.entity_type='EXPENSE' AND j.entity_version=1 AND j.entity_key=ce.target_key
JOIN sync_jobs predecessor ON predecessor.job_id=b.job_id AND predecessor.entity_type='EXPENSE' AND predecessor.entity_version=1
JOIN stable_recovery_epochs be ON be.epoch_id=b.epoch_id AND be.spreadsheet_id=b.spreadsheet_id AND be.target_key=predecessor.entity_key
  AND be.target_type=predecessor.entity_type AND be.target_version=predecessor.entity_version
LEFT JOIN issue348_uat_c_reservations verified ON verified.successor_audit_id=c.audit_id AND verified.successor_epoch_id=c.epoch_id
  AND verified.round_id=c.round_id
LEFT JOIN issue348_uat_c_reservation_grants verified_grant ON verified_grant.grant_id=verified.grant_id
  AND verified_grant.predecessor_job_id=b.job_id AND verified_grant.successor_job_id=c.job_id
LEFT JOIN issue348_uat_b_final_closes close_evidence ON close_evidence.operation_token=verified.b_close_token AND close_evidence.verified_at IS NOT NULL
  AND close_evidence.proof_sha256=json_extract(edge.before_json,'$.proof') AND close_evidence.ready_stamp=json_extract(edge.before_json,'$.stamp')
LEFT JOIN issue348_uat_parked_b_transfers parked ON parked.c_audit_id=c.audit_id AND parked.b_audit_id=b.audit_id AND parked.round_id=c.round_id
  AND parked.claim_token=json_extract(edge.after_json,'$.token') AND parked.proof_sha256=json_extract(edge.before_json,'$.proof')
LEFT JOIN issue348_uat_parked_b_transfer_grants parked_grant ON parked_grant.grant_id=parked.grant_id AND parked_grant.b_audit_id=b.audit_id
  AND parked_grant.successor_job_id=c.job_id
WHERE (verified.round_id IS NOT NULL AND parked.round_id IS NULL AND close_evidence.operation_token IS NOT NULL
  AND verified_grant.grant_id IS NOT NULL AND be.state='COMPLETE' AND predecessor.status='COMPLETED' AND predecessor.last_error IS NULL
  AND predecessor.lease_token IS NULL AND predecessor.lease_until IS NULL)
 OR (parked.round_id IS NOT NULL AND verified.round_id IS NULL AND parked_grant.grant_id IS NOT NULL
  AND be.state='CLOSED' AND predecessor.status='REVIEW' AND predecessor.last_error='SERIAL_PILOT_B_REVIEW'
  AND predecessor.attempt_count=0 AND predecessor.serial_lease_generation=0 AND predecessor.lease_token IS NULL AND predecessor.lease_until IS NULL);

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_pause_grant_insert BEFORE INSERT ON issue348_uat_c_daily_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_c_daily_pause_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_admission_roots c
   JOIN serial_pilot_rounds r ON r.round_id=c.round_id AND r.state='OPEN' AND r.recovery_of IS NULL
   JOIN stable_recovery_epochs e ON e.epoch_id=c.epoch_id AND e.state='ARMED'
   JOIN sync_jobs j ON j.job_id=c.job_id AND j.status='PENDING' AND j.attempt_count=0 AND j.serial_lease_generation=0
     AND j.serial_provenance_version=1 AND j.lease_token IS NULL AND j.lease_until IS NULL
   JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=c.binding_sha256
   WHERE c.audit_id=NEW.c_audit_id AND c.binding_sha256=NEW.binding_sha256)
BEGIN SELECT RAISE(ABORT,'UAT C initial DAILY grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_pause_grant_revoke BEFORE UPDATE ON issue348_uat_c_daily_pause_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.c_audit_id IS NOT NEW.c_audit_id
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT C initial DAILY grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_pause_grant_no_delete BEFORE DELETE ON issue348_uat_c_daily_pause_grants
BEGIN SELECT RAISE(ABORT,'UAT C initial DAILY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_pause_insert BEFORE INSERT ON issue348_uat_c_daily_pauses
WHEN NEW.paused_stamp IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_c_daily_pauses WHERE rowid=NEW.rowid OR round_id=NEW.round_id
 OR grant_id=NEW.grant_id OR c_audit_id=NEW.c_audit_id OR operation_token=NEW.operation_token OR lease_token=NEW.lease_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_pause_grants g JOIN issue348_uat_c_admission_roots c ON c.audit_id=g.c_audit_id
     AND c.binding_sha256=g.binding_sha256 AND c.round_id=NEW.round_id
   JOIN sync_jobs j ON j.job_id=c.job_id AND j.status='PENDING' AND j.attempt_count=0 AND j.serial_lease_generation=0
     AND j.serial_provenance_version=1 AND j.lease_token IS NULL AND j.lease_until IS NULL
   WHERE g.grant_id=NEW.grant_id AND g.c_audit_id=NEW.c_audit_id AND g.revoked_at IS NULL
     AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND (c.inherited_claim IS NULL OR c.inherited_claim=NEW.operation_token))
BEGIN SELECT RAISE(ABORT,'UAT C initial DAILY pause invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_pause_confirm BEFORE UPDATE ON issue348_uat_c_daily_pauses
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.round_id IS NOT NEW.round_id OR OLD.grant_id IS NOT NEW.grant_id OR OLD.c_audit_id IS NOT NEW.c_audit_id
 OR OLD.operation_token IS NOT NEW.operation_token OR OLD.lease_token IS NOT NEW.lease_token OR OLD.started_at IS NOT NEW.started_at
 OR OLD.paused_stamp IS NOT NULL OR NEW.paused_stamp IS NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_pause_grants g JOIN issue348_uat_c_admission_roots c ON c.audit_id=g.c_audit_id
     AND c.binding_sha256=g.binding_sha256 AND c.round_id=NEW.round_id
   JOIN sync_jobs j ON j.job_id=c.job_id AND j.status='PROCESSING' AND j.serial_lease_generation=1 AND j.lease_token=NEW.lease_token
     AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   JOIN stable_workbook_claims claim ON claim.spreadsheet_id=c.spreadsheet_id AND claim.operation_token=NEW.operation_token
     AND claim.state='HELD' AND claim.notice_identity=c.notice_identity AND claim.notice_stamp=NEW.paused_stamp
   JOIN stable_recovery_operations o ON o.operation_token=claim.operation_token AND o.epoch_id=c.epoch_id AND o.state='ADMITTED'
   WHERE g.grant_id=NEW.grant_id AND g.c_audit_id=NEW.c_audit_id AND g.revoked_at IS NULL
     AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT C initial DAILY pause retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_pause_no_delete BEFORE DELETE ON issue348_uat_c_daily_pauses
BEGIN SELECT RAISE(ABORT,'UAT C initial DAILY pause retained'); END;
