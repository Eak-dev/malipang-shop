-- Install after the isolated B adoption schema.
CREATE TABLE IF NOT EXISTS issue348_uat_b_daily_send_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  adoption_grant_id TEXT NOT NULL REFERENCES issue348_uat_b_adoption_receipts(grant_id),
  transaction_month TEXT NOT NULL CHECK(length(transaction_month)=7),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_send_grant_insert BEFORE INSERT ON issue348_uat_b_daily_send_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM issue348_uat_b_daily_send_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
  OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_adoption_receipts p
    JOIN issue348_uat_b_adoption_grants g ON g.grant_id=p.grant_id AND g.binding_sha256=NEW.binding_sha256
    JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=g.binding_sha256
    JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=p.audit_id AND saved.worker_version=p.worker_version
    WHERE p.grant_id=NEW.adoption_grant_id AND p.worker_version=NEW.worker_version AND g.revoked_at IS NULL
      AND substr(saved.transaction_date,1,7)=NEW.transaction_month
      AND NEW.transaction_month=strftime('%Y-%m','now','+7 hours'))
BEGIN SELECT RAISE(ABORT,'UAT B DAILY send grant invalid'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_send_grant_revoke BEFORE UPDATE ON issue348_uat_b_daily_send_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.adoption_grant_id IS NOT NEW.adoption_grant_id
  OR OLD.transaction_month IS NOT NEW.transaction_month OR OLD.worker_version IS NOT NEW.worker_version
  OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
  OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT B DAILY send grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_send_grant_no_delete BEFORE DELETE ON issue348_uat_b_daily_send_grants
BEGIN SELECT RAISE(ABORT,'UAT B DAILY send grant retained'); END;

CREATE TABLE IF NOT EXISTS issue348_uat_b_daily_sends (
  operation_token TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_b_daily_send_grants(grant_id),
  send_token TEXT NOT NULL UNIQUE CHECK(length(send_token)=36),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  accepted_at TEXT CHECK(accepted_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',accepted_at) IS accepted_at AND accepted_at>=started_at),
  finished_at TEXT CHECK(finished_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',finished_at) IS finished_at
    AND finished_at>=started_at AND (accepted_at IS NULL OR finished_at>=accepted_at)))
);
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_send_insert BEFORE INSERT ON issue348_uat_b_daily_sends
WHEN NEW.accepted_at IS NOT NULL OR NEW.finished_at IS NOT NULL
  OR EXISTS(SELECT 1 FROM issue348_uat_b_daily_sends WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR grant_id=NEW.grant_id OR send_token=NEW.send_token)
  OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_daily_send_grants g
    JOIN issue348_uat_b_adoption_receipts p ON p.grant_id=g.adoption_grant_id AND p.worker_version=g.worker_version
    JOIN stable_workbook_claims c ON c.operation_token=p.claim_token AND c.state='HELD' AND c.phase='PILOT_ADOPTED'
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.status='PROCESSING' AND j.lease_token=p.lease_token
      AND j.serial_lease_generation=p.lease_generation AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE g.grant_id=NEW.grant_id AND p.claim_token=NEW.operation_token AND g.revoked_at IS NULL
      AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.transaction_month=strftime('%Y-%m','now','+7 hours'))
BEGIN SELECT RAISE(ABORT,'UAT B DAILY send intent invalid'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_send_accept BEFORE UPDATE ON issue348_uat_b_daily_sends
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.grant_id IS NOT NEW.grant_id
  OR OLD.send_token IS NOT NEW.send_token OR OLD.started_at IS NOT NEW.started_at OR OLD.finished_at IS NOT NULL
  OR NOT ((NEW.finished_at IS NOT NULL AND OLD.accepted_at IS NEW.accepted_at)
    OR (NEW.finished_at IS NULL AND OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL
      AND EXISTS(SELECT 1 FROM issue348_uat_b_daily_send_grants g
    JOIN issue348_uat_b_adoption_receipts p ON p.grant_id=g.adoption_grant_id AND p.claim_token=NEW.operation_token
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.status='PROCESSING' AND j.lease_token=p.lease_token
      AND j.serial_lease_generation=p.lease_generation AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    JOIN stable_projection_writes w ON w.operation_token=p.claim_token AND w.entity_id=j.entity_key
      AND w.entity_type='EXPENSE' AND w.projection='DAILY' AND w.source_version=1 AND w.state='IN_FLIGHT'
    JOIN continuous_daily_write_evidence d ON d.operation_token=w.operation_token AND d.spreadsheet_id=w.spreadsheet_id
      AND d.entity_id=w.entity_id AND d.sheet_id=w.sheet_id AND d.sheet_name=w.sheet_name
      AND d.source_version=w.source_version AND d.source_digest=w.source_digest
    WHERE g.grant_id=NEW.grant_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
BEGIN SELECT RAISE(ABORT,'UAT B DAILY send acceptance invalid'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_send_no_delete BEFORE DELETE ON issue348_uat_b_daily_sends
BEGIN SELECT RAISE(ABORT,'UAT B DAILY send retained'); END;
