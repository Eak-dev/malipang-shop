CREATE TABLE IF NOT EXISTS issue348_uat_canary_final_closes (
  operation_token TEXT PRIMARY KEY REFERENCES issue348_uat_canary_final_proofs(operation_token),
  final_proof_sha256 TEXT NOT NULL CHECK(length(final_proof_sha256)=64 AND final_proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  style_sha256 TEXT NOT NULL CHECK(length(style_sha256)=64 AND style_sha256 NOT GLOB '*[^0-9a-f]*'),
  ready_stamp TEXT NOT NULL CHECK(length(ready_stamp)=19),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  verified_at TEXT CHECK(verified_at IS NULL OR
    (strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at AND verified_at>=created_at))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_final_close_insert BEFORE INSERT ON issue348_uat_canary_final_closes
WHEN NEW.verified_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_final_closes x
  WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_projection_pauses p
   JOIN issue348_uat_canary_final_proofs f ON f.operation_token=p.operation_token AND f.source_revision=p.source_revision
     AND f.proof_sha256=NEW.final_proof_sha256
   JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.state='ARMED'
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='ADMITTED'
   JOIN stable_workbook_claims w ON w.spreadsheet_id=e.spreadsheet_id AND w.operation_token=o.operation_token AND w.state='HELD'
     AND w.notice_stamp=p.notice_stamp AND w.notice_identity=p.notice_identity
   JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key
     AND j.entity_version=e.target_version AND j.entity_version=1 AND j.attempt_count=4 AND j.status='PROCESSING'
     AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE p.operation_token=NEW.operation_token AND p.projection='FINAL' AND p.notice_stamp<>NEW.ready_stamp
     AND NEW.created_at>=f.verified_at)
BEGIN SELECT RAISE(ABORT,'UAT canary FINAL close invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_final_close_verify BEFORE UPDATE ON issue348_uat_canary_final_closes
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token
 OR OLD.final_proof_sha256 IS NOT NEW.final_proof_sha256 OR OLD.style_sha256 IS NOT NEW.style_sha256
 OR OLD.ready_stamp IS NOT NEW.ready_stamp OR OLD.created_at IS NOT NEW.created_at
 OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_projection_pauses p
   JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.state='COMPLETE'
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='VERIFIED'
   JOIN stable_workbook_claims w ON w.spreadsheet_id=e.spreadsheet_id AND w.operation_token=p.operation_token AND w.state='HELD'
     AND w.notice_stamp=p.notice_stamp AND w.notice_identity=p.notice_identity
   JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key
     AND j.entity_version=e.target_version AND j.entity_version=1 AND j.status='COMPLETED'
     AND j.last_error IS NULL AND j.lease_token IS NULL AND j.lease_until IS NULL
   WHERE p.operation_token=NEW.operation_token AND p.projection='FINAL')
BEGIN SELECT RAISE(ABORT,'UAT canary FINAL close transition invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_final_close_no_delete BEFORE DELETE ON issue348_uat_canary_final_closes
BEGIN SELECT RAISE(ABORT,'UAT canary FINAL close retained'); END;
