CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_ledger_send_grants (
  operation_token TEXT NOT NULL REFERENCES issue348_uat_canary_undo_ledger_pauses(operation_token),
  worker_version TEXT NOT NULL,
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  PRIMARY KEY(operation_token,worker_version,isolation_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_ledger_sends (
  operation_token TEXT NOT NULL PRIMARY KEY,
  worker_version TEXT NOT NULL,
  isolation_sha256 TEXT NOT NULL,
  send_token TEXT NOT NULL UNIQUE CHECK(length(send_token)=36),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  accepted_at TEXT CHECK(accepted_at IS NULL OR
    (strftime('%Y-%m-%dT%H:%M:%fZ',accepted_at) IS accepted_at AND accepted_at>=started_at)),
  FOREIGN KEY(operation_token,worker_version,isolation_sha256)
    REFERENCES issue348_uat_canary_undo_ledger_send_grants(operation_token,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_send_grant_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_send_grants
WHEN NEW.revoked_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_send_grants g
  WHERE g.rowid=NEW.rowid OR (g.operation_token=NEW.operation_token AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pauses p
   JOIN issue348_uat_canary_undo_ledger_pause_grants g ON g.undo_epoch_id=p.undo_epoch_id AND g.projection=p.projection
     AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256 AND g.binding_sha256=NEW.binding_sha256
   WHERE p.operation_token=NEW.operation_token AND p.worker_version=NEW.worker_version AND p.projection IN ('EXPENSE_RAW','DETAIL') AND p.prepared_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger send grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_send_grant_revoke BEFORE UPDATE ON issue348_uat_canary_undo_ledger_send_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger send grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_send_grant_no_delete BEFORE DELETE ON issue348_uat_canary_undo_ledger_send_grants
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger send grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_send_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_sends
WHEN NEW.accepted_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_sends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token OR s.send_token=NEW.send_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_send_grants g
   JOIN issue348_uat_canary_undo_ledger_pauses p ON p.operation_token=g.operation_token AND p.worker_version=g.worker_version
   JOIN issue348_uat_canary_undo_receipts r ON r.undo_epoch_id=p.undo_epoch_id
   JOIN stable_source_revision v ON v.singleton=1 AND v.revision=r.source_revision
   JOIN sync_jobs j ON j.job_id=r.undo_job_id AND j.entity_type='EXPENSE' AND j.entity_version=2
     AND j.status='PROCESSING' AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   JOIN stable_recovery_epochs e ON e.epoch_id=r.undo_epoch_id AND e.target_type=j.entity_type AND e.target_key=j.entity_key
     AND e.target_version=j.entity_version AND e.state='ARMED'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=e.spreadsheet_id AND c.operation_token=p.operation_token AND c.state='HELD'
     AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=c.operation_token AND o.state='ADMITTED'
   WHERE g.operation_token=NEW.operation_token AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND p.prepared_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger send invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_send_accept BEFORE UPDATE ON issue348_uat_canary_undo_ledger_sends
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.send_token IS NOT NEW.send_token OR OLD.started_at IS NOT NEW.started_at OR OLD.accepted_at IS NOT NULL
 OR NEW.accepted_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w
   JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=w.spreadsheet_id AND e.entity_id=w.entity_id
     AND e.operation_token=w.operation_token AND e.projection=w.projection AND e.operation_kind='CANCEL'
     AND e.source_version=w.cancellation_version AND e.cancel_source_fingerprint IS NOT NULL
   JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id AND i.entity_type=w.entity_type
     AND i.entity_id=w.entity_id AND i.projection=w.projection AND i.sheet_id=e.sheet_id AND i.sheet_name=e.sheet_name
     AND i.source_version=w.previous_version AND i.preimage_digest=w.preimage_digest
   JOIN issue348_uat_canary_undo_ledger_pauses p ON p.operation_token=w.operation_token AND p.projection=w.projection
   JOIN issue348_uat_canary_undo_receipts r ON r.undo_epoch_id=p.undo_epoch_id AND r.source_revision=e.cancel_source_revision
   JOIN stable_source_revision source ON source.singleton=1 AND source.revision=r.source_revision
   JOIN sync_jobs j ON j.job_id=r.undo_job_id AND j.entity_type=w.entity_type AND ((p.projection='EXPENSE_RAW' AND j.entity_key=w.entity_id)
       OR (p.projection='DETAIL' AND EXISTS(SELECT 1 FROM expense_document_items item WHERE item.expense_id=j.entity_key
         AND w.entity_id=j.entity_key||'|'||item.item_id)))
     AND j.entity_version=w.cancellation_version AND j.status='PROCESSING' AND j.lease_token=p.lease_token
   WHERE w.operation_token=OLD.operation_token AND w.entity_type='EXPENSE' AND w.projection IN ('EXPENSE_RAW','DETAIL')
     AND w.state='IN_FLIGHT' AND w.cancellation_version=2 AND w.previous_version=1)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger send retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_send_no_delete BEFORE DELETE ON issue348_uat_canary_undo_ledger_sends
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger send retained'); END;
