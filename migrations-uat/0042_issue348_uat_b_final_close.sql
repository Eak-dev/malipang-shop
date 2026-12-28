CREATE TABLE IF NOT EXISTS issue348_uat_b_final_close_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  proof_grant_id TEXT NOT NULL REFERENCES issue348_uat_b_final_proofs(grant_id),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  recovery_stamp TEXT CHECK(recovery_stamp IS NULL OR length(recovery_stamp)=19)
);

CREATE TABLE IF NOT EXISTS issue348_uat_b_final_closes (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_b_final_proofs(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_b_final_close_grants(grant_id),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  ready_stamp TEXT NOT NULL CHECK(length(ready_stamp)=19),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  verified_at TEXT CHECK(verified_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at AND verified_at>=started_at)),
  verified_grant_id TEXT REFERENCES issue348_uat_b_final_close_grants(grant_id),
  CHECK((verified_grant_id IS NULL)=(verified_at IS NULL))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_close_grant_insert BEFORE INSERT ON issue348_uat_b_final_close_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_b_final_close_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_final_proofs proof
   JOIN issue348_uat_b_final_proof_grants authorized ON authorized.grant_id=proof.grant_id AND authorized.binding_sha256=NEW.binding_sha256
   JOIN issue348_uat_b_projection_steps step ON step.operation_token=proof.operation_token AND step.paused_stamp IS NOT NULL
   JOIN stable_workbook_claims c ON c.operation_token=step.operation_token AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity
     AND c.state='HELD' AND c.phase IS NULL
   LEFT JOIN issue348_uat_b_final_closes intent ON intent.operation_token=step.operation_token AND intent.verified_at IS NULL
   LEFT JOIN issue348_uat_b_final_close_grants initial ON initial.grant_id=intent.grant_id AND initial.recovery_stamp IS NULL
   WHERE proof.grant_id=NEW.proof_grant_id AND ((NEW.recovery_stamp IS NULL AND intent.operation_token IS NULL)
     OR (NEW.recovery_stamp=intent.ready_stamp AND initial.proof_grant_id=proof.grant_id AND initial.binding_sha256=NEW.binding_sha256
       AND (initial.revoked_at IS NOT NULL OR initial.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')))))
BEGIN SELECT RAISE(ABORT,'UAT B FINAL close grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_close_grant_revoke BEFORE UPDATE ON issue348_uat_b_final_close_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.proof_grant_id IS NOT NEW.proof_grant_id
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR OLD.recovery_stamp IS NOT NEW.recovery_stamp
BEGIN SELECT RAISE(ABORT,'UAT B FINAL close grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_close_grant_no_delete BEFORE DELETE ON issue348_uat_b_final_close_grants
BEGIN SELECT RAISE(ABORT,'UAT B FINAL close grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_close_insert BEFORE INSERT ON issue348_uat_b_final_closes
WHEN NEW.verified_at IS NOT NULL OR NEW.verified_grant_id IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_b_final_closes WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_final_close_grants authority
   JOIN issue348_uat_b_final_proofs p ON p.grant_id=authority.proof_grant_id AND p.operation_token=NEW.operation_token
     AND p.proof_sha256=NEW.proof_sha256
   JOIN issue348_uat_b_projection_steps step ON step.operation_token=p.operation_token AND step.paused_stamp IS NOT NULL
   JOIN issue348_uat_b_adoption_receipts adoption ON adoption.claim_token=step.daily_token AND adoption.epoch_id=step.epoch_id
   JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=adoption.audit_id AND saved.source_revision=p.source_revision
   JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=p.source_revision
   JOIN stable_workbook_claims c ON c.operation_token=step.operation_token AND c.spreadsheet_id=saved.spreadsheet_id
     AND c.state='HELD' AND c.phase IS NULL AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity
   JOIN sync_jobs j ON j.job_id=adoption.job_id AND j.status='PROCESSING' AND j.lease_token=step.lease_token
     AND j.serial_lease_generation=step.stage_index+2 AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE authority.grant_id=NEW.grant_id AND authority.revoked_at IS NULL AND authority.recovery_stamp IS NULL
     AND authority.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NEW.ready_stamp<>step.paused_stamp
     AND substr(saved.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours'))
BEGIN SELECT RAISE(ABORT,'UAT B FINAL close intent invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_close_verify BEFORE UPDATE ON issue348_uat_b_final_closes
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.grant_id IS NOT NEW.grant_id
 OR OLD.proof_sha256 IS NOT NEW.proof_sha256 OR OLD.ready_stamp IS NOT NEW.ready_stamp OR OLD.started_at IS NOT NEW.started_at
 OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_final_close_grants authority
   JOIN issue348_uat_b_final_close_grants initial ON initial.grant_id=OLD.grant_id AND initial.binding_sha256=authority.binding_sha256
     AND initial.proof_grant_id=authority.proof_grant_id AND initial.recovery_stamp IS NULL
   JOIN issue348_uat_b_projection_steps step ON step.operation_token=OLD.operation_token
   JOIN issue348_uat_b_adoption_receipts adoption ON adoption.claim_token=step.daily_token AND adoption.epoch_id=step.epoch_id
   JOIN stable_recovery_operations op ON op.operation_token=step.operation_token AND op.epoch_id=step.epoch_id AND op.state='VERIFIED'
   JOIN stable_recovery_epochs epoch ON epoch.epoch_id=op.epoch_id AND epoch.state='COMPLETE'
   JOIN sync_jobs j ON j.job_id=adoption.job_id AND j.status='COMPLETED' AND j.last_error IS NULL
     AND j.serial_lease_generation=step.stage_index+2 AND j.lease_token IS NULL AND j.lease_until IS NULL
   WHERE authority.grant_id=NEW.verified_grant_id AND authority.revoked_at IS NULL
     AND authority.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND (authority.grant_id=initial.grant_id OR authority.recovery_stamp=OLD.ready_stamp))
BEGIN SELECT RAISE(ABORT,'UAT B FINAL close receipt retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_final_close_no_delete BEFORE DELETE ON issue348_uat_b_final_closes
BEGIN SELECT RAISE(ABORT,'UAT B FINAL close receipt retained'); END;
