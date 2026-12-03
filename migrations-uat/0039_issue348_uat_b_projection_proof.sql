CREATE TABLE IF NOT EXISTS issue348_uat_b_projection_proof_grants (
  grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
  send_grant_id TEXT NOT NULL REFERENCES issue348_uat_b_projection_sends(grant_id),
  binding_sha256 TEXT NOT NULL CHECK(length(binding_sha256)=64 AND binding_sha256 NOT GLOB '*[^0-9a-f]*'),
  writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256)=64 AND writer_sha256 NOT GLOB '*[^0-9a-f]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at)
);

CREATE TABLE IF NOT EXISTS issue348_uat_b_projection_proofs (
  operation_token TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_b_projection_sends(operation_token),
  grant_id TEXT NOT NULL UNIQUE REFERENCES issue348_uat_b_projection_proof_grants(grant_id),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  preimage_sha256 TEXT NOT NULL CHECK(length(preimage_sha256)=64 AND preimage_sha256 NOT GLOB '*[^0-9a-f]*'),
  proved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',proved_at) IS proved_at)
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_projection_proof_grant_insert BEFORE INSERT ON issue348_uat_b_projection_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM issue348_uat_b_projection_proof_grants WHERE rowid=NEW.rowid OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_projection_sends sent
   JOIN issue348_uat_b_projection_send_grants send ON send.grant_id=sent.grant_id AND send.binding_sha256=NEW.binding_sha256
   JOIN issue348_uat_b_projection_steps step ON step.operation_token=sent.operation_token AND step.grant_id=send.pause_grant_id
   JOIN stable_workbook_claims c ON c.operation_token=step.operation_token AND c.notice_stamp=step.paused_stamp
     AND c.notice_identity=step.notice_identity AND c.state IN ('HELD','REVIEW')
   WHERE sent.grant_id=NEW.send_grant_id AND step.released_at IS NULL)
BEGIN SELECT RAISE(ABORT,'UAT B projection proof grant invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_projection_proof_grant_revoke BEFORE UPDATE ON issue348_uat_b_projection_proof_grants
WHEN OLD.rowid IS NOT NEW.rowid OR OLD.grant_id IS NOT NEW.grant_id OR OLD.send_grant_id IS NOT NEW.send_grant_id
 OR OLD.binding_sha256 IS NOT NEW.binding_sha256 OR OLD.writer_sha256 IS NOT NEW.writer_sha256
 OR OLD.worker_version IS NOT NEW.worker_version OR OLD.expires_at IS NOT NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
BEGIN SELECT RAISE(ABORT,'UAT B projection proof grant retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_projection_proof_grant_no_delete BEFORE DELETE ON issue348_uat_b_projection_proof_grants
BEGIN SELECT RAISE(ABORT,'UAT B projection proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_projection_proof_insert BEFORE INSERT ON issue348_uat_b_projection_proofs
WHEN EXISTS(SELECT 1 FROM issue348_uat_b_projection_proofs WHERE rowid=NEW.rowid OR operation_token=NEW.operation_token OR grant_id=NEW.grant_id)
 OR NOT EXISTS(SELECT 1 FROM issue348_uat_b_projection_proof_grants grant
   JOIN issue348_uat_b_projection_sends sent ON sent.grant_id=grant.send_grant_id AND sent.operation_token=NEW.operation_token
   JOIN issue348_uat_b_projection_steps step ON step.operation_token=sent.operation_token AND step.paused_stamp IS NOT NULL
   JOIN issue348_uat_b_projection_grants pause ON pause.grant_id=step.grant_id AND pause.binding_sha256=grant.binding_sha256
   JOIN issue348_uat_b_adoption_receipts adopt ON adopt.claim_token=step.daily_token AND adopt.epoch_id=step.epoch_id
   JOIN serial_pilot_reservation_snapshots saved ON saved.audit_id=adopt.audit_id AND saved.round_id=adopt.round_id
     AND saved.job_id=adopt.job_id AND saved.source_revision=NEW.source_revision
   JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=NEW.source_revision
   JOIN sync_jobs j ON j.job_id=adopt.job_id AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW'
     AND j.serial_lease_generation=step.stage_index+2 AND j.lease_token IS NULL AND j.lease_until IS NULL
   JOIN stable_workbook_claims c ON c.operation_token=step.operation_token AND c.spreadsheet_id=saved.spreadsheet_id
     AND c.notice_stamp=step.paused_stamp AND c.notice_identity=step.notice_identity AND c.state='REVIEW'
     AND c.phase='OPERATION' AND c.review_reason='UAT_B_PROJECTION_PROOF_PENDING'
   JOIN stable_projection_writes w ON w.spreadsheet_id=c.spreadsheet_id AND w.operation_token=step.operation_token
     AND w.entity_type='EXPENSE' AND w.entity_id=CASE pause.projection WHEN 'DETAIL' THEN j.entity_key||'|'||pause.item_id ELSE j.entity_key END
     AND w.projection=pause.projection AND w.source_version=j.entity_version AND w.state='VERIFIED'
   JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id AND i.entity_type=w.entity_type
     AND i.entity_id=w.entity_id AND i.projection=w.projection AND i.sheet_id=w.sheet_id AND i.sheet_name=w.sheet_name
     AND i.source_version=w.source_version AND i.source_digest=w.source_digest AND i.preimage_digest=NEW.preimage_sha256
   WHERE grant.grant_id=NEW.grant_id AND grant.revoked_at IS NULL AND grant.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
BEGIN SELECT RAISE(ABORT,'UAT B projection proof invalid'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_b_projection_proof_no_update BEFORE UPDATE ON issue348_uat_b_projection_proofs
BEGIN SELECT RAISE(ABORT,'UAT B projection proof retained'); END;
CREATE TRIGGER IF NOT EXISTS issue348_uat_b_projection_proof_no_delete BEFORE DELETE ON issue348_uat_b_projection_proofs
BEGIN SELECT RAISE(ABORT,'UAT B projection proof retained'); END;
