CREATE TABLE IF NOT EXISTS issue348_uat_b_daily_proof_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  send_grant_id TEXT NOT NULL REFERENCES issue348_uat_b_daily_sends(grant_id),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_proof_grant_insert BEFORE INSERT ON issue348_uat_b_daily_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM issue348_uat_b_daily_proof_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
  OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_daily_sends sent
    JOIN issue348_uat_b_daily_send_grants g ON g.grant_id=sent.grant_id AND g.binding_sha256=NEW.binding_sha256
    JOIN issue348_uat_b_adoption_receipts a ON a.grant_id=g.adoption_grant_id AND a.claim_token=sent.operation_token
    JOIN issue348_uat_binding_guard binding ON binding.singleton=1 AND binding.binding_sha256=g.binding_sha256
    JOIN stable_projection_writes w ON w.operation_token=sent.operation_token AND w.projection='DAILY' AND w.source_version=1
    JOIN continuous_daily_write_evidence e ON e.operation_token=w.operation_token AND e.spreadsheet_id=w.spreadsheet_id
      AND e.entity_id=w.entity_id AND e.sheet_id=w.sheet_id AND e.sheet_name=w.sheet_name AND e.source_digest=w.source_digest
      AND e.source_version=w.source_version
    WHERE sent.grant_id=NEW.send_grant_id AND w.state='IN_FLIGHT')
BEGIN SELECT RAISE(ABORT,'UAT B DAILY proof grant invalid'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_proof_grant_revoke BEFORE UPDATE ON issue348_uat_b_daily_proof_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.send_grant_id IS NOT NEW.send_grant_id
  OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
  OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT B DAILY proof grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_proof_grant_no_delete BEFORE DELETE ON issue348_uat_b_daily_proof_grants
BEGIN SELECT RAISE(ABORT,'UAT B DAILY proof grant retained'); END;

CREATE TABLE IF NOT EXISTS issue348_uat_b_daily_proofs (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_b_daily_sends(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_b_daily_proof_grants(grant_id),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
);
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_proof_insert BEFORE INSERT ON issue348_uat_b_daily_proofs
WHEN EXISTS(SELECT 1 FROM issue348_uat_b_daily_proofs WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR grant_id=NEW.grant_id)
  OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_daily_proof_grants grant
    JOIN issue348_uat_b_daily_sends s ON s.grant_id=grant.send_grant_id AND s.operation_token=NEW.operation_token
    JOIN issue348_uat_b_daily_send_grants g ON g.grant_id=s.grant_id AND g.binding_sha256=grant.binding_sha256
    JOIN issue348_uat_b_adoption_receipts a ON a.grant_id=g.adoption_grant_id AND a.claim_token=s.operation_token
    JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=a.audit_id AND saved.job_id=a.job_id
      AND a.lease_generation=1 AND saved.source_revision=NEW.source_revision
    JOIN stable_source_revision v ON v.singleton=1 AND v.revision=saved.source_revision
    JOIN stable_workbook_claims c ON c.operation_token=s.operation_token AND c.spreadsheet_id=saved.spreadsheet_id
      AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='UAT_B_DAILY_PROOF_PENDING'
    JOIN stable_recovery_operations o ON o.operation_token=c.operation_token AND o.epoch_id=a.epoch_id AND o.state='ADMITTED'
    JOIN sync_jobs j ON j.job_id=a.job_id AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW'
      AND j.serial_lease_generation=a.lease_generation AND j.lease_token IS NULL AND j.lease_until IS NULL
    JOIN stable_projection_writes w ON w.operation_token=o.operation_token AND w.spreadsheet_id=c.spreadsheet_id
      AND w.entity_id=j.entity_key AND w.entity_type='EXPENSE' AND w.projection='DAILY' AND w.source_version=1 AND w.state='VERIFIED'
    JOIN stable_expense_projection_preimages p ON p.spreadsheet_id=w.spreadsheet_id AND p.entity_type=w.entity_type
      AND p.entity_id=w.entity_id AND p.projection=w.projection AND p.sheet_id=w.sheet_id AND p.sheet_name=w.sheet_name
      AND p.source_version=w.source_version AND p.source_digest=w.source_digest
    WHERE grant.grant_id=NEW.grant_id AND grant.revoked_at IS NULL AND grant.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT B DAILY proof invalid'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_proof_no_update BEFORE UPDATE ON issue348_uat_b_daily_proofs
BEGIN SELECT RAISE(ABORT,'UAT B DAILY proof retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_proof_no_delete BEFORE DELETE ON issue348_uat_b_daily_proofs
BEGIN SELECT RAISE(ABORT,'UAT B DAILY proof retained'); END;
