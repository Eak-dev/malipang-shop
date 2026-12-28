CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_ledger_release_grants (
  operation_token TEXT NOT NULL REFERENCES issue348_uat_canary_undo_ledger_proofs(operation_token),
  worker_version TEXT NOT NULL,
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  isolation_sha256 TEXT NOT NULL CHECK(length(isolation_sha256)=64 AND isolation_sha256 NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  recovery_ready_stamp TEXT CHECK(recovery_ready_stamp IS NULL OR length(recovery_ready_stamp)=19),
  PRIMARY KEY(operation_token,worker_version,isolation_sha256)
);

CREATE TABLE IF NOT EXISTS issue348_uat_canary_undo_ledger_releases (
  operation_token TEXT NOT NULL PRIMARY KEY,
  worker_version TEXT NOT NULL,
  isolation_sha256 TEXT NOT NULL,
  proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^0-9a-f]*'),
  style_sha256 TEXT NOT NULL CHECK(length(style_sha256)=64 AND style_sha256 NOT GLOB '*[^0-9a-f]*'),
  ready_stamp TEXT NOT NULL CHECK(length(ready_stamp)=19),
  created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at) IS created_at),
  verified_at TEXT CHECK(verified_at IS NULL OR
    (strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at AND verified_at>=created_at)),
  settled_isolation_sha256 TEXT CHECK(settled_isolation_sha256 IS NULL OR
    (length(settled_isolation_sha256)=64 AND settled_isolation_sha256 NOT GLOB '*[^0-9a-f]*')),
  CHECK((verified_at IS NULL)=(settled_isolation_sha256 IS NULL)),
  FOREIGN KEY(operation_token,worker_version,isolation_sha256)
    REFERENCES issue348_uat_canary_undo_ledger_release_grants(operation_token,worker_version,isolation_sha256),
  FOREIGN KEY(operation_token,worker_version,settled_isolation_sha256)
    REFERENCES issue348_uat_canary_undo_ledger_release_grants(operation_token,worker_version,isolation_sha256)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_release_grant_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_release_grants
WHEN NEW.revoked_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_release_grants g
  WHERE g.rowid=NEW.rowid OR (g.operation_token=NEW.operation_token AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_proofs p
   JOIN issue348_uat_canary_undo_ledger_proof_grants g ON g.operation_token=p.operation_token AND g.worker_version=p.worker_version
     AND g.isolation_sha256=p.isolation_sha256 AND g.binding_sha256=NEW.binding_sha256
   WHERE p.operation_token=NEW.operation_token AND p.worker_version=NEW.worker_version)
 OR (NEW.recovery_ready_stamp IS NOT NULL AND NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_releases r
   JOIN issue348_uat_canary_undo_ledger_release_grants prior ON prior.operation_token=r.operation_token AND prior.worker_version=r.worker_version
     AND prior.isolation_sha256=r.isolation_sha256 AND prior.binding_sha256=NEW.binding_sha256 AND prior.recovery_ready_stamp IS NULL
   WHERE r.operation_token=NEW.operation_token AND r.worker_version=NEW.worker_version
     AND r.ready_stamp=NEW.recovery_ready_stamp AND r.verified_at IS NULL
     AND (prior.revoked_at IS NOT NULL OR prior.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger release grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_release_grant_revoke BEFORE UPDATE ON issue348_uat_canary_undo_ledger_release_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.recovery_ready_stamp IS NOT NEW.recovery_ready_stamp OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger release grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_release_grant_no_delete BEFORE DELETE ON issue348_uat_canary_undo_ledger_release_grants
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger release grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_release_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_releases
WHEN NEW.verified_at IS NOT NULL OR EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_releases x
  WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_release_grants g
   JOIN issue348_uat_canary_undo_ledger_proofs proof ON proof.operation_token=g.operation_token AND proof.worker_version=g.worker_version
     AND proof.proof_sha256=NEW.proof_sha256
   JOIN issue348_uat_canary_undo_ledger_pauses p ON p.operation_token=proof.operation_token
   JOIN issue348_uat_canary_undo_receipts r ON r.undo_epoch_id=p.undo_epoch_id AND r.source_revision=proof.source_revision
   JOIN issue348_uat_canary_undo_pauses daily ON daily.undo_epoch_id=p.undo_epoch_id AND daily.projection='DAILY'
   JOIN issue348_uat_canary_undo_daily_releases f ON f.operation_token=daily.operation_token
     AND f.style_sha256=NEW.style_sha256 AND f.verified_at IS NOT NULL
   JOIN stable_source_revision v ON v.singleton=1 AND v.revision=r.source_revision
   JOIN stable_recovery_epochs e ON e.epoch_id=r.undo_epoch_id AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_version=2
   JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='ADMITTED'
   JOIN stable_workbook_claims c ON c.spreadsheet_id=e.spreadsheet_id AND c.operation_token=o.operation_token
     AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason IN ('ATOMIC_CANCEL_OUTCOME_UNKNOWN','UAT_UNDO_LEDGER_PROOF_PENDING')
     AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
   JOIN sync_jobs j ON j.job_id=r.undo_job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key AND j.entity_version=e.target_version
     AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.lease_token IS NULL AND j.lease_until IS NULL
   WHERE g.operation_token=NEW.operation_token AND g.worker_version=NEW.worker_version AND g.isolation_sha256=NEW.isolation_sha256
     AND g.recovery_ready_stamp IS NULL AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND p.notice_stamp<>NEW.ready_stamp)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger release invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_release_verify BEFORE UPDATE ON issue348_uat_canary_undo_ledger_releases
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.operation_token IS NOT NEW.operation_token OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.isolation_sha256 IS NOT NEW.isolation_sha256 OR OLD.proof_sha256 IS NOT NEW.proof_sha256 OR OLD.style_sha256 IS NOT NEW.style_sha256
 OR OLD.ready_stamp IS NOT NEW.ready_stamp OR OLD.created_at IS NOT NEW.created_at OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_release_grants settled
   JOIN issue348_uat_canary_undo_ledger_release_grants original ON original.operation_token=OLD.operation_token
     AND original.worker_version=OLD.worker_version AND original.isolation_sha256=OLD.isolation_sha256
   WHERE settled.operation_token=OLD.operation_token AND settled.worker_version=OLD.worker_version
     AND settled.isolation_sha256=NEW.settled_isolation_sha256 AND settled.binding_sha256=original.binding_sha256
     AND settled.revoked_at IS NULL AND settled.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND (settled.recovery_ready_stamp=OLD.ready_stamp OR
       (settled.recovery_ready_stamp IS NULL AND settled.isolation_sha256=OLD.isolation_sha256)))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pauses p
   JOIN issue348_uat_canary_undo_receipts r ON r.undo_epoch_id=p.undo_epoch_id
   JOIN stable_source_revision s ON s.singleton=1 AND s.revision=r.source_revision
   JOIN stable_recovery_operations o ON o.epoch_id=r.undo_epoch_id AND o.operation_token=p.operation_token AND o.state='VERIFIED'
   JOIN sync_jobs j ON j.job_id=r.undo_job_id AND j.status='PENDING' AND j.attempt_count=CASE p.projection WHEN 'EXPENSE_RAW' THEN 2 ELSE 3 END AND j.lease_until IS NULL AND j.lease_token IS NULL
     AND j.last_error='STABLE_CANCELLATION_STAGE_CONTINUE'
   WHERE p.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger release retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_ledger_release_no_delete BEFORE DELETE ON issue348_uat_canary_undo_ledger_releases
BEGIN SELECT RAISE(ABORT,'UAT canary Undo ledger release retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_canary_undo_detail_pause_grant_insert BEFORE INSERT ON issue348_uat_canary_undo_ledger_pause_grants
WHEN NEW.projection='DETAIL' AND NOT EXISTS(SELECT 1 FROM issue348_uat_canary_undo_ledger_pauses p
  JOIN issue348_uat_canary_undo_ledger_releases release ON release.operation_token=p.operation_token AND release.verified_at IS NOT NULL
  JOIN issue348_uat_canary_undo_ledger_release_grants g ON g.operation_token=release.operation_token
    AND g.worker_version=release.worker_version AND g.isolation_sha256=release.isolation_sha256
  JOIN stable_recovery_operations o ON o.operation_token=p.operation_token AND o.epoch_id=p.undo_epoch_id AND o.state='VERIFIED'
  WHERE p.undo_epoch_id=NEW.undo_epoch_id AND p.projection='EXPENSE_RAW' AND p.worker_version=NEW.worker_version
    AND p.prepared_at IS NOT NULL AND g.binding_sha256=NEW.binding_sha256)
BEGIN SELECT RAISE(ABORT,'UAT canary Undo DETAIL pause grant invalid'); END;
