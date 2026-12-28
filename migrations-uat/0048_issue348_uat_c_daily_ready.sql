CREATE TABLE IF NOT EXISTS issue348_uat_c_daily_ready_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  proof_grant_id TEXT NOT NULL REFERENCES issue348_uat_c_daily_proofs(grant_id),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  recovery_stamp TEXT CHECK(recovery_stamp IS NULL OR length(recovery_stamp)=19)
);

CREATE TABLE IF NOT EXISTS issue348_uat_c_daily_ready_receipts (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_c_daily_proofs(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_c_daily_ready_grants(grant_id),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  ready_stamp TEXT NOT NULL CHECK(length(ready_stamp)=19),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  verified_at TEXT CHECK(verified_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at AND verified_at>=started_at)),
  verified_grant_id TEXT REFERENCES issue348_uat_c_daily_ready_grants(grant_id),
  CHECK((verified_grant_id IS NULL)=(verified_at IS NULL))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_ready_grant_insert BEFORE INSERT ON issue348_uat_c_daily_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_c_daily_ready_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_proofs proof
   JOIN issue348_uat_c_daily_proof_grants approved ON approved.grant_id=proof.grant_id AND approved.binding_sha256=NEW.binding_sha256
   JOIN issue348_uat_c_daily_pauses pause ON pause.operation_token=proof.operation_token AND pause.paused_stamp IS NOT NULL
   JOIN issue348_uat_c_admission_roots c ON c.audit_id=pause.c_audit_id AND c.round_id=pause.round_id AND c.binding_sha256=approved.binding_sha256
   JOIN stable_workbook_claims w ON w.operation_token=pause.operation_token AND w.spreadsheet_id=c.spreadsheet_id
     AND w.state='REVIEW' AND w.phase='OPERATION' AND w.review_reason='UAT_C_DAILY_PROOF_PENDING'
   LEFT JOIN issue348_uat_c_daily_ready_receipts r ON r.operation_token=proof.operation_token AND r.verified_at IS NULL
   LEFT JOIN issue348_uat_c_daily_ready_grants initial ON initial.grant_id=r.grant_id AND initial.recovery_stamp IS NULL
   WHERE proof.grant_id=NEW.proof_grant_id AND ((NEW.recovery_stamp IS NULL AND r.operation_token IS NULL)
     OR (NEW.recovery_stamp=r.ready_stamp AND initial.proof_grant_id=proof.grant_id AND initial.binding_sha256=NEW.binding_sha256
       AND (initial.revoked_at IS NOT NULL OR initial.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')))))
BEGIN SELECT RAISE(ABORT,'UAT C DAILY Ready grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_ready_grant_revoke BEFORE UPDATE ON issue348_uat_c_daily_ready_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.proof_grant_id IS NOT NEW.proof_grant_id
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR OLD.recovery_stamp IS NOT NEW.recovery_stamp
BEGIN SELECT RAISE(ABORT,'UAT C DAILY Ready grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_ready_grant_no_delete BEFORE DELETE ON issue348_uat_c_daily_ready_grants
BEGIN SELECT RAISE(ABORT,'UAT C DAILY Ready grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_ready_insert BEFORE INSERT ON issue348_uat_c_daily_ready_receipts
WHEN NEW.verified_at IS NOT NULL OR NEW.verified_grant_id IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_c_daily_ready_receipts WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_ready_grants permit
   JOIN issue348_uat_c_daily_proofs proof ON proof.grant_id=permit.proof_grant_id AND proof.operation_token=NEW.operation_token
     AND proof.proof_sha256=NEW.proof_sha256
   JOIN issue348_uat_c_daily_pauses pause ON pause.operation_token=proof.operation_token AND pause.paused_stamp IS NOT NULL
   JOIN issue348_uat_c_admission_roots c ON c.audit_id=pause.c_audit_id AND c.round_id=pause.round_id AND c.binding_sha256=permit.binding_sha256
     AND c.source_revision=proof.source_revision
   JOIN stable_workbook_claims w ON w.spreadsheet_id=c.spreadsheet_id AND w.operation_token=pause.operation_token
     AND w.state='REVIEW' AND w.phase='OPERATION' AND w.review_reason='UAT_C_DAILY_PROOF_PENDING'
     AND w.notice_stamp=pause.paused_stamp AND w.notice_identity=c.notice_identity
   JOIN sync_jobs j ON j.job_id=c.job_id AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.serial_lease_generation=1
     AND j.lease_until IS NULL AND j.lease_token IS NULL
   WHERE permit.grant_id=NEW.grant_id AND permit.revoked_at IS NULL AND permit.recovery_stamp IS NULL
     AND NEW.ready_stamp<>pause.paused_stamp AND substr(c.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours')
     AND permit.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT C DAILY Ready intent invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_ready_verify BEFORE UPDATE ON issue348_uat_c_daily_ready_receipts
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.grant_id IS NOT NEW.grant_id
 OR OLD.proof_sha256 IS NOT NEW.proof_sha256 OR OLD.ready_stamp IS NOT NEW.ready_stamp OR OLD.started_at IS NOT NEW.started_at
 OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_ready_grants approved
   JOIN issue348_uat_c_daily_ready_grants initial ON initial.grant_id=OLD.grant_id AND initial.binding_sha256=approved.binding_sha256
     AND initial.proof_grant_id=approved.proof_grant_id AND initial.recovery_stamp IS NULL
   JOIN issue348_uat_c_daily_pauses pause ON pause.operation_token=OLD.operation_token
   JOIN issue348_uat_c_admission_roots c ON c.audit_id=pause.c_audit_id AND c.round_id=pause.round_id AND c.binding_sha256=approved.binding_sha256
   JOIN stable_recovery_operations op ON op.operation_token=pause.operation_token AND op.epoch_id=c.epoch_id AND op.state='VERIFIED'
   JOIN sync_jobs j ON j.job_id=c.job_id AND j.status='PENDING' AND j.last_error='STABLE_STAGE_CONTINUE'
     AND j.serial_lease_generation=1 AND j.lease_until IS NULL AND j.lease_token IS NULL
   WHERE approved.grant_id=NEW.verified_grant_id AND approved.revoked_at IS NULL AND approved.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND (approved.grant_id=initial.grant_id OR approved.recovery_stamp=OLD.ready_stamp))
BEGIN SELECT RAISE(ABORT,'UAT C DAILY Ready receipt retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_ready_no_delete BEFORE DELETE ON issue348_uat_c_daily_ready_receipts
BEGIN SELECT RAISE(ABORT,'UAT C DAILY Ready receipt retained'); END;
