-- One protected first DAILY pause for the exact canonical synthetic canary.
CREATE TABLE IF NOT EXISTS issue348_uat_canary_daily_grants (
    claim_token TEXT NOT NULL REFERENCES issue348_uat_cutover_starts(operation_token),
    job_id TEXT NOT NULL REFERENCES sync_jobs(job_id),
    worker_version TEXT NOT NULL CHECK(length(CAST(worker_version AS BLOB))=36 AND length(worker_version)=36
        AND substr(worker_version,9,1)='-' AND substr(worker_version,14,1)='-'
        AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'
        AND length(replace(worker_version,'-',''))=32 AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'),
    binding_sha256 TEXT NOT NULL CHECK(length(CAST(binding_sha256 AS BLOB))=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    writer_sha256 TEXT NOT NULL CHECK(length(CAST(writer_sha256 AS BLOB))=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    proof_sha256 TEXT NOT NULL CHECK(length(CAST(proof_sha256 AS BLOB))=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_sha256 TEXT NOT NULL CHECK(length(CAST(isolation_sha256 AS BLOB))=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
    revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
    PRIMARY KEY(claim_token,job_id,worker_version,isolation_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_canary_daily_pauses (
    claim_token TEXT PRIMARY KEY,
    job_id TEXT NOT NULL UNIQUE,
    epoch_id TEXT NOT NULL UNIQUE REFERENCES stable_recovery_epochs(epoch_id),
    worker_version TEXT NOT NULL,
    isolation_sha256 TEXT NOT NULL,
    operation_token TEXT NOT NULL UNIQUE CHECK(length(CAST(operation_token AS BLOB))=36 AND length(operation_token)=36),
    created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
    prepared_at TEXT CHECK(prepared_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at),
    lease_token TEXT,
    notice_stamp TEXT,
    notice_identity TEXT,
    CHECK((prepared_at IS NULL AND lease_token IS NULL AND notice_stamp IS NULL AND notice_identity IS NULL) OR
          (prepared_at IS NOT NULL AND lease_token IS NOT NULL AND notice_stamp IS NOT NULL AND notice_identity IS NOT NULL)),
    FOREIGN KEY(claim_token,job_id,worker_version,isolation_sha256)
      REFERENCES issue348_uat_canary_daily_grants(claim_token,job_id,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_grant_insert BEFORE INSERT ON issue348_uat_canary_daily_grants
WHEN NEW.revoked_at IS NOT NULL OR NOT EXISTS(
 SELECT 1 FROM issue348_uat_provenance_receipt r
 JOIN issue348_uat_provenance_approvals a ON a.worker_version=r.worker_version AND a.claim_token=r.claim_token
  AND a.isolation_evidence_sha256=r.isolation_evidence_sha256
 JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=a.binding_sha256
 JOIN continuous_daily_cutovers d ON d.claim_token=r.claim_token AND d.state='ACTIVE'
 JOIN continuous_canary_operator c ON c.spreadsheet_id=d.spreadsheet_id AND c.state='ARMED_CONFIRM'
 JOIN sync_jobs j ON j.job_id=NEW.job_id AND j.entity_type='EXPENSE' AND j.entity_key=c.expense_id
  AND j.entity_version=1 AND j.trace_id=c.trace_id
 WHERE r.claim_token=NEW.claim_token AND a.report_proof_sha256=NEW.proof_sha256 AND b.binding_sha256=NEW.binding_sha256)
 OR EXISTS(SELECT 1 FROM issue348_uat_canary_daily_grants g WHERE g.rowid=NEW.rowid OR
   (g.claim_token=NEW.claim_token AND g.job_id=NEW.job_id AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_grant_revoke BEFORE UPDATE ON issue348_uat_canary_daily_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.claim_token IS NOT NEW.claim_token OR OLD.job_id IS NOT NEW.job_id
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256
 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.proof_sha256 IS NOT NEW.proof_sha256
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_grant_no_delete BEFORE DELETE ON issue348_uat_canary_daily_grants
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_pause_insert BEFORE INSERT ON issue348_uat_canary_daily_pauses
WHEN NEW.prepared_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_daily_pauses)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_daily_grants g
   JOIN stable_recovery_epochs e ON e.epoch_id=NEW.epoch_id AND e.state='ARMED' AND e.target_type='EXPENSE'
   JOIN continuous_canary_operator c ON c.spreadsheet_id=e.spreadsheet_id AND c.state='ARMED_CONFIRM' AND c.expense_id=e.target_key
   JOIN sync_jobs j ON j.job_id=g.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key
     AND j.entity_version=e.target_version AND j.entity_version=1 AND j.trace_id=c.trace_id
     AND j.status='PENDING' AND j.attempt_count=0 AND j.lease_token IS NULL AND j.lease_until IS NULL
   WHERE g.claim_token=NEW.claim_token AND g.job_id=NEW.job_id AND g.worker_version=NEW.worker_version
     AND g.isolation_sha256=NEW.isolation_sha256 AND g.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at)
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY pause invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_pause_confirm BEFORE UPDATE ON issue348_uat_canary_daily_pauses
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.claim_token IS NOT NEW.claim_token OR OLD.job_id IS NOT NEW.job_id
 OR OLD.epoch_id IS NOT NEW.epoch_id OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.operation_token IS NOT NEW.operation_token OR OLD.created_at IS NOT NEW.created_at
 OR OLD.prepared_at IS NOT NULL OR NEW.prepared_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM stable_recovery_operations o
   JOIN stable_recovery_epochs e ON e.epoch_id=o.epoch_id AND e.state='ARMED'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=e.spreadsheet_id AND c.operation_token=o.operation_token AND c.state='HELD'
   JOIN sync_jobs j ON j.job_id=NEW.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
     AND j.status='PROCESSING' AND j.attempt_count=1 AND j.lease_token=NEW.lease_token
     AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE o.epoch_id=NEW.epoch_id AND o.operation_token=NEW.operation_token AND o.state='ADMITTED'
     AND c.notice_stamp=NEW.notice_stamp AND c.notice_identity=NEW.notice_identity)
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY pause transition invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_daily_pause_no_delete BEFORE DELETE ON issue348_uat_canary_daily_pauses
BEGIN SELECT RAISE(ABORT,'UAT canary DAILY pause retained'); END;
