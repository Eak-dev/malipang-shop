-- Separate authority for the D1-only canonical canary setup.
CREATE TABLE IF NOT EXISTS issue348_uat_canary_setup_grants (
    claim_token TEXT NOT NULL REFERENCES issue348_uat_cutover_starts(operation_token),
    phase TEXT NOT NULL CHECK(phase IN ('PREPARE','CONFIRM','RECONCILE_CONFIRM','ARM_CONFIRM')),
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
    PRIMARY KEY(claim_token,phase,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_setup_grant_insert BEFORE INSERT ON issue348_uat_canary_setup_grants
WHEN NEW.revoked_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_provenance_receipt r
   JOIN issue348_uat_provenance_approvals a ON a.worker_version=r.worker_version AND a.claim_token=r.claim_token
     AND a.isolation_evidence_sha256=r.isolation_evidence_sha256
   JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=a.binding_sha256
   WHERE r.singleton=1 AND r.claim_token=NEW.claim_token AND a.binding_sha256=NEW.binding_sha256
     AND a.report_proof_sha256=NEW.proof_sha256)
 OR EXISTS(SELECT 1 FROM issue348_uat_canary_setup_grants g WHERE g.rowid=NEW.rowid OR
    (g.claim_token=NEW.claim_token AND g.phase=NEW.phase AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
BEGIN SELECT RAISE(ABORT,'UAT canary setup grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_setup_grant_revoke BEFORE UPDATE ON issue348_uat_canary_setup_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.claim_token IS NOT NEW.claim_token OR OLD.phase IS NOT NEW.phase
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256
 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.proof_sha256 IS NOT NEW.proof_sha256
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary setup grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_setup_grant_no_delete BEFORE DELETE ON issue348_uat_canary_setup_grants
BEGIN SELECT RAISE(ABORT,'UAT canary setup grant retained'); END;
