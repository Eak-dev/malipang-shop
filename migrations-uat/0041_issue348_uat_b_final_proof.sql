CREATE TABLE IF NOT EXISTS issue348_uat_b_final_proof_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  pause_grant_id TEXT NOT NULL REFERENCES issue348_uat_b_projection_steps(grant_id),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);

CREATE TABLE IF NOT EXISTS issue348_uat_b_final_proofs (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_b_projection_steps(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_b_final_proof_grants(grant_id),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  source_digest TEXT NOT NULL CHECK(length(source_digest)=64 AND source_digest NOT GLOB '*[^0-9a-f]*'),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  proved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',proved_at) IS proved_at)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_proof_grant_insert BEFORE INSERT ON issue348_uat_b_final_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_b_final_proof_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_projection_steps step JOIN issue348_uat_b_projection_grants pause ON pause.grant_id=step.grant_id
   AND pause.binding_sha256=NEW.binding_sha256 AND pause.projection='FINAL'
   JOIN stable_workbook_claims c ON c.operation_token=step.operation_token AND c.state='HELD'
     AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity
   JOIN stable_recovery_operations o ON o.operation_token=step.operation_token AND o.epoch_id=step.epoch_id AND o.state='ADMITTED'
   WHERE step.grant_id=NEW.pause_grant_id AND step.paused_stamp IS NOT NULL AND step.released_at IS NULL)
BEGIN SELECT RAISE(ABORT,'UAT B FINAL grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_proof_grant_revoke BEFORE UPDATE ON issue348_uat_b_final_proof_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.pause_grant_id IS NOT NEW.pause_grant_id
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT B FINAL grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_proof_grant_no_delete BEFORE DELETE ON issue348_uat_b_final_proof_grants
BEGIN SELECT RAISE(ABORT,'UAT B FINAL grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_proof_insert BEFORE INSERT ON issue348_uat_b_final_proofs
WHEN EXISTS(SELECT 1 FROM issue348_uat_b_final_proofs WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_final_proof_grants approval
   JOIN issue348_uat_b_projection_steps step ON step.grant_id=approval.pause_grant_id AND step.operation_token=NEW.operation_token
     AND step.paused_stamp IS NOT NULL AND step.released_at IS NULL
   JOIN issue348_uat_b_projection_grants pause ON pause.grant_id=step.grant_id AND pause.binding_sha256=approval.binding_sha256
     AND pause.projection='FINAL'
   JOIN issue348_uat_b_adoption_receipts adopt ON adopt.claim_token=step.daily_token AND adopt.epoch_id=step.epoch_id
   JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=adopt.audit_id AND saved.round_id=adopt.round_id
     AND saved.job_id=adopt.job_id AND saved.source_revision=NEW.source_revision
   JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=NEW.source_revision
   JOIN sync_jobs j ON j.job_id=adopt.job_id AND j.status='PROCESSING' AND j.lease_token=step.lease_token
     AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND j.serial_lease_generation=step.stage_index+2
   JOIN stable_workbook_claims c ON c.operation_token=step.operation_token AND c.spreadsheet_id=saved.spreadsheet_id
     AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity AND c.state='HELD' AND c.phase IS NULL
   JOIN stable_recovery_operations o ON o.operation_token=c.operation_token AND o.epoch_id=step.epoch_id AND o.state='ADMITTED'
   JOIN stable_projection_writes w ON w.operation_token=step.daily_token AND w.spreadsheet_id=saved.spreadsheet_id
     AND w.entity_id=j.entity_key AND w.entity_type='EXPENSE' AND w.source_version=j.entity_version AND w.projection='DAILY'
     AND w.state='VERIFIED' AND w.source_digest=NEW.source_digest
   WHERE approval.grant_id=NEW.grant_id AND approval.revoked_at IS NULL AND approval.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND step.stage_index=1+(SELECT count(*) FROM expense_document_items i WHERE i.expense_id=j.entity_key)
     AND step.stage_index=(SELECT count(*) FROM issue348_uat_b_projection_steps p
       JOIN issue348_uat_b_projection_ready_receipts r ON r.operation_token=p.operation_token
         AND r.ready_stamp=p.ready_stamp AND r.verified_at=p.released_at
       JOIN stable_recovery_operations previous ON previous.operation_token=p.operation_token AND previous.epoch_id=step.epoch_id
         AND previous.state='VERIFIED'
       WHERE p.daily_token=step.daily_token AND p.stage_index<step.stage_index AND p.released_at IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'UAT B FINAL proof invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_proof_no_update BEFORE UPDATE ON issue348_uat_b_final_proofs
BEGIN SELECT RAISE(ABORT,'UAT B FINAL proof retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_proof_no_delete BEFORE DELETE ON issue348_uat_b_final_proofs
BEGIN SELECT RAISE(ABORT,'UAT B FINAL proof retained'); END;
