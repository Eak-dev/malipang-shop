CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_grants (
  final_operation TEXT NOT NULL REFERENCES issue348_uat_canary_final_closes(operation_token),
  duplicate_epoch_id TEXT NOT NULL REFERENCES stable_recovery_epochs(epoch_id),
  phase TEXT NOT NULL CHECK(phase IN ('EXECUTE','ARM')),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36 AND length(replace(worker_version,'-',''))=32
    AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'
    AND substr(worker_version,9,1)='-' AND substr(worker_version,14,1)='-'
    AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  PRIMARY KEY(final_operation,duplicate_epoch_id,phase,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_grant_insert BEFORE INSERT ON issue348_uat_canary_undo_grants
WHEN NEW.revoked_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_grants g
  WHERE g.rowid=NEW.rowid OR (g.final_operation=NEW.final_operation AND g.duplicate_epoch_id=NEW.duplicate_epoch_id
    AND g.phase=NEW.phase AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_final_closes f
   JOIN issue348_uat_canary_projection_pauses p ON p.operation_token=f.operation_token AND p.projection='FINAL'
   JOIN issue348_uat_canary_projection_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id AND g.projection=p.projection
     AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256 AND g.binding_sha256=NEW.binding_sha256
   JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type='EXPENSE' AND j.entity_version=1 AND j.status='COMPLETED'
   JOIN continuous_canary_operator c ON c.expense_id=j.entity_key AND c.trace_id=j.trace_id AND c.duplicate_epoch_id=NEW.duplicate_epoch_id
   JOIN stable_recovery_epochs e ON e.epoch_id=c.duplicate_epoch_id AND e.spreadsheet_id=c.spreadsheet_id
     AND e.target_type=j.entity_type AND e.target_key=j.entity_key AND e.target_version=1 AND e.state='COMPLETE'
   WHERE f.operation_token=NEW.final_operation AND f.verified_at IS NOT NULL
     AND c.state=CASE NEW.phase WHEN 'EXECUTE' THEN 'DUPLICATE_VERIFIED' ELSE 'UNDONE' END
     AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=e.epoch_id))
BEGIN SELECT RAISE(ABORT,'UAT canary Undo grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_grant_revoke BEFORE UPDATE ON issue348_uat_canary_undo_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.final_operation IS NOT NEW.final_operation OR OLD.duplicate_epoch_id IS NOT NEW.duplicate_epoch_id
 OR OLD.phase IS NOT NEW.phase OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256
 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary Undo grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_grant_no_delete BEFORE DELETE ON issue348_uat_canary_undo_grants
BEGIN SELECT RAISE(ABORT,'UAT canary Undo grant retained'); END;

CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_receipts (
  final_operation TEXT NOT NULL PRIMARY KEY REFERENCES issue348_uat_canary_final_closes(operation_token),
  duplicate_epoch_id TEXT NOT NULL REFERENCES stable_recovery_epochs(epoch_id),
  undo_job_id TEXT NOT NULL UNIQUE REFERENCES sync_jobs(job_id),
  audit_id TEXT NOT NULL UNIQUE REFERENCES expense_audit_log(audit_id),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  undone_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',undone_at) IS undone_at),
  undo_epoch_id TEXT UNIQUE REFERENCES stable_recovery_epochs(epoch_id),
  armed_at TEXT CHECK(armed_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',armed_at) IS armed_at),
  CHECK((undo_epoch_id IS NULL)=(armed_at IS NULL))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_receipt_insert BEFORE INSERT ON issue348_uat_canary_undo_receipts
WHEN NEW.undo_epoch_id IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_receipts q
  WHERE q.rowid=NEW.rowid OR q.final_operation=NEW.final_operation OR q.undo_job_id=NEW.undo_job_id OR q.audit_id=NEW.audit_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_final_closes f
   JOIN issue348_uat_canary_projection_pauses p ON p.operation_token=f.operation_token AND p.projection='FINAL'
   JOIN sync_jobs confirmed ON confirmed.job_id=p.job_id AND confirmed.entity_type='EXPENSE' AND confirmed.entity_version=1
     AND confirmed.status='COMPLETED'
   JOIN continuous_canary_operator c ON c.expense_id=confirmed.entity_key AND c.trace_id=confirmed.trace_id
     AND c.state='UNDONE' AND c.duplicate_epoch_id=NEW.duplicate_epoch_id
   JOIN expense_events s ON s.expense_id=c.expense_id AND s.status='CANCELLED' AND s.version=2 AND s.trace_id=c.trace_id
   JOIN expense_audit_log a ON a.audit_id=NEW.audit_id AND a.expense_id=s.expense_id AND a.action='UNDO' AND a.created_at=s.updated_at
   JOIN sync_jobs j ON j.job_id=NEW.undo_job_id AND j.entity_key=s.expense_id AND j.trace_id=s.trace_id
     AND j.entity_type='EXPENSE' AND j.entity_version=2 AND j.status='PENDING' AND j.attempt_count=0
     AND j.lease_token IS NULL AND j.lease_until IS NULL
   JOIN stable_source_revision r ON r.singleton=1 AND r.revision=NEW.source_revision AND r.revision>p.source_revision
   WHERE f.operation_token=NEW.final_operation AND f.verified_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo receipt invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_receipt_arm BEFORE UPDATE ON issue348_uat_canary_undo_receipts
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.final_operation IS NOT NEW.final_operation OR OLD.duplicate_epoch_id IS NOT NEW.duplicate_epoch_id
 OR OLD.undo_job_id IS NOT NEW.undo_job_id OR OLD.audit_id IS NOT NEW.audit_id OR OLD.source_revision IS NOT NEW.source_revision
 OR OLD.undone_at IS NOT NEW.undone_at OR OLD.undo_epoch_id IS NOT NULL OR NEW.undo_epoch_id IS NULL OR NEW.armed_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e
   JOIN sync_jobs j ON j.job_id=OLD.undo_job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key
     AND j.entity_version=e.target_version AND j.status='PENDING' AND j.attempt_count=0 AND j.lease_token IS NULL AND j.lease_until IS NULL
   JOIN continuous_canary_operator c ON c.expense_id=j.entity_key AND c.trace_id=j.trace_id AND c.spreadsheet_id=e.spreadsheet_id
     AND c.state='ARMED_UNDO' AND c.duplicate_epoch_id=OLD.duplicate_epoch_id
   JOIN stable_source_revision r ON r.singleton=1 AND r.revision=OLD.source_revision
   WHERE e.epoch_id=NEW.undo_epoch_id AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_version=2
     AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=e.epoch_id))
BEGIN SELECT RAISE(ABORT,'UAT canary Undo receipt retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_receipt_no_delete BEFORE DELETE ON issue348_uat_canary_undo_receipts
BEGIN SELECT RAISE(ABORT,'UAT canary Undo receipt retained'); END;
