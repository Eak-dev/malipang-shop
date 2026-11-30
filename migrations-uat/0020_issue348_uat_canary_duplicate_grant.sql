CREATE TABLE IF NOT EXISTS issue348_uat_canary_duplicate_grants (
  final_operation TEXT NOT NULL REFERENCES issue348_uat_canary_final_closes(operation_token),
  phase TEXT NOT NULL CHECK(phase IN ('ARM','DELIVER','VERIFY')),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36 AND length(replace(worker_version,'-',''))=32
    AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'
    AND substr(worker_version,9,1)='-' AND substr(worker_version,14,1)='-'
    AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  PRIMARY KEY(final_operation,phase,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_duplicate_grant_insert BEFORE INSERT ON issue348_uat_canary_duplicate_grants
WHEN NEW.revoked_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_duplicate_grants x
  WHERE x.rowid=NEW.rowid OR (x.final_operation=NEW.final_operation AND x.phase=NEW.phase
    AND x.worker_version=NEW.worker_version AND x.isolation_sha256=NEW.isolation_sha256))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_final_closes f
   JOIN issue348_uat_canary_projection_pauses p ON p.operation_token=f.operation_token AND p.projection='FINAL'
   JOIN issue348_uat_canary_projection_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id AND g.projection=p.projection
     AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256 AND g.binding_sha256=NEW.binding_sha256
   WHERE f.operation_token=NEW.final_operation AND f.verified_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'UAT canary duplicate grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_duplicate_grant_revoke BEFORE UPDATE ON issue348_uat_canary_duplicate_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.final_operation IS NOT NEW.final_operation OR OLD.phase IS NOT NEW.phase
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary duplicate grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_duplicate_grant_no_delete BEFORE DELETE ON issue348_uat_canary_duplicate_grants
BEGIN SELECT RAISE(ABORT,'UAT canary duplicate grant retained'); END;
