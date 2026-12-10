CREATE TABLE IF NOT EXISTS issue348_uat_canary_projection_grants (
  claim_token TEXT NOT NULL REFERENCES issue348_uat_canary_daily_pauses(claim_token),
  job_id TEXT NOT NULL REFERENCES sync_jobs(job_id),
  projection TEXT NOT NULL CHECK(projection IN ('EXPENSE_RAW','DETAIL','FINAL')),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36 AND length(replace(worker_version,'-',''))=32
    AND replace(worker_version,'-','') NOT GLOB '*[^0-9a-f]*'
    AND substr(worker_version,9,1)='-' AND substr(worker_version,14,1)='-'
    AND substr(worker_version,19,1)='-' AND substr(worker_version,24,1)='-'),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  PRIMARY KEY(claim_token,job_id,projection,worker_version,isolation_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_canary_projection_pauses (
  claim_token TEXT NOT NULL,
  job_id TEXT NOT NULL,
  projection TEXT NOT NULL,
  worker_version TEXT NOT NULL,
  isolation_sha256 TEXT NOT NULL,
  operation_token TEXT NOT NULL UNIQUE CHECK(length(operation_token)=36),
  epoch_id TEXT NOT NULL REFERENCES stable_recovery_epochs(epoch_id),
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36),
  daily_preimage_sha256 TEXT NOT NULL CHECK(length(daily_preimage_sha256)=64 AND daily_preimage_sha256 NOT GLOB '*[^0-9a-f]*'),
  source_digest TEXT NOT NULL CHECK(length(source_digest)=64 AND source_digest NOT GLOB '*[^0-9a-f]*'),
  source_revision INTEGER NOT NULL CHECK(typeof(source_revision)='integer' AND source_revision>=0),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  prepared_at TEXT CHECK(prepared_at IS NULL OR
    (strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at AND prepared_at>=created_at)),
  notice_stamp TEXT,
  notice_identity TEXT,
  CHECK((prepared_at IS NULL AND notice_stamp IS NULL AND notice_identity IS NULL) OR
        (prepared_at IS NOT NULL AND notice_stamp IS NOT NULL AND length(notice_stamp)=19
          AND notice_identity IS NOT NULL AND length(notice_identity)>0)),
  PRIMARY KEY(claim_token,projection),
  FOREIGN KEY(claim_token,job_id,projection,worker_version,isolation_sha256)
    REFERENCES issue348_uat_canary_projection_grants(claim_token,job_id,projection,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_projection_grant_insert BEFORE INSERT ON issue348_uat_canary_projection_grants
WHEN NEW.revoked_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_canary_projection_grants g WHERE g.rowid=NEW.rowid OR
    (g.claim_token=NEW.claim_token AND g.job_id=NEW.job_id AND g.projection=NEW.projection
      AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_daily_pauses p
   JOIN issue348_uat_canary_daily_grants g ON g.claim_token=p.claim_token AND g.job_id=p.job_id
     AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
   JOIN issue348_uat_canary_daily_releases r ON r.operation_token=p.operation_token AND r.verified_at IS NOT NULL
   WHERE p.claim_token=NEW.claim_token AND p.job_id=NEW.job_id AND p.prepared_at IS NOT NULL
     AND g.binding_sha256=NEW.binding_sha256 AND g.proof_sha256=NEW.proof_sha256)
BEGIN SELECT RAISE(ABORT,'UAT canary projection grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_projection_grant_revoke BEFORE UPDATE ON issue348_uat_canary_projection_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.claim_token IS NOT NEW.claim_token OR OLD.job_id IS NOT NEW.job_id
 OR OLD.projection IS NOT NEW.projection OR OLD.worker_version IS NOT NEW.worker_version OR OLD.binding_sha256 IS NOT NEW.binding_sha256
 OR OLD.proof_sha256 IS NOT NEW.proof_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary projection grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_projection_grant_no_delete BEFORE DELETE ON issue348_uat_canary_projection_grants
BEGIN SELECT RAISE(ABORT,'UAT canary projection grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_projection_pause_insert BEFORE INSERT ON issue348_uat_canary_projection_pauses
WHEN NEW.prepared_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM stable_source_revision v WHERE v.singleton=1 AND v.revision=NEW.source_revision)
 OR EXISTS(SELECT 1 FROM issue348_uat_canary_projection_pauses p WHERE p.rowid=NEW.rowid
   OR p.operation_token=NEW.operation_token OR p.lease_token=NEW.lease_token OR (p.claim_token=NEW.claim_token AND p.projection=NEW.projection))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_projection_grants g
   JOIN issue348_uat_canary_daily_pauses d ON d.claim_token=g.claim_token AND d.job_id=g.job_id AND d.epoch_id=NEW.epoch_id
   JOIN issue348_uat_canary_daily_releases r ON r.operation_token=d.operation_token AND r.verified_at IS NOT NULL
     AND r.preimage_sha256=NEW.daily_preimage_sha256
   JOIN stable_recovery_epochs e ON e.epoch_id=d.epoch_id AND e.state='ARMED'
   JOIN sync_jobs j ON j.job_id=g.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
     AND j.entity_type='EXPENSE' AND j.entity_version=1 AND j.status='PENDING' AND j.last_error='STABLE_STAGE_CONTINUE'
     AND j.lease_token IS NULL AND j.lease_until IS NULL
     AND j.attempt_count=CASE g.projection WHEN 'EXPENSE_RAW' THEN 1 WHEN 'DETAIL' THEN 2 ELSE 3 END
   WHERE g.claim_token=NEW.claim_token AND g.job_id=NEW.job_id AND g.projection=NEW.projection
     AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256 AND g.revoked_at IS NULL
     AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT canary projection pause invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_projection_pause_confirm BEFORE UPDATE ON issue348_uat_canary_projection_pauses
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.claim_token IS NOT NEW.claim_token OR OLD.job_id IS NOT NEW.job_id
 OR OLD.projection IS NOT NEW.projection OR OLD.worker_version IS NOT NEW.worker_version OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256
 OR OLD.operation_token IS NOT NEW.operation_token OR OLD.lease_token IS NOT NEW.lease_token OR OLD.epoch_id IS NOT NEW.epoch_id
 OR OLD.daily_preimage_sha256 IS NOT NEW.daily_preimage_sha256 OR OLD.source_digest IS NOT NEW.source_digest
 OR OLD.source_revision IS NOT NEW.source_revision OR OLD.created_at IS NOT NEW.created_at
 OR OLD.prepared_at IS NOT NULL OR NEW.prepared_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM stable_source_revision v WHERE v.singleton=1 AND v.revision=NEW.source_revision)
 OR NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=NEW.operation_token AND o.state='ADMITTED'
   JOIN stable_workbook_claims w ON w.spreadsheet_id=e.spreadsheet_id AND w.operation_token=o.operation_token AND w.state='HELD'
     AND w.notice_stamp=NEW.notice_stamp AND w.notice_identity=NEW.notice_identity
   JOIN sync_jobs j ON j.job_id=NEW.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
     AND j.status='PROCESSING' AND j.lease_token=NEW.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE e.epoch_id=NEW.epoch_id AND e.state='ARMED')
BEGIN SELECT RAISE(ABORT,'UAT canary projection pause transition invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_projection_pause_no_delete BEFORE DELETE ON issue348_uat_canary_projection_pauses
BEGIN SELECT RAISE(ABORT,'UAT canary projection pause retained'); END;
