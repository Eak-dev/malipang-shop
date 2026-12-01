CREATE TABLE IF NOT EXISTS issue348_uat_c_projection_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  daily_token TEXT NOT NULL REFERENCES issue348_uat_c_daily_ready_receipts(operation_token),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 0 AND 501),
  projection TEXT NOT NULL CHECK(projection IN ('EXPENSE_RAW','DETAIL','FINAL')),
  item_id TEXT CHECK(item_id IS NULL OR (length(item_id) BETWEEN 6 AND 133 AND item_id GLOB 'item_*')),
  predecessor_token TEXT NOT NULL CHECK(length(predecessor_token)=36),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at),
  CHECK((stage_index=0 AND projection='EXPENSE_RAW' AND item_id IS NULL AND predecessor_token=daily_token)
    OR (stage_index>0 AND predecessor_token<>daily_token AND (projection='DETAIL' AND item_id IS NOT NULL
      OR projection='FINAL' AND item_id IS NULL)))
);

CREATE TABLE IF NOT EXISTS issue348_uat_c_projection_steps (
  daily_token TEXT NOT NULL REFERENCES issue348_uat_c_daily_ready_receipts(operation_token),
  stage_index INTEGER NOT NULL,
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_c_projection_grants(grant_id),
  operation_token TEXT NOT NULL UNIQUE CHECK(length(operation_token)=36),
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36),
  epoch_id TEXT NOT NULL REFERENCES stable_recovery_epochs(epoch_id),
  original_ready_stamp TEXT NOT NULL CHECK(length(original_ready_stamp)=19),
  notice_identity TEXT NOT NULL CHECK(json_valid(notice_identity)),
  notice_style TEXT NOT NULL CHECK(length(notice_style)=64 AND notice_style NOT GLOB '*[^0-9a-f]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at),
  paused_stamp TEXT CHECK(paused_stamp IS NULL OR length(paused_stamp)=19),
  ready_stamp TEXT CHECK(ready_stamp IS NULL OR length(ready_stamp)=19),
  released_at TEXT CHECK(released_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',released_at) IS released_at),
  PRIMARY KEY(daily_token,stage_index),
  CHECK(released_at IS NULL OR (ready_stamp IS NOT NULL AND paused_stamp IS NOT NULL AND ready_stamp<>paused_stamp)),
  CHECK(ready_stamp IS NULL OR released_at IS NOT NULL)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_grant_insert BEFORE INSERT ON issue348_uat_c_projection_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_c_projection_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_daily_ready_receipts r
   JOIN issue348_uat_c_daily_ready_grants g ON g.grant_id=r.grant_id AND g.binding_sha256=NEW.binding_sha256
   JOIN stable_recovery_operations o ON o.operation_token=r.operation_token AND o.state='VERIFIED'
   WHERE r.operation_token=NEW.daily_token AND r.verified_at IS NOT NULL)
 OR (NEW.stage_index>0 AND NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_steps p
   WHERE p.daily_token=NEW.daily_token AND p.stage_index=NEW.stage_index-1
     AND p.operation_token=NEW.predecessor_token AND p.released_at IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'UAT C projection grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_grant_revoke BEFORE UPDATE ON issue348_uat_c_projection_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.daily_token IS NOT NEW.daily_token
 OR OLD.stage_index IS NOT NEW.stage_index OR OLD.projection IS NOT NEW.projection OR OLD.item_id IS NOT NEW.item_id
 OR OLD.predecessor_token IS NOT NEW.predecessor_token OR OLD.binding_sha256 IS NOT NEW.binding_sha256
 OR OLD.writer_sha256 IS NOT NEW.writer_sha256 OR OLD.worker_version IS NOT NEW.worker_version
 OR OLD.expires_at IS NOT NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT C projection grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_grant_no_delete BEFORE DELETE ON issue348_uat_c_projection_grants
BEGIN SELECT RAISE(ABORT,'UAT C projection grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_step_insert BEFORE INSERT ON issue348_uat_c_projection_steps
WHEN NEW.paused_stamp IS NOT NULL OR NEW.released_at IS NOT NULL OR NEW.ready_stamp IS NOT NULL
 OR EXISTS(SELECT 1 FROM issue348_uat_c_projection_steps
   WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR lease_token=NEW.lease_token OR grant_id=NEW.grant_id
     OR (daily_token=NEW.daily_token AND stage_index=NEW.stage_index))
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_c_projection_grants g
   JOIN issue348_uat_c_daily_ready_receipts r ON r.operation_token=g.daily_token AND r.verified_at IS NOT NULL
   JOIN stable_recovery_operations original ON original.operation_token=r.operation_token AND original.epoch_id=NEW.epoch_id AND original.state='VERIFIED'
   JOIN stable_recovery_epochs epoch ON epoch.epoch_id=original.epoch_id AND epoch.state='ARMED'
   JOIN issue348_uat_c_daily_pauses born ON born.operation_token=g.daily_token
   JOIN issue348_uat_c_admission_roots adoption ON adoption.audit_id=born.c_audit_id AND adoption.round_id=born.round_id
     AND adoption.binding_sha256=g.binding_sha256 AND adoption.epoch_id=epoch.epoch_id AND adoption.notice_identity=NEW.notice_identity
     AND adoption.notice_style=NEW.notice_style
   JOIN sync_jobs j ON j.job_id=adoption.job_id AND j.status='PENDING' AND j.last_error='STABLE_STAGE_CONTINUE'
     AND j.serial_provenance_version=1 AND j.serial_lease_generation=g.stage_index+1 AND j.attempt_count=g.stage_index+1
     AND j.lease_token IS NULL AND j.lease_until IS NULL
   LEFT JOIN issue348_uat_c_projection_steps p ON p.daily_token=g.daily_token AND p.stage_index=g.stage_index-1
     AND p.operation_token=g.predecessor_token AND p.released_at IS NOT NULL AND p.epoch_id=epoch.epoch_id
   WHERE g.grant_id=NEW.grant_id AND g.daily_token=NEW.daily_token AND g.stage_index=NEW.stage_index
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND NEW.original_ready_stamp=CASE g.stage_index WHEN 0 THEN r.ready_stamp ELSE p.ready_stamp END
     AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
     AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE state='ADMITTED'))
BEGIN SELECT RAISE(ABORT,'UAT C projection step invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_step_pause BEFORE UPDATE ON issue348_uat_c_projection_steps
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.daily_token IS NOT NEW.daily_token OR OLD.stage_index IS NOT NEW.stage_index
 OR OLD.grant_id IS NOT NEW.grant_id OR OLD.operation_token IS NOT NEW.operation_token OR OLD.lease_token IS NOT NEW.lease_token
 OR OLD.epoch_id IS NOT NEW.epoch_id OR OLD.original_ready_stamp IS NOT NEW.original_ready_stamp
 OR OLD.notice_identity IS NOT NEW.notice_identity OR OLD.notice_style IS NOT NEW.notice_style OR OLD.started_at IS NOT NEW.started_at
 OR NOT (
  (OLD.ready_stamp IS NEW.ready_stamp AND OLD.released_at IS NEW.released_at AND OLD.paused_stamp IS NULL AND NEW.paused_stamp IS NOT NULL
   AND EXISTS(SELECT 1 FROM issue348_uat_c_projection_grants g
   JOIN issue348_uat_c_daily_pauses born ON born.operation_token=g.daily_token
   JOIN issue348_uat_c_admission_roots a ON a.audit_id=born.c_audit_id AND a.round_id=born.round_id AND a.binding_sha256=g.binding_sha256
   JOIN stable_workbook_claims c ON c.operation_token=NEW.operation_token AND c.state='HELD'
     AND c.notice_stamp=NEW.paused_stamp AND c.notice_identity=NEW.notice_identity
   JOIN stable_recovery_operations op ON op.operation_token=c.operation_token AND op.epoch_id=NEW.epoch_id AND op.state='ADMITTED'
   JOIN stable_recovery_epochs epoch ON epoch.epoch_id=op.epoch_id AND epoch.spreadsheet_id=c.spreadsheet_id AND epoch.state='ARMED'
   JOIN sync_jobs j ON j.job_id=a.job_id AND j.status='PROCESSING' AND j.lease_token=NEW.lease_token
     AND j.serial_lease_generation=g.stage_index+2 AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
   WHERE g.grant_id=NEW.grant_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  OR (OLD.paused_stamp IS NOT NULL AND OLD.paused_stamp IS NEW.paused_stamp AND OLD.ready_stamp IS NULL AND OLD.released_at IS NULL
    AND NEW.ready_stamp IS NOT NULL AND NEW.released_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='issue348_uat_c_projection_step_release_verified')))
BEGIN SELECT RAISE(ABORT,'UAT C projection step retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_c_projection_step_no_delete BEFORE DELETE ON issue348_uat_c_projection_steps
BEGIN SELECT RAISE(ABORT,'UAT C projection step retained'); END;

CREATE VIEW IF NOT EXISTS issue348_uat_c_projection_roots AS
SELECT ready.operation_token AS daily_token,ready.ready_stamp,root.*
FROM issue348_uat_c_daily_ready_receipts ready
JOIN issue348_uat_c_daily_ready_grants granted ON granted.grant_id=ready.grant_id AND granted.recovery_stamp IS NULL
JOIN issue348_uat_c_daily_proofs proof ON proof.grant_id=granted.proof_grant_id AND proof.operation_token=ready.operation_token
  AND proof.proof_sha256=ready.proof_sha256
JOIN issue348_uat_c_daily_pauses p ON p.operation_token=ready.operation_token
JOIN issue348_uat_c_admission_roots root ON root.audit_id=p.c_audit_id AND root.round_id=p.round_id
  AND root.binding_sha256=granted.binding_sha256 AND root.source_revision=proof.source_revision
JOIN stable_recovery_operations op ON op.operation_token=ready.operation_token AND op.epoch_id=root.epoch_id AND op.state='VERIFIED'
WHERE ready.verified_at IS NOT NULL;
