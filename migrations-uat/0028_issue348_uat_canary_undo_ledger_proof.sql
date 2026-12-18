CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_ledger_proof_grants (
  operation_token TEXT NOT NULL REFERENCES issue348_uat_canary_undo_ledger_sends(operation_token),
  worker_version TEXT NOT NULL,
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  PRIMARY KEY(operation_token,worker_version,isolation_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_ledger_proofs (
  operation_token TEXT NOT NULL PRIMARY KEY,
  worker_version TEXT NOT NULL,
  isolation_sha256 TEXT NOT NULL,
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at),
  FOREIGN KEY(operation_token,worker_version,isolation_sha256)
    REFERENCES issue348_uat_canary_undo_ledger_proof_grants(operation_token,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_proof_grant_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_proof_grants g
  WHERE g.rowid=NEW.rowid OR (g.operation_token=NEW.operation_token AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_sends s
   JOIN issue348_uat_canary_undo_ledger_send_grants g ON g.operation_token=s.operation_token AND g.worker_version=s.worker_version
     AND g.isolation_sha256=s.isolation_sha256 AND g.binding_sha256=NEW.binding_sha256
   JOIN continuous_ledger_write_evidence e ON e.operation_token=s.operation_token AND e.projection IN ('EXPENSE_RAW','DETAIL')
     AND e.operation_kind='CANCEL' AND e.source_version=2 AND e.cancel_source_fingerprint IS NOT NULL
   WHERE s.operation_token=NEW.operation_token AND s.worker_version=NEW.worker_version)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger proof grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_proof_grant_revoke BEFORE UPDATE ON issue348_uat_canary_undo_ledger_proof_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_proof_grant_no_delete BEFORE DELETE ON issue348_uat_canary_undo_ledger_proof_grants
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_proof_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_proofs
WHEN EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_proofs q WHERE q.rowid=NEW.rowid OR q.operation_token=NEW.operation_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_proof_grants grant
   JOIN issue348_uat_canary_undo_ledger_pauses p ON p.operation_token=grant.operation_token AND p.worker_version=grant.worker_version
   JOIN issue348_uat_canary_undo_receipts r ON r.undo_epoch_id=p.undo_epoch_id AND r.source_revision=NEW.source_revision
   JOIN stable_source_revision v ON v.singleton=1 AND v.revision=r.source_revision
   JOIN stable_recovery_epochs e ON e.epoch_id=r.undo_epoch_id AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_version=2
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='ADMITTED'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=e.spreadsheet_id AND c.operation_token=o.operation_token
     AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason IN ('ATOMIC_CANCEL_OUTCOME_UNKNOWN','UAT_UNDO_LEDGER_PROOF_PENDING')
     AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
   JOIN sync_jobs j ON j.job_id=r.undo_job_id AND j.entity_key=e.target_key AND j.entity_type=e.target_type AND j.entity_version=e.target_version
     AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.lease_token IS NULL AND j.lease_until IS NULL
   JOIN stable_expense_cancellation_writes w ON w.spreadsheet_id=c.spreadsheet_id AND w.operation_token=o.operation_token
     AND w.entity_type='EXPENSE' AND w.projection=p.projection AND w.cancellation_version=2
     AND ((p.projection='EXPENSE_RAW' AND w.entity_id=j.entity_key) OR (p.projection='DETAIL' AND EXISTS(
       SELECT 1 FROM expense_document_items item WHERE item.expense_id=j.entity_key AND w.entity_id=j.entity_key||'|'||item.item_id)))
     AND w.previous_version=1 AND w.state='VERIFIED'
   JOIN continuous_ledger_write_evidence proof ON proof.operation_token=w.operation_token AND proof.spreadsheet_id=w.spreadsheet_id
     AND proof.entity_id=w.entity_id AND proof.projection=w.projection AND proof.operation_kind='CANCEL'
     AND proof.source_version=w.cancellation_version AND proof.cancel_source_revision=r.source_revision
     AND proof.cancel_source_fingerprint IS NOT NULL
   JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id AND i.entity_type=w.entity_type
     AND i.entity_id=w.entity_id AND i.projection=w.projection AND i.source_version=w.previous_version
     AND i.sheet_id=proof.sheet_id AND i.sheet_name=proof.sheet_name AND i.preimage_digest=w.preimage_digest
   WHERE grant.operation_token=NEW.operation_token AND grant.worker_version=NEW.worker_version AND grant.isolation_sha256=NEW.isolation_sha256
     AND grant.revoked_at IS NULL AND grant.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger proof invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_proof_no_update BEFORE UPDATE ON issue348_uat_canary_undo_ledger_proofs
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger proof retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_proof_no_delete BEFORE DELETE ON issue348_uat_canary_undo_ledger_proofs
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger proof retained'); END;
