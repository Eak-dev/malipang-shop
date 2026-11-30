CREATE TABLE IF NOT EXISTS issue348_uat_c_daily_proof_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  send_grant_id TEXT NOT NULL REFERENCES issue348_uat_c_daily_sends(grant_id),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);

CREATE TABLE IF NOT EXISTS issue348_uat_c_daily_proofs (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_c_daily_sends(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_c_daily_proof_grants(grant_id),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  proved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',proved_at) IS proved_at)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_proof_grant_insert BEFORE INSERT ON issue348_uat_c_daily_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_c_daily_proof_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_sends sent
   JOIN issue348_uat_c_daily_send_grants approved ON approved.grant_id=sent.grant_id AND approved.binding_sha256=NEW.binding_sha256
   JOIN issue348_uat_c_daily_pauses pause ON pause.operation_token=sent.operation_token AND pause.grant_id=approved.pause_grant_id
     AND pause.paused_stamp IS NOT NULL
   JOIN issue348_uat_c_admission_roots c ON c.audit_id=pause.c_audit_id AND c.round_id=pause.round_id AND c.binding_sha256=approved.binding_sha256
   JOIN stable_workbook_claims w ON w.operation_token=pause.operation_token AND w.spreadsheet_id=c.spreadsheet_id
     AND w.state IN ('HELD','REVIEW') AND w.notice_stamp=pause.paused_stamp AND w.notice_identity=c.notice_identity
   WHERE sent.grant_id=NEW.send_grant_id)
BEGIN SELECT RAISE(ABORT,'UAT C DAILY proof grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_proof_grant_revoke BEFORE UPDATE ON issue348_uat_c_daily_proof_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.send_grant_id IS NOT NEW.send_grant_id
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT C DAILY proof grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_proof_grant_no_delete BEFORE DELETE ON issue348_uat_c_daily_proof_grants
BEGIN SELECT RAISE(ABORT,'UAT C DAILY proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_proof_insert BEFORE INSERT ON issue348_uat_c_daily_proofs
WHEN EXISTS(SELECT 1 FROM issue348_uat_c_daily_proofs WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_proof_grants approved
   JOIN issue348_uat_c_daily_sends sent ON sent.grant_id=approved.send_grant_id AND sent.operation_token=NEW.operation_token
   JOIN issue348_uat_c_daily_pauses pause ON pause.operation_token=sent.operation_token
   JOIN issue348_uat_c_admission_roots c ON c.audit_id=pause.c_audit_id AND c.round_id=pause.round_id AND c.binding_sha256=approved.binding_sha256
     AND c.source_revision=NEW.source_revision
   JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=NEW.source_revision
   JOIN stable_workbook_claims w ON w.operation_token=pause.operation_token AND w.spreadsheet_id=c.spreadsheet_id
     AND w.state='REVIEW' AND w.phase='OPERATION' AND w.review_reason='UAT_C_DAILY_PROOF_PENDING'
     AND w.notice_stamp=pause.paused_stamp AND w.notice_identity=c.notice_identity
   JOIN sync_jobs j ON j.job_id=c.job_id AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.serial_lease_generation=1
     AND j.lease_token IS NULL AND j.lease_until IS NULL
   JOIN stable_projection_writes p ON p.operation_token=pause.operation_token AND p.spreadsheet_id=c.spreadsheet_id
     AND p.projection='DAILY' AND p.entity_type='EXPENSE' AND p.entity_id=c.entity_key AND p.source_version=1 AND p.state='VERIFIED'
   JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type
     AND i.entity_id=p.entity_id AND i.projection=p.projection AND i.source_version=p.source_version AND i.source_digest=p.source_digest
     AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name
   WHERE approved.grant_id=NEW.grant_id AND approved.revoked_at IS NULL AND approved.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT C DAILY proof invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_proof_no_update BEFORE UPDATE ON issue348_uat_c_daily_proofs
BEGIN SELECT RAISE(ABORT,'UAT C DAILY proof retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_daily_proof_no_delete BEFORE DELETE ON issue348_uat_c_daily_proofs
BEGIN SELECT RAISE(ABORT,'UAT C DAILY proof retained'); END;
