-- A UAT-only grant for the first sealed member. The reservation receipt stays
-- in the canonical serial snapshot and audit. This schema grants nothing.
CREATE TABLE IF NOT EXISTS issue348_uat_b_reservation_grants (
    round_id TEXT NOT NULL REFERENCES issue348_uat_round_identity(round_id),
    job_id TEXT NOT NULL REFERENCES sync_jobs(job_id),
    worker_version TEXT NOT NULL CHECK(length(CAST(worker_version AS BLOB))=36 AND length(worker_version)=36
        AND substr(worker_version,9,1)='-' AND substr(worker_version,14,1)='-'
        AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'
        AND length(replace(worker_version,'-',''))=32 AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'),
    binding_sha256 TEXT NOT NULL CHECK(length(CAST(binding_sha256 AS BLOB))=64 AND length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
    writer_sha256 TEXT NOT NULL CHECK(length(CAST(writer_sha256 AS BLOB))=64 AND length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
    isolation_sha256 TEXT NOT NULL CHECK(length(CAST(isolation_sha256 AS BLOB))=64 AND length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
    expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
    revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
    PRIMARY KEY(round_id,job_id,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_reservation_grant_insert BEFORE INSERT ON issue348_uat_b_reservation_grants
WHEN NEW.revoked_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_binding_guard b
   JOIN serial_pilot_rounds r ON r.round_id=NEW.round_id AND r.state='OPEN' AND r.recovery_of IS NULL
   JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.ordinal=0 AND i.job_id=NEW.job_id
   WHERE b.singleton=1 AND b.binding_sha256=NEW.binding_sha256)
 OR EXISTS(SELECT 1 FROM issue348_uat_b_reservation_grants g WHERE g.rowid=NEW.rowid OR
     (g.round_id=NEW.round_id AND g.job_id=NEW.job_id AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
BEGIN SELECT RAISE(ABORT,'UAT B reservation grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_reservation_grant_revoke BEFORE UPDATE ON issue348_uat_b_reservation_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.round_id IS NOT NEW.round_id OR OLD.job_id IS NOT NEW.job_id
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256
 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT B reservation grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_reservation_grant_no_delete BEFORE DELETE ON issue348_uat_b_reservation_grants
BEGIN SELECT RAISE(ABORT,'UAT B reservation grant retained'); END;
