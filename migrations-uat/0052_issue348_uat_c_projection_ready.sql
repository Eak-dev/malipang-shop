CREATE TABLE IF NOT EXISTS issue348_uat_c_projection_ready_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  proof_grant_id TEXT NOT NULL REFERENCES issue348_uat_c_projection_proofs(grant_id),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  recovery_stamp TEXT CHECK(recovery_stamp IS NULL OR length(recovery_stamp)=19)
);

CREATE TABLE IF NOT EXISTS issue348_uat_c_projection_ready_receipts (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_c_projection_proofs(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_c_projection_ready_grants(grant_id),
  preimage_sha256 TEXT NOT NULL CHECK(length(preimage_sha256)=64 AND preimage_sha256 NOT GLOB '*[^0-9a-f]*'),
  ready_stamp TEXT NOT NULL CHECK(length(ready_stamp)=19),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  verified_at TEXT CHECK(verified_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at AND verified_at>=started_at)),
  verified_grant_id TEXT REFERENCES issue348_uat_c_projection_ready_grants(grant_id),
  CHECK((verified_grant_id IS NULL)=(verified_at IS NULL))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_ready_grant_insert BEFORE INSERT ON issue348_uat_c_projection_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_c_projection_ready_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_proofs proof
   JOIN issue348_uat_c_projection_proof_grants approved ON approved.grant_id=proof.grant_id AND approved.binding_sha256=NEW.binding_sha256
   JOIN issue348_uat_c_projection_steps step ON step.operation_token=proof.operation_token AND step.released_at IS NULL
   JOIN stable_workbook_claims c ON c.operation_token=step.operation_token AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity
     AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='UAT_C_PROJECTION_PROOF_PENDING'
   LEFT JOIN issue348_uat_c_projection_ready_receipts r ON r.operation_token=step.operation_token AND r.verified_at IS NULL
   LEFT JOIN issue348_uat_c_projection_ready_grants initial ON initial.grant_id=r.grant_id AND initial.recovery_stamp IS NULL
   WHERE proof.grant_id=NEW.proof_grant_id AND ((NEW.recovery_stamp IS NULL AND r.operation_token IS NULL)
     OR (NEW.recovery_stamp=r.ready_stamp AND initial.proof_grant_id=proof.grant_id AND initial.binding_sha256=NEW.binding_sha256
       AND (initial.revoked_at IS NOT NULL OR initial.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')))))
BEGIN SELECT RAISE(ABORT,'UAT C projection Ready grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_ready_grant_revoke BEFORE UPDATE ON issue348_uat_c_projection_ready_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.proof_grant_id IS NOT NEW.proof_grant_id
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.expires_at IS NOT NEW.expires_at OR OLD.recovery_stamp IS NOT NEW.recovery_stamp
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT C projection Ready grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_ready_grant_no_delete BEFORE DELETE ON issue348_uat_c_projection_ready_grants
BEGIN SELECT RAISE(ABORT,'UAT C projection Ready grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_ready_insert BEFORE INSERT ON issue348_uat_c_projection_ready_receipts
WHEN NEW.verified_at IS NOT NULL OR NEW.verified_grant_id IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_c_projection_ready_receipts WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_ready_grants grant
   JOIN issue348_uat_c_projection_proofs proof ON proof.grant_id=grant.proof_grant_id AND proof.operation_token=NEW.operation_token
     AND proof.preimage_sha256=NEW.preimage_sha256
   JOIN issue348_uat_c_projection_steps step ON step.operation_token=proof.operation_token AND step.released_at IS NULL
   JOIN issue348_uat_c_projection_roots saved ON saved.daily_token=step.daily_token AND saved.epoch_id=step.epoch_id
     AND saved.binding_sha256=grant.binding_sha256 AND saved.source_revision=proof.source_revision
   JOIN stable_workbook_claims c ON c.operation_token=step.operation_token AND c.spreadsheet_id=saved.spreadsheet_id AND c.state='REVIEW'
     AND c.phase='OPERATION' AND c.review_reason='UAT_C_PROJECTION_PROOF_PENDING' AND c.notice_stamp=step.paused_stamp
   JOIN sync_jobs j ON j.job_id=saved.job_id AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW'
     AND j.serial_lease_generation=step.stage_index+2 AND j.lease_until IS NULL AND j.lease_token IS NULL
   WHERE grant.grant_id=NEW.grant_id AND grant.revoked_at IS NULL AND grant.recovery_stamp IS NULL AND NEW.ready_stamp<>step.paused_stamp
     AND substr(saved.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours') AND grant.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT C projection Ready intent invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_ready_verify BEFORE UPDATE ON issue348_uat_c_projection_ready_receipts
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.grant_id IS NOT NEW.grant_id
 OR OLD.preimage_sha256 IS NOT NEW.preimage_sha256 OR OLD.ready_stamp IS NOT NEW.ready_stamp OR OLD.started_at IS NOT NEW.started_at
 OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_ready_grants approved
   JOIN issue348_uat_c_projection_ready_grants initial ON initial.grant_id=OLD.grant_id AND initial.binding_sha256=approved.binding_sha256
     AND initial.proof_grant_id=approved.proof_grant_id AND initial.recovery_stamp IS NULL
   JOIN issue348_uat_c_projection_steps step ON step.operation_token=OLD.operation_token AND step.released_at IS NULL
   JOIN issue348_uat_c_projection_roots adopt ON adopt.daily_token=step.daily_token AND adopt.epoch_id=step.epoch_id
      AND adopt.binding_sha256=approved.binding_sha256
   JOIN stable_recovery_operations op ON op.operation_token=step.operation_token AND op.epoch_id=step.epoch_id AND op.state='VERIFIED'
   JOIN sync_jobs j ON j.job_id=adopt.job_id AND j.status='PENDING' AND j.last_error='STABLE_STAGE_CONTINUE'
     AND j.serial_lease_generation=step.stage_index+2 AND j.lease_until IS NULL AND j.lease_token IS NULL
   WHERE approved.grant_id=NEW.verified_grant_id AND approved.revoked_at IS NULL AND approved.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND (approved.grant_id=initial.grant_id OR approved.recovery_stamp=OLD.ready_stamp))
BEGIN SELECT RAISE(ABORT,'UAT C projection Ready receipt retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_ready_no_delete BEFORE DELETE ON issue348_uat_c_projection_ready_receipts
BEGIN SELECT RAISE(ABORT,'UAT C projection Ready receipt retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_step_release_verified BEFORE UPDATE OF released_at ON issue348_uat_c_projection_steps
WHEN OLD.released_at IS NOT NEW.released_at AND NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_ready_receipts r
  JOIN stable_recovery_operations o ON o.operation_token=r.operation_token AND o.epoch_id=NEW.epoch_id AND o.state='VERIFIED'
  WHERE r.operation_token=NEW.operation_token AND r.ready_stamp=NEW.ready_stamp AND r.verified_at IS NEW.released_at AND r.verified_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'UAT C projection release has no verified receipt'); END;
