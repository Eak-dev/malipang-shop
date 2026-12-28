-- Separate approval for adopting the exact reserved B. This never authorizes
-- an expense POST or notice release.
CREATE TABLE IF NOT EXISTS issue348_uat_b_adoption_grants (
    grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
    round_id TEXT NOT NULL REFERENCES issue348_uat_round_identity(round_id),
    job_id TEXT NOT NULL REFERENCES sync_jobs(job_id),
    audit_id TEXT NOT NULL REFERENCES admin_audit(id),
    claim_token TEXT NOT NULL CHECK(length(claim_token)=36),
    worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
    notice_sheet_id INTEGER NOT NULL CHECK(notice_sheet_id BETWEEN 0 AND 2147483647),
    binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
    revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_adoption_grant_insert BEFORE INSERT ON issue348_uat_b_adoption_grants
WHEN NEW.revoked_at IS NOT NULL OR strftime('%Y-%m-%dT%H:%M:%fZ','now')>=NEW.expires_at
 OR EXISTS(SELECT 1 FROM issue348_uat_b_adoption_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_reservation_snapshots saved
   JOIN admin_audit a ON a.id=saved.audit_id AND a.action='ISSUE296_PAUSED_NOTICE_HANDOVER'
     AND a.entity_key=saved.job_id AND json_extract(a.after_json,'$.token')=NEW.claim_token
   JOIN serial_pilot_rounds r ON r.round_id=saved.round_id AND r.state='OPEN' AND r.recovery_of IS NULL
   JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.job_id=saved.job_id AND i.ordinal=0
   JOIN serial_pilot_round_bindings p ON p.round_id=r.round_id AND p.fingerprint=a.reason AND p.spreadsheet_id=saved.spreadsheet_id
   JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=p.spreadsheet_id AND cut.state='ACTIVE' AND cut.legacy_sheet_id=NEW.notice_sheet_id
   JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=NEW.claim_token
     AND c.state='HELD' AND c.phase='PILOT_RESERVED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
   JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=NEW.binding_sha256
   WHERE saved.audit_id=NEW.audit_id AND saved.round_id=NEW.round_id AND saved.job_id=NEW.job_id
     AND saved.worker_version=NEW.worker_version
     AND json_extract(json_extract(a.before_json,'$.identity'),'$[0]')=NEW.notice_sheet_id)
BEGIN SELECT RAISE(ABORT,'UAT B adoption grant invalid'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_adoption_grant_revoke BEFORE UPDATE ON issue348_uat_b_adoption_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.round_id IS NOT NEW.round_id OR OLD.job_id IS NOT NEW.job_id
 OR OLD.audit_id IS NOT NEW.audit_id OR OLD.claim_token IS NOT NEW.claim_token OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.notice_sheet_id IS NOT NEW.notice_sheet_id OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT B adoption grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_adoption_grant_no_delete BEFORE DELETE ON issue348_uat_b_adoption_grants
BEGIN SELECT RAISE(ABORT,'UAT B adoption grant retained'); END;

CREATE TABLE IF NOT EXISTS issue348_uat_b_adoption_receipts (
    grant_id TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_b_adoption_grants(grant_id),
    round_id TEXT NOT NULL REFERENCES issue348_uat_round_identity(round_id),
    job_id TEXT NOT NULL REFERENCES sync_jobs(job_id),
    audit_id TEXT NOT NULL UNIQUE REFERENCES admin_audit(id),
    claim_token TEXT NOT NULL UNIQUE,
    epoch_id TEXT NOT NULL UNIQUE REFERENCES stable_recovery_epochs(epoch_id),
    worker_version TEXT NOT NULL,
    lease_token TEXT NOT NULL CHECK(length(lease_token)=36),
    lease_generation INTEGER NOT NULL CHECK(lease_generation=1),
    pacing_admitted_ms INTEGER NOT NULL CHECK(pacing_admitted_ms>0),
    adopted_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',adopted_at) IS adopted_at),
    UNIQUE(round_id,job_id)
);
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_adoption_receipt_insert BEFORE INSERT ON issue348_uat_b_adoption_receipts
WHEN EXISTS(SELECT 1 FROM issue348_uat_b_adoption_receipts WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id
  OR audit_id=NEW.audit_id OR claim_token=NEW.claim_token OR epoch_id=NEW.epoch_id OR (round_id=NEW.round_id AND job_id=NEW.job_id))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_adoption_grants g
   JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=g.audit_id AND saved.round_id=g.round_id
     AND saved.job_id=g.job_id AND saved.epoch_id=NEW.epoch_id AND saved.worker_version=g.worker_version
   JOIN admin_audit a ON a.id=saved.audit_id AND a.action='ISSUE296_PAUSED_NOTICE_HANDOVER'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=saved.spreadsheet_id AND c.operation_token=g.claim_token
     AND c.phase='PILOT_ADOPTED' AND c.state='HELD'
     AND c.notice_identity=json_extract(a.before_json,'$.identity') AND c.notice_stamp=json_extract(a.before_json,'$.stamp')
   JOIN stable_recovery_operations o ON o.epoch_id=saved.epoch_id AND o.operation_token=c.operation_token AND o.state='ADMITTED'
   JOIN stable_sheet_pacing p ON p.spreadsheet_id=c.spreadsheet_id AND p.last_admission_ms=NEW.pacing_admitted_ms
   JOIN sync_jobs j ON j.job_id=saved.job_id AND j.status='PROCESSING' AND j.attempt_count=1 AND j.serial_provenance_version=1
     AND j.lease_token=NEW.lease_token AND j.serial_lease_generation=NEW.lease_generation
     AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE g.grant_id=NEW.grant_id AND g.round_id=NEW.round_id AND g.job_id=NEW.job_id AND g.audit_id=NEW.audit_id
     AND g.claim_token=NEW.claim_token AND g.worker_version=NEW.worker_version
     AND g.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at)
BEGIN SELECT RAISE(ABORT,'UAT B adoption receipt invalid'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_adoption_receipt_no_update BEFORE UPDATE ON issue348_uat_b_adoption_receipts
BEGIN SELECT RAISE(ABORT,'UAT B adoption receipt retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_adoption_receipt_no_delete BEFORE DELETE ON issue348_uat_b_adoption_receipts
BEGIN SELECT RAISE(ABORT,'UAT B adoption receipt retained'); END;
