-- Empty authorization and receipt schema. The canonical not-ready trigger stays installed.
CREATE TABLE IF NOT EXISTS issue348_uat_round_fence_grants (
  worker_version TEXT NOT NULL CHECK(length(CAST(worker_version AS BLOB))=36 AND length(worker_version)=36
    AND substr(worker_version,9,1)='-' AND substr(worker_version,14,1)='-'
    AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'
    AND length(replace(worker_version,'-',''))=32 AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'),
  claim_token TEXT NOT NULL REFERENCES issue348_uat_cutover_starts(operation_token),
  binding_sha256 TEXT NOT NULL CHECK(length(CAST(binding_sha256 AS BLOB))=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  proof_sha256 TEXT NOT NULL CHECK(length(CAST(proof_sha256 AS BLOB))=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  canary_job_id TEXT NOT NULL REFERENCES sync_jobs(job_id),
  undo_epoch_id TEXT NOT NULL REFERENCES stable_recovery_epochs(epoch_id),
  isolation_sha256 TEXT NOT NULL CHECK(length(CAST(isolation_sha256 AS BLOB))=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  PRIMARY KEY(worker_version,claim_token,isolation_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_round_fence_receipt (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  worker_version TEXT NOT NULL,
  claim_token TEXT NOT NULL,
  isolation_sha256 TEXT NOT NULL,
  spreadsheet_id TEXT NOT NULL,
  activated_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',activated_at) IS activated_at),
  FOREIGN KEY(worker_version,claim_token,isolation_sha256)
    REFERENCES issue348_uat_round_fence_grants(worker_version,claim_token,isolation_sha256)
);

-- The canary's initial pause binds it to this cutover and report proof. The v2
-- job, three cancellation journals and exact FINAL close must share lineage.
CREATE VIEW IF NOT EXISTS issue348_uat_round_fence_lineage AS
SELECT d.spreadsheet_id,b.binding_sha256,d.claim_token,a.report_proof_sha256 AS proof_sha256,
  s.namespace,j1.job_id AS canary_job_id,e2.epoch_id AS undo_epoch_id
FROM issue348_uat_provenance_receipt r
JOIN issue348_uat_provenance_approvals a ON a.worker_version=r.worker_version AND a.claim_token=r.claim_token
  AND a.isolation_evidence_sha256=r.isolation_evidence_sha256
JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=a.binding_sha256
JOIN continuous_daily_cutovers d ON d.claim_token=r.claim_token AND d.state='ACTIVE'
JOIN continuous_cutover_operator o ON o.operation_token=d.claim_token AND o.spreadsheet_id=d.spreadsheet_id
  AND o.origin='NEW' AND o.state='COMPLETE'
JOIN continuous_cutover_notice_release n ON n.spreadsheet_id=d.spreadsheet_id AND n.operation_token=o.operation_token
  AND n.state='VERIFIED' AND n.sheet_id=d.legacy_sheet_id
JOIN serial_source_provenance_activation s ON s.singleton=1 AND s.spreadsheet_id=d.spreadsheet_id
  AND s.namespace=r.namespace AND s.activated_at=r.activated_at
JOIN serial_job_provenance_activation p ON p.singleton=1 AND p.spreadsheet_id=s.spreadsheet_id AND p.activated_at=r.activated_at
JOIN continuous_canary_operator c ON c.spreadsheet_id=d.spreadsheet_id AND c.state='VERIFIED'
JOIN issue348_uat_canary_daily_pauses k ON k.claim_token=d.claim_token AND k.prepared_at IS NOT NULL
JOIN issue348_uat_canary_daily_grants g ON g.claim_token=k.claim_token AND g.job_id=k.job_id
  AND g.worker_version=k.worker_version AND g.isolation_sha256=k.isolation_sha256
  AND g.binding_sha256=b.binding_sha256 AND g.proof_sha256=a.report_proof_sha256
JOIN sync_jobs j1 ON j1.job_id=k.job_id AND j1.entity_type='EXPENSE' AND j1.entity_key=c.expense_id
  AND j1.entity_version=1 AND j1.trace_id=c.trace_id AND j1.status='COMPLETED'
JOIN stable_recovery_epochs e1 ON e1.epoch_id=k.epoch_id AND e1.spreadsheet_id=c.spreadsheet_id
  AND e1.state='COMPLETE' AND e1.target_type='EXPENSE' AND e1.target_key=c.expense_id AND e1.target_version=1
JOIN sync_jobs j2 ON j2.entity_type='EXPENSE' AND j2.entity_key=c.expense_id
  AND j2.entity_version=2 AND j2.trace_id=c.trace_id AND j2.status='COMPLETED'
JOIN stable_recovery_epochs e2 ON e2.spreadsheet_id=c.spreadsheet_id AND e2.state='COMPLETE'
  AND e2.target_type='EXPENSE' AND e2.target_key=c.expense_id AND e2.target_version=2
JOIN expense_events x ON x.expense_id=c.expense_id AND x.trace_id=c.trace_id AND x.status='CANCELLED' AND x.version=2
JOIN issue348_uat_canary_undo_receipts undo ON undo.undo_epoch_id=e2.epoch_id AND undo.undo_job_id=j2.job_id
  AND undo.duplicate_epoch_id=c.duplicate_epoch_id AND undo.armed_at IS NOT NULL
JOIN issue348_uat_canary_projection_pauses confirm ON confirm.operation_token=undo.final_operation
  AND confirm.claim_token=d.claim_token AND confirm.job_id=j1.job_id AND confirm.epoch_id=e1.epoch_id
  AND confirm.projection='FINAL' AND confirm.prepared_at IS NOT NULL
JOIN issue348_uat_canary_final_closes prior_close ON prior_close.operation_token=confirm.operation_token AND prior_close.verified_at IS NOT NULL
JOIN issue348_uat_canary_undo_ledger_pauses undo_final ON undo_final.undo_epoch_id=e2.epoch_id
  AND undo_final.projection='FINAL' AND undo_final.prepared_at IS NOT NULL
JOIN issue348_uat_canary_undo_final_proofs undo_proof ON undo_proof.operation_token=undo_final.operation_token
  AND undo_proof.worker_version=undo_final.worker_version AND undo_proof.source_revision=undo.source_revision
JOIN issue348_uat_canary_undo_final_closes undo_close ON undo_close.operation_token=undo_proof.operation_token
  AND undo_close.worker_version=undo_proof.worker_version AND undo_close.proof_sha256=undo_proof.proof_sha256
  AND undo_close.verified_at IS NOT NULL
JOIN issue348_uat_canary_undo_final_close_grants settled ON settled.operation_token=undo_close.operation_token
  AND settled.worker_version=undo_close.worker_version AND settled.isolation_sha256=undo_close.settled_isolation_sha256
  AND settled.binding_sha256=b.binding_sha256
JOIN stable_recovery_operations undo_operation ON undo_operation.operation_token=undo_final.operation_token
  AND undo_operation.epoch_id=e2.epoch_id AND undo_operation.state='VERIFIED'
WHERE r.singleton=1
  AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger'
    AND name IN ('serial_source_provenance_not_ready','serial_job_provenance_not_ready'))
  AND EXISTS(SELECT 1 FROM stable_sync_cutover WHERE singleton=1 AND state='ACTIVE')
  AND (SELECT count(*) FROM stable_expense_cancellation_writes w
    JOIN stable_recovery_operations op ON op.operation_token=w.operation_token AND op.epoch_id=e2.epoch_id AND op.state='VERIFIED'
    WHERE w.spreadsheet_id=c.spreadsheet_id AND w.entity_type='EXPENSE' AND w.cancellation_version=2
      AND w.previous_version=1 AND w.state='VERIFIED'
      AND ((w.projection IN ('DAILY','EXPENSE_RAW') AND w.entity_id=c.expense_id)
        OR (w.projection='DETAIL' AND w.entity_id=c.expense_id||'|'||c.item_id)))=3;

CREATE VIEW IF NOT EXISTS issue348_uat_round_fence_available AS
SELECT g.*,l.spreadsheet_id,l.namespace
FROM issue348_uat_round_fence_grants g
JOIN issue348_uat_round_fence_lineage l USING(claim_token,binding_sha256,proof_sha256,canary_job_id,undo_epoch_id)
WHERE g.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at
  AND NOT EXISTS(SELECT 1 FROM issue348_uat_round_fence_receipt)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds)
  AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE state='ADMITTED')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING' OR lease_token IS NOT NULL OR lease_until IS NOT NULL)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes WHERE state<>'VERIFIED')
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes WHERE state<>'VERIFIED');

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_fence_grant_insert BEFORE INSERT ON issue348_uat_round_fence_grants
WHEN NEW.revoked_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM issue348_uat_round_fence_lineage l
  WHERE l.claim_token=NEW.claim_token AND l.binding_sha256=NEW.binding_sha256 AND l.proof_sha256=NEW.proof_sha256
    AND l.canary_job_id=NEW.canary_job_id AND l.undo_epoch_id=NEW.undo_epoch_id)
 OR EXISTS(SELECT 1 FROM issue348_uat_round_fence_grants g WHERE g.rowid=NEW.rowid OR
   (g.worker_version=NEW.worker_version AND g.claim_token=NEW.claim_token AND g.isolation_sha256=NEW.isolation_sha256))
BEGIN SELECT RAISE(ABORT,'UAT round fence grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_fence_grant_revoke BEFORE UPDATE ON issue348_uat_round_fence_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.worker_version IS NOT NEW.worker_version OR OLD.claim_token IS NOT NEW.claim_token
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.proof_sha256 IS NOT NEW.proof_sha256
 OR OLD.canary_job_id IS NOT NEW.canary_job_id OR OLD.undo_epoch_id IS NOT NEW.undo_epoch_id
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT round fence grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_fence_grant_no_delete BEFORE DELETE ON issue348_uat_round_fence_grants
BEGIN SELECT RAISE(ABORT,'UAT round fence grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_fence_receipt_insert BEFORE INSERT ON issue348_uat_round_fence_receipt
WHEN NOT EXISTS(SELECT 1 FROM issue348_uat_round_fence_available g
  WHERE g.worker_version=NEW.worker_version AND g.claim_token=NEW.claim_token AND g.isolation_sha256=NEW.isolation_sha256
    AND g.spreadsheet_id=NEW.spreadsheet_id) OR NEW.activated_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'UAT round fence receipt invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_fence_receipt_no_update BEFORE UPDATE ON issue348_uat_round_fence_receipt
BEGIN SELECT RAISE(ABORT,'UAT round fence receipt retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_fence_receipt_no_delete BEFORE DELETE ON issue348_uat_round_fence_receipt
BEGIN SELECT RAISE(ABORT,'UAT round fence receipt retained'); END;

-- Receipt and canonical marker share a statement and the barrier removal rolls
-- back with the batch. Even without the canonical barrier a bare insert fails.
CREATE TRIGGER IF NOT EXISTS issue348_uat_round_fence_receipt_activate AFTER INSERT ON issue348_uat_round_fence_receipt
BEGIN
  INSERT INTO serial_pilot_round_fence_activation(singleton,activated_at) VALUES(NEW.singleton,NEW.activated_at);
END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_fence_marker_guard BEFORE INSERT ON serial_pilot_round_fence_activation
WHEN NOT EXISTS(SELECT 1 FROM issue348_uat_round_fence_receipt r WHERE r.singleton=NEW.singleton AND r.activated_at=NEW.activated_at)
BEGIN SELECT RAISE(ABORT,'canonical round fence needs UAT receipt'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_fence_workbook_guard BEFORE INSERT ON serial_pilot_round_bindings
WHEN EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation WHERE singleton=1)
 AND NOT EXISTS(SELECT 1 FROM issue348_uat_round_fence_receipt WHERE singleton=1 AND spreadsheet_id=NEW.spreadsheet_id)
BEGIN SELECT RAISE(ABORT,'round is outside the activated UAT workbook'); END;
