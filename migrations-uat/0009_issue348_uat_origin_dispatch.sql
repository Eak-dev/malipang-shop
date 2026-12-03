-- UAT-only authority to construct the initial held DAILY incident for A.
CREATE TABLE IF NOT EXISTS issue348_uat_origin_dispatch_grants (
    round_id TEXT NOT NULL REFERENCES issue348_uat_round_identity(round_id),
    job_id TEXT NOT NULL REFERENCES sync_jobs(job_id),
    worker_version TEXT NOT NULL CHECK (length(worker_version)=36),
    binding_sha256 TEXT NOT NULL CHECK (length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    writer_sha256 TEXT NOT NULL CHECK (length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_sha256 TEXT NOT NULL CHECK (length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
    revoked_at TEXT CHECK (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
    PRIMARY KEY (round_id,job_id,worker_version,isolation_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_origin_dispatches (
    round_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL UNIQUE,
    worker_version TEXT NOT NULL,
    isolation_sha256 TEXT NOT NULL,
    operation_token TEXT NOT NULL UNIQUE CHECK(length(operation_token)=36),
    created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
    prepared_at TEXT CHECK(prepared_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at),
    sending_at TEXT CHECK(sending_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',sending_at) IS sending_at),
    accepted_at TEXT CHECK(accepted_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',accepted_at) IS accepted_at),
    FOREIGN KEY (round_id,job_id,worker_version,isolation_sha256)
      REFERENCES issue348_uat_origin_dispatch_grants(round_id,job_id,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_origin_dispatch_grant_insert BEFORE INSERT ON issue348_uat_origin_dispatch_grants
WHEN NEW.revoked_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_binding_guard WHERE singleton=1 AND binding_sha256=NEW.binding_sha256)
 OR EXISTS(SELECT 1 FROM issue348_uat_origin_dispatch_grants g WHERE g.rowid=NEW.rowid OR
     (g.round_id=NEW.round_id AND g.job_id=NEW.job_id AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
BEGIN SELECT RAISE(ABORT,'UAT origin dispatch grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_origin_dispatch_grant_revoke BEFORE UPDATE ON issue348_uat_origin_dispatch_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.round_id IS NOT NEW.round_id OR OLD.job_id IS NOT NEW.job_id
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256
 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT origin dispatch grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_origin_dispatch_grant_no_delete BEFORE DELETE ON issue348_uat_origin_dispatch_grants
BEGIN SELECT RAISE(ABORT,'UAT origin dispatch grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_origin_dispatch_insert BEFORE INSERT ON issue348_uat_origin_dispatches
WHEN NEW.prepared_at IS NOT NULL OR NEW.sending_at IS NOT NULL OR NEW.accepted_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_origin_dispatches d WHERE d.rowid=NEW.rowid OR d.round_id=NEW.round_id
   OR d.job_id=NEW.job_id OR d.operation_token=NEW.operation_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_origin_dispatch_grants g WHERE g.round_id=NEW.round_id AND g.job_id=NEW.job_id
   AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256 AND g.revoked_at IS NULL
   AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at)
BEGIN SELECT RAISE(ABORT,'UAT origin dispatch invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_origin_dispatch_accept BEFORE UPDATE ON issue348_uat_origin_dispatches
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.round_id IS NOT NEW.round_id OR OLD.job_id IS NOT NEW.job_id
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256
 OR OLD.operation_token IS NOT NEW.operation_token OR OLD.created_at IS NOT NEW.created_at
 OR NOT EXISTS(SELECT 1 FROM sync_jobs j JOIN stable_workbook_claims c ON c.operation_token=OLD.operation_token
    WHERE j.job_id=OLD.job_id AND j.status='PROCESSING' AND j.attempt_count=1 AND j.lease_token IS NOT NULL
      AND c.state='HELD' AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL)
 OR NOT (
   OLD.prepared_at IS NULL AND NEW.prepared_at IS NOT NULL AND NEW.sending_at IS NULL AND NEW.accepted_at IS NULL
   OR OLD.prepared_at IS NOT NULL AND NEW.prepared_at IS OLD.prepared_at
      AND OLD.sending_at IS NULL AND NEW.sending_at IS NOT NULL AND NEW.accepted_at IS NULL
   OR OLD.prepared_at IS NOT NULL AND NEW.prepared_at IS OLD.prepared_at
      AND OLD.sending_at IS NOT NULL AND NEW.sending_at IS OLD.sending_at AND OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL
      AND EXISTS(SELECT 1 FROM stable_projection_writes p JOIN sync_jobs j ON j.job_id=OLD.job_id
        WHERE p.operation_token=OLD.operation_token AND p.entity_id=j.entity_key AND p.source_version=j.entity_version
          AND p.projection='DAILY' AND p.state='IN_FLIGHT'))
BEGIN SELECT RAISE(ABORT,'UAT origin dispatch retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_origin_dispatch_no_delete BEFORE DELETE ON issue348_uat_origin_dispatches
BEGIN SELECT RAISE(ABORT,'UAT origin dispatch retained'); END;
