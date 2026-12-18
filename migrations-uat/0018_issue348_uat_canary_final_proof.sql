CREATE TABLE IF NOT EXISTS issue348_uat_canary_final_proofs (
  operation_token TEXT PRIMARY KEY REFERENCES issue348_uat_canary_projection_pauses(operation_token),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  source_revision INTEGER NOT NULL CHECK(typeof(source_revision)='integer' AND source_revision>=0),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_final_proof_insert BEFORE INSERT ON issue348_uat_canary_final_proofs
WHEN EXISTS(SELECT 1 FROM issue348_uat_canary_final_proofs f WHERE f.rowid=NEW.rowid OR f.operation_token=NEW.operation_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_projection_pauses p
   JOIN issue348_uat_canary_projection_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id AND g.projection=p.projection
     AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
   JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_version=1
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='ADMITTED'
   JOIN stable_workbook_claims w ON w.spreadsheet_id=e.spreadsheet_id AND w.operation_token=o.operation_token AND w.state='HELD'
     AND w.notice_stamp=p.notice_stamp AND w.notice_identity=p.notice_identity
   JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
     AND j.status='PROCESSING' AND j.attempt_count=4 AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   JOIN stable_source_revision v ON v.singleton=1 AND v.revision=p.source_revision AND v.revision=NEW.source_revision
   WHERE p.operation_token=NEW.operation_token AND p.projection='FINAL' AND p.prepared_at IS NOT NULL AND NEW.verified_at>=p.prepared_at
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT canary final proof invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_final_proof_no_update BEFORE UPDATE ON issue348_uat_canary_final_proofs
BEGIN SELECT RAISE(ABORT,'UAT canary final proof retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_final_proof_no_delete BEFORE DELETE ON issue348_uat_canary_final_proofs
BEGIN SELECT RAISE(ABORT,'UAT canary final proof retained'); END;
