CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_final_proof_grants (
  operation_token TEXT NOT NULL REFERENCES issue348_uat_canary_undo_ledger_pauses(operation_token),
  worker_version TEXT NOT NULL,
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  PRIMARY KEY(operation_token,worker_version,isolation_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_final_proofs (
  operation_token TEXT NOT NULL PRIMARY KEY,
  worker_version TEXT NOT NULL,
  isolation_sha256 TEXT NOT NULL,
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at),
  FOREIGN KEY(operation_token,worker_version,isolation_sha256)
    REFERENCES issue348_uat_canary_undo_final_proof_grants(operation_token,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_final_pause_grant_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_pause_grants
WHEN NEW.projection='FINAL' AND NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pauses p
  JOIN issue348_uat_canary_undo_ledger_releases release ON release.operation_token=p.operation_token AND release.verified_at IS NOT NULL
  JOIN issue348_uat_canary_undo_ledger_release_grants g ON g.operation_token=release.operation_token
    AND g.worker_version=release.worker_version AND g.isolation_sha256=release.isolation_sha256
  JOIN stable_recovery_operations o ON o.operation_token=p.operation_token AND o.epoch_id=p.undo_epoch_id AND o.state='VERIFIED'
  WHERE p.undo_epoch_id=NEW.undo_epoch_id AND p.projection='DETAIL' AND p.worker_version=NEW.worker_version
    AND p.prepared_at IS NOT NULL AND g.binding_sha256=NEW.binding_sha256)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo FINAL pause grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_final_proof_grant_insert BEFORE INSERT ON issue348_uat_canary_undo_final_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_final_proof_grants g
  WHERE g.rowid=NEW.rowid OR (g.operation_token=NEW.operation_token AND g.worker_version=NEW.worker_version
    AND g.isolation_sha256=NEW.isolation_sha256))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pauses p
   JOIN issue348_uat_canary_undo_ledger_pause_grants g ON g.undo_epoch_id=p.undo_epoch_id AND g.projection=p.projection
     AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
   WHERE p.operation_token=NEW.operation_token AND p.worker_version=NEW.worker_version AND p.projection='FINAL'
     AND p.prepared_at IS NOT NULL AND g.binding_sha256=NEW.binding_sha256)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo FINAL proof grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_final_proof_grant_revoke BEFORE UPDATE ON issue348_uat_canary_undo_final_proof_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary Undo FINAL proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_final_proof_grant_no_delete BEFORE DELETE ON issue348_uat_canary_undo_final_proof_grants
BEGIN SELECT RAISE(ABORT,'UAT canary Undo FINAL proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_final_proof_insert BEFORE INSERT ON issue348_uat_canary_undo_final_proofs
WHEN EXISTS(SELECT 1 FROM issue348_uat_canary_undo_final_proofs proof
  WHERE proof.rowid=NEW.rowid OR proof.operation_token=NEW.operation_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_final_proof_grants g
   JOIN issue348_uat_canary_undo_ledger_pauses p ON p.operation_token=g.operation_token AND p.worker_version=g.worker_version
     AND p.projection='FINAL' AND p.prepared_at IS NOT NULL
   JOIN issue348_uat_canary_undo_receipts r ON r.undo_epoch_id=p.undo_epoch_id AND r.source_revision=NEW.source_revision
   JOIN stable_source_revision source ON source.singleton=1 AND source.revision=r.source_revision
   JOIN stable_recovery_epochs epoch ON epoch.epoch_id=r.undo_epoch_id AND epoch.state='ARMED' AND epoch.target_version=2
   JOIN stable_recovery_operations o ON o.operation_token=p.operation_token AND o.epoch_id=epoch.epoch_id AND o.state='ADMITTED'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=epoch.spreadsheet_id AND c.operation_token=o.operation_token AND c.state='HELD'
     AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
   JOIN sync_jobs j ON j.job_id=r.undo_job_id AND j.entity_key=epoch.target_key AND j.entity_type=epoch.target_type
     AND j.entity_version=epoch.target_version AND j.status='PROCESSING' AND j.attempt_count=4
     AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE g.operation_token=NEW.operation_token AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT canary Undo FINAL proof invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_final_proof_no_update BEFORE UPDATE ON issue348_uat_canary_undo_final_proofs
BEGIN SELECT RAISE(ABORT,'UAT canary Undo FINAL proof retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_final_proof_no_delete BEFORE DELETE ON issue348_uat_canary_undo_final_proofs
BEGIN SELECT RAISE(ABORT,'UAT canary Undo FINAL proof retained'); END;
