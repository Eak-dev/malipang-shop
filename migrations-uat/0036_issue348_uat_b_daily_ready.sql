CREATE TABLE IF NOT EXISTS issue348_uat_b_daily_ready_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  proof_grant_id TEXT NOT NULL REFERENCES issue348_uat_b_daily_proofs(grant_id),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  recovery_ready_stamp TEXT CHECK(recovery_ready_stamp IS NULL OR length(recovery_ready_stamp)=19)
);

CREATE TABLE IF NOT EXISTS issue348_uat_b_daily_ready_receipts (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_b_daily_proofs(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_b_daily_ready_grants(grant_id),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  style_sha256 TEXT NOT NULL CHECK(length(style_sha256)=64 AND style_sha256 NOT GLOB '*[^0-9a-f]*'),
  ready_stamp TEXT NOT NULL CHECK(length(ready_stamp)=19),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  verified_at TEXT CHECK(verified_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at AND verified_at>=started_at)),
  verified_grant_id TEXT REFERENCES issue348_uat_b_daily_ready_grants(grant_id),
  CHECK((verified_at IS NULL)=(verified_grant_id IS NULL))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_ready_grant_insert BEFORE INSERT ON issue348_uat_b_daily_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_b_daily_ready_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_daily_proof_grants g JOIN issue348_uat_b_daily_proofs p ON p.grant_id=g.grant_id
   JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=g.binding_sha256
   WHERE g.grant_id=NEW.proof_grant_id AND g.binding_sha256=NEW.binding_sha256)
 OR (NEW.recovery_ready_stamp IS NOT NULL AND NOT EXISTS(SELECT 1 FROM issue348_uat_b_daily_ready_receipts ready
   JOIN issue348_uat_b_daily_ready_grants g ON g.grant_id=ready.grant_id AND g.binding_sha256=NEW.binding_sha256
   WHERE g.proof_grant_id=NEW.proof_grant_id AND g.recovery_ready_stamp IS NULL
     AND ready.verified_at IS NULL AND ready.ready_stamp=NEW.recovery_ready_stamp
     AND (g.revoked_at IS NOT NULL OR g.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
BEGIN SELECT RAISE(ABORT,'UAT B DAILY Ready grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_ready_grant_revoke BEFORE UPDATE ON issue348_uat_b_daily_ready_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.proof_grant_id IS NOT NEW.proof_grant_id
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.recovery_ready_stamp IS NOT NEW.recovery_ready_stamp
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT B DAILY Ready grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_ready_grant_no_delete BEFORE DELETE ON issue348_uat_b_daily_ready_grants
BEGIN SELECT RAISE(ABORT,'UAT B DAILY Ready grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_ready_insert BEFORE INSERT ON issue348_uat_b_daily_ready_receipts
WHEN NEW.verified_at IS NOT NULL OR NEW.verified_grant_id IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_b_daily_ready_receipts WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_daily_ready_grants ready
   JOIN issue348_uat_b_daily_proofs p ON p.grant_id=ready.proof_grant_id AND p.operation_token=NEW.operation_token AND p.proof_sha256=NEW.proof_sha256
   JOIN issue348_uat_b_daily_proof_grants proof ON proof.grant_id=p.grant_id
   JOIN issue348_uat_b_daily_send_grants send ON send.grant_id=proof.send_grant_id
   JOIN issue348_uat_b_adoption_receipts adoption ON adoption.grant_id=send.adoption_grant_id AND adoption.claim_token=p.operation_token
   JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=adoption.audit_id AND saved.source_revision=p.source_revision
   JOIN admin_audit audit ON audit.id=saved.audit_id AND json_extract(audit.before_json,'$.style')=NEW.style_sha256
   JOIN stable_workbook_claims c ON c.operation_token=p.operation_token AND c.spreadsheet_id=saved.spreadsheet_id
     AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason='UAT_B_DAILY_PROOF_PENDING'
   JOIN sync_jobs j ON j.job_id=adoption.job_id AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW'
     AND j.serial_lease_generation=adoption.lease_generation AND j.lease_until IS NULL AND j.lease_token IS NULL
   WHERE ready.grant_id=NEW.grant_id AND ready.recovery_ready_stamp IS NULL AND ready.revoked_at IS NULL
     AND NEW.ready_stamp<>c.notice_stamp AND send.transaction_month=strftime('%Y-%m','now','+7 hours')
     AND ready.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT B DAILY Ready intent invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_ready_verify BEFORE UPDATE ON issue348_uat_b_daily_ready_receipts
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.grant_id IS NOT NEW.grant_id
 OR OLD.proof_sha256 IS NOT NEW.proof_sha256 OR OLD.style_sha256 IS NOT NEW.style_sha256 OR OLD.ready_stamp IS NOT NEW.ready_stamp
 OR OLD.started_at IS NOT NEW.started_at OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_daily_ready_grants settled JOIN issue348_uat_b_daily_ready_grants initial ON initial.grant_id=OLD.grant_id
   JOIN issue348_uat_b_daily_proof_grants proof ON proof.grant_id=initial.proof_grant_id
   JOIN issue348_uat_b_daily_send_grants send ON send.grant_id=proof.send_grant_id
   JOIN issue348_uat_b_adoption_receipts adoption ON adoption.grant_id=send.adoption_grant_id AND adoption.claim_token=OLD.operation_token
   JOIN stable_recovery_operations o ON o.epoch_id=adoption.epoch_id AND o.operation_token=adoption.claim_token AND o.state='VERIFIED'
   JOIN sync_jobs j ON j.job_id=adoption.job_id AND j.status='PENDING' AND j.last_error='STABLE_STAGE_CONTINUE'
     AND j.serial_lease_generation=adoption.lease_generation AND j.lease_token IS NULL AND j.lease_until IS NULL
   WHERE settled.grant_id=NEW.verified_grant_id AND settled.proof_grant_id=initial.proof_grant_id
     AND settled.binding_sha256=initial.binding_sha256 AND settled.revoked_at IS NULL
     AND settled.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND ((settled.grant_id=initial.grant_id AND settled.recovery_ready_stamp IS NULL) OR settled.recovery_ready_stamp=OLD.ready_stamp))
BEGIN SELECT RAISE(ABORT,'UAT B DAILY Ready receipt retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_daily_ready_no_delete BEFORE DELETE ON issue348_uat_b_daily_ready_receipts
BEGIN SELECT RAISE(ABORT,'UAT B DAILY Ready receipt retained'); END;
