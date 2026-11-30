CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_ledger_pause_grants (
  undo_epoch_id TEXT NOT NULL REFERENCES issue348_uat_canary_undo_receipts(undo_epoch_id),
  projection TEXT NOT NULL CHECK(projection IN ('EXPENSE_RAW','DETAIL','FINAL')),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36 AND length(replace(worker_version,'-',''))=32
    AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'
    AND substr(worker_version,9,1)='-' AND substr(worker_version,14,1)='-'
    AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  PRIMARY KEY(undo_epoch_id,projection,worker_version,isolation_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_ledger_pauses (
  undo_epoch_id TEXT NOT NULL REFERENCES issue348_uat_canary_undo_receipts(undo_epoch_id),
  projection TEXT NOT NULL CHECK(projection IN ('EXPENSE_RAW','DETAIL','FINAL')),
  worker_version TEXT NOT NULL,
  isolation_sha256 TEXT NOT NULL,
  operation_token TEXT NOT NULL UNIQUE,
  lease_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  prepared_at TEXT CHECK(prepared_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at),
  notice_stamp TEXT,
  notice_identity TEXT,
  FOREIGN KEY(undo_epoch_id,projection,worker_version,isolation_sha256)
    REFERENCES issue348_uat_canary_undo_ledger_pause_grants(undo_epoch_id,projection,worker_version,isolation_sha256),
  PRIMARY KEY(undo_epoch_id,projection),
  CHECK((prepared_at IS NULL AND notice_stamp IS NULL AND notice_identity IS NULL) OR
    (prepared_at IS NOT NULL AND COALESCE(length(notice_stamp),0)>0 AND COALESCE(length(notice_identity),0)>0))
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_pause_grant_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pause_grants g
  WHERE g.rowid=NEW.rowid OR (g.undo_epoch_id=NEW.undo_epoch_id AND g.projection=NEW.projection
    AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_receipts r
   JOIN issue348_uat_canary_undo_pauses daily ON daily.undo_epoch_id=r.undo_epoch_id AND daily.projection='DAILY'
     AND daily.prepared_at IS NOT NULL AND daily.worker_version=NEW.worker_version
   JOIN issue348_uat_canary_undo_daily_releases ready ON ready.operation_token=daily.operation_token AND ready.verified_at IS NOT NULL
   JOIN issue348_uat_canary_undo_release_grants prior ON prior.operation_token=ready.operation_token
     AND prior.worker_version=ready.worker_version AND prior.isolation_sha256=ready.isolation_sha256
   JOIN stable_recovery_epochs e ON e.epoch_id=r.undo_epoch_id AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_version=2
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=daily.operation_token AND o.state='VERIFIED'
   WHERE r.undo_epoch_id=NEW.undo_epoch_id AND prior.binding_sha256=NEW.binding_sha256)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger pause grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_pause_grant_revoke BEFORE UPDATE ON issue348_uat_canary_undo_ledger_pause_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.undo_epoch_id IS NOT NEW.undo_epoch_id OR OLD.projection IS NOT NEW.projection
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256
 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger pause grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_pause_grant_no_delete BEFORE DELETE ON issue348_uat_canary_undo_ledger_pause_grants
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger pause grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_pause_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_pauses
WHEN NEW.prepared_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pauses p WHERE p.rowid=NEW.rowid
  OR (p.undo_epoch_id=NEW.undo_epoch_id AND p.projection=NEW.projection)
  OR p.operation_token=NEW.operation_token OR p.lease_token=NEW.lease_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pause_grants g
   JOIN issue348_uat_canary_undo_receipts r ON r.undo_epoch_id=g.undo_epoch_id
   JOIN stable_source_revision v ON v.singleton=1 AND v.revision=r.source_revision
   JOIN sync_jobs j ON j.job_id=r.undo_job_id AND j.entity_type='EXPENSE' AND j.entity_version=2 AND j.status='PENDING'
     AND j.attempt_count=CASE NEW.projection WHEN 'EXPENSE_RAW' THEN 1 WHEN 'DETAIL' THEN 2 ELSE 3 END AND j.last_error='STABLE_CANCELLATION_STAGE_CONTINUE' AND j.lease_token IS NULL AND j.lease_until IS NULL
   WHERE g.undo_epoch_id=NEW.undo_epoch_id AND g.projection=NEW.projection AND g.worker_version=NEW.worker_version
     AND g.isolation_sha256=NEW.isolation_sha256 AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger pause invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_pause_confirm BEFORE UPDATE ON issue348_uat_canary_undo_ledger_pauses
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.undo_epoch_id IS NOT NEW.undo_epoch_id OR OLD.projection IS NOT NEW.projection
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256
 OR OLD.operation_token IS NOT NEW.operation_token OR OLD.lease_token IS NOT NEW.lease_token
 OR OLD.created_at IS NOT NEW.created_at OR OLD.prepared_at IS NOT NULL OR NEW.prepared_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=OLD.operation_token AND o.state='ADMITTED'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=e.spreadsheet_id AND c.operation_token=o.operation_token AND c.state='HELD'
     AND c.notice_stamp=NEW.notice_stamp AND c.notice_identity=NEW.notice_identity
   JOIN issue348_uat_canary_undo_receipts r ON r.undo_epoch_id=e.epoch_id
   JOIN sync_jobs j ON j.job_id=r.undo_job_id AND j.status='PROCESSING' AND j.attempt_count=CASE OLD.projection WHEN 'EXPENSE_RAW' THEN 2 WHEN 'DETAIL' THEN 3 ELSE 4 END AND j.lease_token=OLD.lease_token
     AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE e.epoch_id=OLD.undo_epoch_id AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_version=2)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger pause retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_pause_no_delete BEFORE DELETE ON issue348_uat_canary_undo_ledger_pauses
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger pause retained'); END;
