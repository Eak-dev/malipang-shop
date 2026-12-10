-- A normalized parked origin preserves the native job, lease, epoch, claim,
-- initial PAUSE and pacing. Only execution evidence is inserted here.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_bridge_apply
AFTER INSERT ON serial_pilot_release_c_park_bridges
BEGIN
  INSERT INTO serial_pilot_release_c_after_b_grants
    (grant_digest,round_id,b_close_token,b_close_digest,park_bridge_digest,c_job_id,c_expense_id,c_trace_id,c_updated_at,
      c_source_revision,c_source_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
  SELECT p.grant_digest,p.round_id,NULL,NULL,p.receipt_digest,p.c_job_id,p.c_expense_id,p.c_trace_id,p.adopted_at,
    p.c_source_revision,p.c_source_digest,p.worker_version,p.reader_digest,p.external_fence_digest,g.approved_at,g.expires_at
  FROM serial_pilot_release_c_park_bridge_receipts p JOIN serial_pilot_release_c_park_bridge_grants g ON g.grant_digest=p.grant_digest
  WHERE p.round_id=NEW.round_id AND p.receipt_token=NEW.receipt_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C parked origin grant unapplied') END;

  INSERT INTO serial_pilot_release_c_after_b_reservations
    (round_id,grant_digest,b_close_token,b_close_digest,park_bridge_digest,c_job_id,c_expense_id,c_claim_token,c_epoch_id,
      c_source_revision,c_source_digest,provider_digest,receipt_digest,reserved_at)
  SELECT p.round_id,p.grant_digest,NULL,NULL,p.receipt_digest,p.c_job_id,p.c_expense_id,p.c_claim_token,p.c_epoch_id,
    p.c_source_revision,p.c_source_digest,p.park_proof_digest,p.receipt_digest,p.parked_at
  FROM serial_pilot_release_c_park_bridge_receipts p WHERE p.round_id=NEW.round_id AND p.receipt_token=NEW.receipt_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C parked origin reservation unapplied') END;

  INSERT INTO serial_pilot_release_c_after_b_adoption_grants
    (grant_digest,round_id,c_job_id,c_claim_token,c_epoch_id,reservation_digest,pause_digest,park_bridge_digest,c_source_revision,
      c_source_digest,worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
  SELECT p.grant_digest,p.round_id,p.c_job_id,p.c_claim_token,p.c_epoch_id,p.receipt_digest,NULL,p.receipt_digest,p.c_source_revision,
    p.c_source_digest,p.worker_version,native.writer_digest,p.external_fence_digest,g.approved_at,g.expires_at
  FROM serial_pilot_release_c_park_bridge_receipts p JOIN serial_pilot_release_c_park_bridge_grants g ON g.grant_digest=p.grant_digest
  JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
  WHERE p.round_id=NEW.round_id AND p.receipt_token=NEW.receipt_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C parked origin adoption grant unapplied') END;

  INSERT INTO serial_pilot_release_c_after_b_adoptions
    (round_id,grant_digest,c_job_id,c_claim_token,c_epoch_id,pause_digest,park_bridge_digest,lease_token,adopted_at,lease_until,
      pacing_admitted_ms,pacing_total_admissions,adoption_digest)
  SELECT p.round_id,p.grant_digest,p.c_job_id,p.c_claim_token,p.c_epoch_id,NULL,p.receipt_digest,p.lease_token,p.adopted_at,p.lease_until,
    p.pacing_admitted_ms,p.pacing_total_admissions,p.receipt_digest
  FROM serial_pilot_release_c_park_bridge_receipts p WHERE p.round_id=NEW.round_id AND p.receipt_token=NEW.receipt_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C parked origin adoption unapplied') END;
END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_execution_origin_seed AS
SELECT a.*,p.spreadsheet_id,p.receipt_digest,p.c_source_revision,p.c_source_digest,p.c_expense_id,p.c_trace_id,
  p.incident_fingerprint,p.job_id AS b_job_id,p.close_token,p.close_digest,p.posting_month,
  p.c_pause_stamp,p.c_pause_attempt_token,p.c_pause_request_digest,p.c_pause_dispatch_token,p.origin_notice_identity,p.notice_style_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,g.worker_version,g.writer_digest,g.external_fence_digest,g.expires_at,g.revoked_at
FROM serial_pilot_release_c_pause_positive p
JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=p.round_id AND a.c_job_id=p.c_job_id
  AND a.c_claim_token=p.c_claim_token AND a.c_epoch_id=p.c_epoch_id AND a.pause_digest=p.c_pause_digest
JOIN serial_pilot_release_c_after_b_adoption_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id AND g.c_job_id=p.c_job_id
  AND g.c_claim_token=p.c_claim_token AND g.c_epoch_id=p.c_epoch_id AND g.reservation_digest=p.receipt_digest
  AND g.pause_digest=p.c_pause_digest AND g.c_source_revision=p.c_source_revision AND g.c_source_digest=p.c_source_digest
  AND p.c_pause_verified_at<=g.approved_at AND g.approved_at<=a.adopted_at AND a.adopted_at<g.expires_at
  AND (g.revoked_at IS NULL OR a.adopted_at<=g.revoked_at)
UNION ALL
SELECT a.round_id,a.grant_digest,a.c_job_id,a.c_claim_token,a.c_epoch_id,a.park_bridge_digest AS pause_digest,
  a.park_bridge_digest,a.lease_token,a.adopted_at,a.lease_until,a.pacing_admitted_ms,a.pacing_total_admissions,a.adoption_digest,
  p.spreadsheet_id,p.receipt_digest,p.c_source_revision,p.c_source_digest,p.c_expense_id,p.c_trace_id,p.incident_fingerprint,p.b_job_id,
  NULL AS close_token,NULL AS close_digest,p.posting_month,p.origin_notice_stamp AS c_pause_stamp,
  NULL AS c_pause_attempt_token,NULL AS c_pause_request_digest,NULL AS c_pause_dispatch_token,p.origin_notice_identity,
  p.pause_style_digest AS notice_style_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,g.worker_version,g.writer_digest,g.external_fence_digest,
  g.expires_at,g.revoked_at
FROM serial_pilot_release_c_park_bridge_receipts p
JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=p.round_id AND r.park_bridge_digest=p.receipt_digest
  AND r.grant_digest=p.grant_digest AND r.c_job_id=p.c_job_id AND r.c_expense_id=p.c_expense_id
  AND r.c_claim_token=p.c_claim_token AND r.c_epoch_id=p.c_epoch_id AND r.c_source_revision=p.c_source_revision
  AND r.c_source_digest=p.c_source_digest AND r.receipt_digest=p.receipt_digest AND r.reserved_at=p.parked_at
JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=p.round_id AND a.park_bridge_digest=p.receipt_digest
  AND a.grant_digest=p.grant_digest AND a.c_job_id=p.c_job_id AND a.c_claim_token=p.c_claim_token AND a.c_epoch_id=p.c_epoch_id
  AND a.lease_token=p.lease_token AND a.adopted_at=p.adopted_at AND a.lease_until=p.lease_until AND a.adoption_digest=p.receipt_digest
  AND a.pacing_admitted_ms=p.pacing_admitted_ms AND a.pacing_total_admissions=p.pacing_total_admissions
JOIN serial_pilot_release_c_after_b_adoption_grants g ON g.grant_digest=a.grant_digest AND g.round_id=a.round_id
  AND g.park_bridge_digest=a.park_bridge_digest AND g.reservation_digest=r.receipt_digest AND g.c_job_id=a.c_job_id
  AND g.c_claim_token=a.c_claim_token AND g.c_epoch_id=a.c_epoch_id AND g.c_source_revision=r.c_source_revision AND g.c_source_digest=r.c_source_digest
  AND g.worker_version=p.worker_version AND g.external_fence_digest=p.external_fence_digest;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_execution_origins (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_after_b_adoptions(round_id),
  c_job_id TEXT NOT NULL UNIQUE,
  lineage TEXT NOT NULL CHECK(json_valid(lineage) AND json_type(lineage)='object' AND length(lineage)<=12000),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_execution_origin_snapshot AS
SELECT record.round_id,record.c_job_id,json_object(
  'round_id',record.round_id,
  'grant_digest',record.grant_digest,
  'c_job_id',record.c_job_id,
  'c_claim_token',record.c_claim_token,
  'c_epoch_id',record.c_epoch_id,
  'pause_digest',record.pause_digest,
  'park_bridge_digest',record.park_bridge_digest,
  'lease_token',record.lease_token,
  'adopted_at',record.adopted_at,
  'lease_until',record.lease_until,
  'pacing_admitted_ms',record.pacing_admitted_ms,
  'pacing_total_admissions',record.pacing_total_admissions,
  'adoption_digest',record.adoption_digest,
  'spreadsheet_id',record.spreadsheet_id,
  'receipt_digest',record.receipt_digest,
  'c_source_revision',record.c_source_revision,
  'c_source_digest',record.c_source_digest,
  'c_expense_id',record.c_expense_id,
  'c_trace_id',record.c_trace_id,
  'incident_fingerprint',record.incident_fingerprint,
  'b_job_id',record.b_job_id,
  'close_token',record.close_token,
  'close_digest',record.close_digest,
  'posting_month',record.posting_month,
  'c_pause_stamp',record.c_pause_stamp,
  'c_pause_attempt_token',record.c_pause_attempt_token,
  'c_pause_request_digest',record.c_pause_request_digest,
  'c_pause_dispatch_token',record.c_pause_dispatch_token,
  'origin_notice_identity',record.origin_notice_identity,
  'notice_style_digest',record.notice_style_digest,
  'notice_sheet_id',record.notice_sheet_id,
  'notice_sheet_name',record.notice_sheet_name,
  'daily_sheet_id',record.daily_sheet_id,
  'daily_sheet_name',record.daily_sheet_name,
  'raw_sheet_id',record.raw_sheet_id,
  'raw_sheet_name',record.raw_sheet_name,
  'detail_sheet_id',record.detail_sheet_id,
  'detail_sheet_name',record.detail_sheet_name,
  'worker_version',record.worker_version,
  'writer_digest',record.writer_digest,
  'external_fence_digest',record.external_fence_digest,
  'expires_at',record.expires_at,
  'revoked_at',record.revoked_at
) AS lineage
FROM serial_pilot_release_c_execution_origin_seed record;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_execution_origin_insert
BEFORE INSERT ON serial_pilot_release_c_execution_origins
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origins p WHERE p.rowid=NEW.rowid OR p.round_id=NEW.round_id OR p.c_job_id=NEW.c_job_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origin_snapshot canonical WHERE canonical.round_id=NEW.round_id
   AND canonical.c_job_id=NEW.c_job_id AND canonical.lineage=NEW.lineage)
BEGIN SELECT RAISE(ABORT,'release C execution origin unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_execution_origin_no_update
BEFORE UPDATE ON serial_pilot_release_c_execution_origins
BEGIN SELECT RAISE(ABORT,'release C execution origin immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_execution_origin_no_delete
BEFORE DELETE ON serial_pilot_release_c_execution_origins
BEGIN SELECT RAISE(ABORT,'release C execution origin retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_execution_origin_capture
AFTER INSERT ON serial_pilot_release_c_after_b_adoptions
BEGIN
 INSERT INTO serial_pilot_release_c_execution_origins(round_id,c_job_id,lineage)
 SELECT round_id,c_job_id,lineage FROM serial_pilot_release_c_execution_origin_snapshot WHERE round_id=NEW.round_id AND c_job_id=NEW.c_job_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C execution origin unapplied') END;
END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_apply;
CREATE TRIGGER serial_pilot_release_c_after_b_apply
AFTER INSERT ON serial_pilot_release_c_after_b_reservations
WHEN NEW.park_bridge_digest IS NULL
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
    THEN RAISE(ABORT,'release C completed-B schema unverified') END;
  INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,created_at,updated_at)
    SELECT spreadsheet_id,NEW.c_claim_token,'HELD','SERIAL_PILOT_ADOPTED',NEW.reserved_at,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C completed-B claim unapplied') END;
  INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,'ARMED','EXPENSE',NEW.c_expense_id,1,NEW.reserved_at,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C completed-B epoch unapplied') END;
  INSERT INTO continuous_normal_recovery_admissions(epoch_id,spreadsheet_id,expense_id,source_version,created_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,NEW.c_expense_id,1,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C completed-B admission unapplied') END;
END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_adoption_apply;
CREATE TRIGGER serial_pilot_release_c_after_b_adoption_apply
AFTER INSERT ON serial_pilot_release_c_after_b_adoptions
WHEN NEW.park_bridge_digest IS NULL
BEGIN
  UPDATE sync_jobs SET status='PROCESSING',attempt_count=1,last_error=NULL,updated_at=NEW.adopted_at,
    next_attempt_at=NULL,lease_token=NEW.lease_token,lease_until=NEW.lease_until
    WHERE job_id=NEW.c_job_id AND status='PENDING' AND attempt_count=0 AND lease_token IS NULL AND lease_until IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release completed-B C adoption lease unapplied') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    VALUES(NEW.c_claim_token,NEW.c_epoch_id,'ADMITTED',NEW.adopted_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release completed-B C adoption operation unapplied') END;
  UPDATE stable_workbook_claims SET notice_stamp=original.pause_stamp,notice_identity=b.origin_notice_identity,updated_at=NEW.adopted_at
    FROM serial_pilot_release_c_pause_results result JOIN serial_pilot_release_c_pause_attempts original
      ON original.c_claim_token=result.c_claim_token AND original.attempt_token=result.attempt_token
    JOIN serial_pilot_release_b_reservations b ON b.round_id=result.round_id
    WHERE result.c_claim_token=NEW.c_claim_token AND result.observation_digest=NEW.pause_digest
      AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id AND stable_workbook_claims.operation_token=NEW.c_claim_token
      AND stable_workbook_claims.state='HELD' AND stable_workbook_claims.phase='SERIAL_PILOT_ADOPTED'
      AND stable_workbook_claims.notice_stamp IS NULL AND stable_workbook_claims.notice_identity IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release completed-B C adoption notice unapplied') END;
END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_grant_guard;
CREATE TRIGGER serial_pilot_release_c_after_b_grant_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_grants
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR ((g.round_id=NEW.round_id OR g.c_job_id=NEW.c_job_id) AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_scope p WHERE p.round_id=NEW.round_id AND p.close_token=NEW.b_close_token
   AND p.close_digest=NEW.b_close_digest AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id
   AND p.c_trace_id=NEW.c_trace_id AND p.c_updated_at=NEW.c_updated_at AND p.source_revision=NEW.c_source_revision AND p.closed_at<=NEW.approved_at)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.grant_digest=NEW.grant_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id AND p.c_trace_id=NEW.c_trace_id AND p.adopted_at=NEW.c_updated_at
  AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
  AND p.worker_version=NEW.worker_version AND p.reader_digest=NEW.reader_digest AND p.external_fence_digest=NEW.external_fence_digest
  AND source.approved_at=NEW.approved_at AND source.expires_at=NEW.expires_at AND NEW.revoked_at IS NULL
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,'release C completed-B grant unverified'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_guard;
CREATE TRIGGER serial_pilot_release_c_after_b_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_reservations
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.reserved_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id OR r.grant_digest=NEW.grant_digest
   OR r.b_close_token=NEW.b_close_token OR r.b_close_digest=NEW.b_close_digest OR r.c_job_id=NEW.c_job_id OR r.c_expense_id=NEW.c_expense_id
   OR r.c_claim_token=NEW.c_claim_token OR r.c_epoch_id=NEW.c_epoch_id OR r.receipt_digest=NEW.receipt_digest)
 OR EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=NEW.c_epoch_id)
 OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=NEW.c_claim_token)
 OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=NEW.c_claim_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_authority p WHERE p.round_id=NEW.round_id AND p.close_token=NEW.b_close_token
   AND p.close_digest=NEW.b_close_digest AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id
   AND p.successor_grant_digest=NEW.grant_digest AND p.source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
   AND p.provider_digest=NEW.provider_digest AND NEW.c_claim_token NOT IN (p.operation_token,p.admission_token,p.lease_token,p.close_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs p JOIN serial_pilot_release_b_final_closes c ON c.operation_token=p.operation_token
   JOIN serial_pilot_release_b_final_proof_manifests m ON m.round_id=p.round_id AND m.operation_token=p.operation_token
     AND m.projection_manifest=p.projection_manifest
   WHERE c.round_id=NEW.round_id AND c.close_token=NEW.b_close_token AND c.close_digest=NEW.b_close_digest)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.receipt_digest=NEW.receipt_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id
  AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
  AND p.park_proof_digest=NEW.provider_digest AND p.receipt_digest=NEW.receipt_digest AND p.parked_at=NEW.reserved_at
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,'release C completed-B reservation unverified'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_adoption_grant_guard;
CREATE TRIGGER serial_pilot_release_c_after_b_adoption_grant_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_adoption_grants
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.round_id=NEW.round_id OR g.c_claim_token=NEW.c_claim_token) AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_scope p WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id
   AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.receipt_digest=NEW.reservation_digest
   AND p.c_pause_digest=NEW.pause_digest AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
   AND p.c_pause_verified_at<=NEW.approved_at)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_grants q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.grant_digest=NEW.grant_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND p.c_job_id=NEW.c_job_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.receipt_digest=NEW.reservation_digest
  AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest AND p.worker_version=NEW.worker_version
  AND p.external_fence_digest=NEW.external_fence_digest AND native.writer_digest=NEW.writer_digest
  AND source.approved_at=NEW.approved_at AND source.expires_at=NEW.expires_at AND NEW.revoked_at IS NULL
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,'release completed-B C adoption grant unverified'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_adoption_guard;
CREATE TRIGGER serial_pilot_release_c_after_b_adoption_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_adoptions
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.adopted_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR abs(unixepoch(NEW.adopted_at,'subsec')*1000-NEW.pacing_admitted_ms)>5000
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.c_job_id=NEW.c_job_id OR a.c_claim_token=NEW.c_claim_token OR a.c_epoch_id=NEW.c_epoch_id
   OR a.pause_digest=NEW.pause_digest OR a.lease_token=NEW.lease_token OR a.adoption_digest=NEW.adoption_digest)
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token=NEW.lease_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_authority p
   JOIN stable_sheet_pacing s ON s.spreadsheet_id=p.spreadsheet_id AND s.last_admission_ms=NEW.pacing_admitted_ms
     AND s.window_minute=NEW.pacing_admitted_ms/60000 AND s.reserved_units=52 AND s.total_admissions=NEW.pacing_total_admissions
   WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id
     AND p.adoption_grant_digest=NEW.grant_digest AND p.c_pause_digest=NEW.pause_digest)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.adoption_digest=NEW.adoption_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND p.c_job_id=NEW.c_job_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.lease_token=NEW.lease_token
  AND p.adopted_at=NEW.adopted_at AND p.lease_until=NEW.lease_until AND p.pacing_admitted_ms=NEW.pacing_admitted_ms
  AND p.pacing_total_admissions=NEW.pacing_total_admissions AND p.receipt_digest=NEW.adoption_digest
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,'release completed-B C adoption unverified'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_grant_update;
CREATE TRIGGER serial_pilot_release_c_after_b_grant_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.park_bridge_digest IS NOT NEW.park_bridge_digest OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.b_close_token IS NOT NEW.b_close_token OR OLD.b_close_digest IS NOT NEW.b_close_digest OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.c_expense_id<>NEW.c_expense_id OR OLD.c_trace_id<>NEW.c_trace_id OR OLD.c_updated_at<>NEW.c_updated_at
 OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C completed-B grant retained'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_adoption_grant_update;
CREATE TRIGGER serial_pilot_release_c_after_b_adoption_grant_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_adoption_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.park_bridge_digest IS NOT NEW.park_bridge_digest OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.c_job_id<>NEW.c_job_id OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_epoch_id<>NEW.c_epoch_id
 OR OLD.reservation_digest<>NEW.reservation_digest OR OLD.pause_digest IS NOT NEW.pause_digest
 OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release completed-B C adoption grant retained'); END;

DROP VIEW IF EXISTS serial_pilot_release_c_after_b_adoption_lineage;
CREATE VIEW serial_pilot_release_c_after_b_adoption_lineage AS
SELECT json_extract(origin.lineage,'$.round_id') AS round_id,
  json_extract(origin.lineage,'$.grant_digest') AS grant_digest,
  json_extract(origin.lineage,'$.c_job_id') AS c_job_id,
  json_extract(origin.lineage,'$.c_claim_token') AS c_claim_token,
  json_extract(origin.lineage,'$.c_epoch_id') AS c_epoch_id,
  json_extract(origin.lineage,'$.pause_digest') AS pause_digest,
  json_extract(origin.lineage,'$.lease_token') AS lease_token,
  json_extract(origin.lineage,'$.adopted_at') AS adopted_at,
  json_extract(origin.lineage,'$.lease_until') AS lease_until,
  json_extract(origin.lineage,'$.pacing_admitted_ms') AS pacing_admitted_ms,
  json_extract(origin.lineage,'$.pacing_total_admissions') AS pacing_total_admissions,
  json_extract(origin.lineage,'$.adoption_digest') AS adoption_digest,
  json_extract(origin.lineage,'$.spreadsheet_id') AS spreadsheet_id,
  json_extract(origin.lineage,'$.receipt_digest') AS receipt_digest,
  json_extract(origin.lineage,'$.c_source_revision') AS c_source_revision,
  json_extract(origin.lineage,'$.c_source_digest') AS c_source_digest,
  json_extract(origin.lineage,'$.c_expense_id') AS c_expense_id,
  json_extract(origin.lineage,'$.c_trace_id') AS c_trace_id,
  json_extract(origin.lineage,'$.incident_fingerprint') AS incident_fingerprint,
  json_extract(origin.lineage,'$.b_job_id') AS b_job_id,
  json_extract(origin.lineage,'$.close_token') AS close_token,
  json_extract(origin.lineage,'$.close_digest') AS close_digest,
  json_extract(origin.lineage,'$.posting_month') AS posting_month,
  json_extract(origin.lineage,'$.c_pause_stamp') AS c_pause_stamp,
  json_extract(origin.lineage,'$.c_pause_attempt_token') AS c_pause_attempt_token,
  json_extract(origin.lineage,'$.c_pause_request_digest') AS c_pause_request_digest,
  json_extract(origin.lineage,'$.c_pause_dispatch_token') AS c_pause_dispatch_token,
  json_extract(origin.lineage,'$.origin_notice_identity') AS origin_notice_identity,
  json_extract(origin.lineage,'$.notice_style_digest') AS notice_style_digest,
  json_extract(origin.lineage,'$.notice_sheet_id') AS notice_sheet_id,
  json_extract(origin.lineage,'$.notice_sheet_name') AS notice_sheet_name,
  json_extract(origin.lineage,'$.daily_sheet_id') AS daily_sheet_id,
  json_extract(origin.lineage,'$.daily_sheet_name') AS daily_sheet_name,
  json_extract(origin.lineage,'$.raw_sheet_id') AS raw_sheet_id,
  json_extract(origin.lineage,'$.raw_sheet_name') AS raw_sheet_name,
  json_extract(origin.lineage,'$.detail_sheet_id') AS detail_sheet_id,
  json_extract(origin.lineage,'$.detail_sheet_name') AS detail_sheet_name,
  json_extract(origin.lineage,'$.worker_version') AS worker_version,
  json_extract(origin.lineage,'$.writer_digest') AS writer_digest,
  json_extract(origin.lineage,'$.external_fence_digest') AS external_fence_digest,
  json_extract(origin.lineage,'$.expires_at') AS expires_at,
  grant.revoked_at
FROM serial_pilot_release_c_execution_origins origin JOIN serial_pilot_release_c_after_b_adoption_grants grant
  ON grant.grant_digest=json_extract(origin.lineage,'$.grant_digest') AND grant.round_id=origin.round_id;

DROP TRIGGER IF EXISTS serial_pilot_release_c_adoption_no_operation_update;
CREATE TRIGGER serial_pilot_release_c_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_epoch_id IN (OLD.epoch_id,NEW.epoch_id) OR p.c_claim_token IN (OLD.operation_token,NEW.operation_token)
     OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
        AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_epoch_id=OLD.epoch_id AND NEW.epoch_id=OLD.epoch_id))
BEGIN SELECT RAISE(ABORT,'release C provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_claim_update;
CREATE TRIGGER serial_pilot_release_c_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN (EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_park_reservations p ON p.c_claim_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
      OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_adoptions a ON a.round_id=p.round_id AND a.adopted_at=NEW.updated_at
     JOIN stable_recovery_operations o ON o.epoch_id=p.c_epoch_id AND o.operation_token=p.c_claim_token
       AND o.state='ADMITTED' AND o.admitted_at=a.adopted_at
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status='PROCESSING' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     WHERE p.c_claim_token=OLD.operation_token AND OLD.updated_at=p.parked_at
       AND NEW.notice_stamp=b.origin_notice_stamp AND NEW.notice_identity=b.origin_notice_identity)))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id AND NEW.spreadsheet_id=OLD.spreadsheet_id))
BEGIN SELECT RAISE(ABORT,'release C claim fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_epoch_update;
CREATE TRIGGER serial_pilot_release_c_epoch_update
BEFORE UPDATE ON stable_recovery_epochs
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p JOIN stable_recovery_epochs e ON e.epoch_id=p.c_epoch_id
  WHERE e.rowid IN (OLD.rowid,NEW.rowid) OR e.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN ('ARMED','REVIEW') AND NEW.state IN ('ARMED','REVIEW'))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_epoch_id=OLD.epoch_id AND NEW.epoch_id=OLD.epoch_id))
BEGIN SELECT RAISE(ABORT,'release C epoch fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_job_update;
CREATE TRIGGER serial_pilot_release_c_job_update
BEFORE UPDATE ON sync_jobs
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type='EXPENSE' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=0 AND OLD.last_error IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status='PROCESSING' AND NEW.attempt_count=1
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_c_adoptions a ON a.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.operation_token=p.c_claim_token AND c.state='HELD'
       AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
     WHERE p.c_job_id=OLD.job_id AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=p.c_claim_token OR o.epoch_id=p.c_epoch_id))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_job_id=OLD.job_id AND NEW.job_id=OLD.job_id))
BEGIN SELECT RAISE(ABORT,'RELEASE_B_QUEUE_FENCED'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_no_marker;
CREATE TRIGGER serial_pilot_release_c_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE NEW.operation_token=p.c_claim_token OR (NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=p.c_expense_id)))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (b.spreadsheet_id=NEW.spreadsheet_id AND (r.c_claim_token=NEW.operation_token OR r.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(r.c_expense_id)+1)=r.c_expense_id||'|')))
BEGIN SELECT RAISE(ABORT,'release C provider marker fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_no_operation;
CREATE TRIGGER serial_pilot_release_c_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
     OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
        AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token)))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_c_adoptions a ON a.round_id=p.round_id AND a.adopted_at=NEW.admitted_at
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status='PROCESSING' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.operation_token=p.c_claim_token AND c.state='HELD'
       AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
     WHERE p.c_epoch_id=NEW.epoch_id AND p.c_claim_token=NEW.operation_token)))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_epoch_id=NEW.epoch_id))
BEGIN SELECT RAISE(ABORT,'release C provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_no_projection;
CREATE TRIGGER serial_pilot_release_c_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p WHERE p.c_claim_token=NEW.operation_token
  OR (NEW.entity_type='EXPENSE' AND (p.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (b.spreadsheet_id=NEW.spreadsheet_id AND NEW.entity_type='EXPENSE' AND (r.c_claim_token=NEW.operation_token OR r.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(r.c_expense_id)+1)=r.c_expense_id||'|')))
BEGIN SELECT RAISE(ABORT,'release C provider projection fenced'); END;

DROP VIEW IF EXISTS serial_pilot_release_c_detail_continuation_hold;
CREATE VIEW serial_pilot_release_c_detail_continuation_hold AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.incident_fingerprint,p.posting_month,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,
  p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.detail_pause_stamp,p.operation_token,p.lease_token,p.lease_until,
  p.stage_index,p.first_item_id,p.admitted_at,p.pacing_total_admissions,q.proof_digest AS detail_proof_digest,
  q.preimage_digest AS detail_preimage_digest,q.verified_at AS detail_proof_verified_at,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
    THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status
FROM serial_pilot_release_c_detail_ledger_lineage p
JOIN serial_pilot_release_c_detail_proofs q ON q.operation_token=p.operation_token
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=q.operation_token AND d.prepare_token=q.prepare_token
  AND d.request_digest=q.request_digest AND d.ledger_journal_rowid=q.journal_rowid AND d.ledger_state='VERIFIED'
  AND d.ledger_journal_updated_at=q.verified_at AND d.round_id=p.round_id AND d.c_expense_id=p.c_expense_id
  AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id AND d.detail_sheet_id=p.detail_sheet_id
  AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id
JOIN serial_pilot_release_c_detail_ledger_spends sent ON sent.operation_token=d.operation_token AND sent.prepare_token=d.prepare_token
  AND sent.dispatch_token=q.dispatch_token AND sent.request_digest=q.request_digest AND d.prepared_at<=sent.started_at
JOIN serial_pilot_release_c_detail_ledger_grants writer ON writer.grant_digest=d.grant_digest AND writer.operation_token=d.operation_token
  AND writer.round_id=p.round_id AND writer.lease_token=p.lease_token AND writer.stage_index=p.stage_index AND writer.item_id=p.first_item_id
  AND writer.receipt_digest=p.receipt_digest AND writer.plan_digest=p.plan_digest AND writer.pause_digest=p.detail_pause_digest
  AND p.detail_pause_verified_at<=writer.approved_at AND writer.approved_at<=d.prepared_at AND sent.started_at<writer.expires_at
  AND (writer.revoked_at IS NULL OR sent.started_at<=writer.revoked_at) AND writer.expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_proof_grants reader ON reader.grant_digest=q.grant_digest AND reader.operation_token=p.operation_token
  AND reader.round_id=p.round_id AND reader.lease_token=p.lease_token AND reader.stage_index=p.stage_index AND reader.item_id=p.first_item_id
  AND reader.receipt_digest=p.receipt_digest AND reader.plan_digest=p.plan_digest AND reader.pause_digest=p.detail_pause_digest
  AND reader.prepare_token=q.prepare_token AND reader.dispatch_token=q.dispatch_token AND reader.request_digest=q.request_digest
  AND sent.started_at<=reader.approved_at AND (writer.revoked_at<=reader.approved_at OR writer.expires_at<=reader.approved_at)
  AND reader.approved_at<=q.verified_at AND q.verified_at<reader.expires_at AND (reader.revoked_at IS NULL OR q.verified_at<=reader.revoked_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type='EXPENSE'
  AND i.entity_id=d.entity_id AND i.projection='DETAIL' AND i.sheet_id=p.detail_sheet_id AND i.sheet_name=p.detail_sheet_name
  AND i.source_version=1 AND i.source_digest=p.c_source_digest AND i.preimage_width=26 AND i.preimage_digest=q.preimage_digest AND i.created_at=q.verified_at
WHERE (p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
    AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  )
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state='VERIFIED' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status='PROCESSING' AND q.job_id<>p.c_job_id)
    OR (q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND q.rowid<>d.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND q.rowid<>d.ledger_evidence_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>d.ledger_marker_rowid
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3);

DROP VIEW IF EXISTS serial_pilot_release_c_detail_ledger_scope;
CREATE VIEW serial_pilot_release_c_detail_ledger_scope AS
SELECT p.*,d.prepare_token AS ledger_prepare_token,d.grant_digest AS prepared_grant_digest
FROM serial_pilot_release_c_detail_ledger_lineage p
LEFT JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token
  AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id AND d.ledger_state='IN_FLIGHT'
WHERE (p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
    AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive prior WHERE prior.round_id=p.round_id
    AND prior.spreadsheet_id=p.spreadsheet_id AND prior.raw_ready_digest=p.ready_digest
    AND prior.raw_ready_status=p.raw_ready_status AND prior.raw_ready_stamp=p.raw_ready_stamp
    AND prior.raw_proof_digest=p.raw_proof_digest AND prior.c_source_revision=p.c_source_revision AND prior.c_source_digest=p.c_source_digest
    AND prior.raw_operation_token=p.raw_operation_token AND prior.raw_lease_token=p.raw_lease_token)
  )
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state='VERIFIED' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status='PROCESSING' AND q.job_id<>p.c_job_id)
    OR (q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND q.rowid<>COALESCE(d.ledger_journal_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND q.rowid<>COALESCE(d.ledger_evidence_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>COALESCE(d.ledger_marker_rowid,-1)
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3)
  AND (d.prepare_token IS NOT NULL OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations x
    WHERE x.operation_token=p.operation_token));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_pause_hold;
CREATE VIEW serial_pilot_release_c_detail_pause_hold AS
SELECT p.*
FROM serial_pilot_release_c_detail_pause_lineage p
WHERE (p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
    AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive prior WHERE prior.round_id=p.round_id
    AND prior.spreadsheet_id=p.spreadsheet_id AND prior.raw_ready_digest=p.ready_digest
    AND prior.raw_ready_status=p.raw_ready_status AND prior.raw_ready_stamp=p.raw_ready_stamp
    AND prior.raw_proof_digest=p.raw_proof_digest AND prior.c_source_revision=p.c_source_revision AND prior.c_source_digest=p.c_source_digest
    AND prior.raw_operation_token=p.raw_operation_token AND prior.raw_lease_token=p.raw_lease_token)
  )
  AND (EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state='VERIFIED' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status='PROCESSING' AND q.job_id<>p.c_job_id)
    OR (q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.operation_token=p.operation_token
    OR (q.sheet_id=p.detail_sheet_id AND substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3);

DROP VIEW IF EXISTS serial_pilot_release_c_detail_ready_hold;
CREATE VIEW serial_pilot_release_c_detail_ready_hold AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.incident_fingerprint,p.posting_month,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,
  p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.detail_pause_stamp,p.operation_token,p.lease_token,p.lease_until,
  p.stage_index,p.first_item_id,p.admitted_at,p.pacing_total_admissions,p.detail_proof_digest,p.detail_preimage_digest,
  p.detail_proof_verified_at,p.raw_proof_digest,p.ledger_request_digest,p.ledger_journal_rowid,p.grid_digest,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
    THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status
FROM serial_pilot_release_c_detail_proof_positive p
WHERE (p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
    AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  )
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state='VERIFIED' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status='PROCESSING' AND q.job_id<>p.c_job_id)
    OR (q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND q.rowid<>p.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND q.rowid<>p.ledger_evidence_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3);

DROP VIEW IF EXISTS serial_pilot_release_c_detail_recurring_hold;
CREATE VIEW serial_pilot_release_c_detail_recurring_hold AS
SELECT p.*
FROM serial_pilot_release_c_detail_recurring_lineage p
WHERE (p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
    AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
  AND (EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=p.stage_index+2
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER)))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status='PROCESSING' AND q.job_id<>p.c_job_id)
    OR (q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND q.rowid<>p.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM'
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3);

DROP VIEW IF EXISTS serial_pilot_release_c_raw_ledger_scope;
CREATE VIEW serial_pilot_release_c_raw_ledger_scope AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_source_revision,p.c_source_digest,
  p.c_claim_token,p.c_epoch_id,p.posting_month,p.origin_notice_identity,p.notice_style_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,p.proof_digest,p.preimage_digest,p.c_ready_digest,
  p.raw_receipt_digest,p.raw_pause_digest,p.raw_pause_stamp,p.raw_pause_verified_at,p.raw_operation_token,p.raw_lease_token,
  p.raw_lease_until,p.raw_admitted_at,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,p.raw_pacing_limit,
  d.grant_digest AS prepared_grant_digest,d.prepare_token AS ledger_prepare_token,d.request_digest AS ledger_request_digest
FROM serial_pilot_release_c_raw_ledger_hold p
LEFT JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id
WHERE p.raw_lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status='CONFIRMED'
    AND date(x.transaction_date,'+0 days')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type='EXPENSE' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND NOT COALESCE(q.operation_token=d.raw_operation_token AND q.spreadsheet_id=d.spreadsheet_id
      AND q.entity_type='EXPENSE' AND q.entity_id=d.c_expense_id AND q.projection='EXPENSE_RAW' AND q.source_version=1
      AND q.sheet_id=d.raw_sheet_id AND q.sheet_name=d.raw_sheet_name AND q.source_digest=d.c_source_digest
      AND q.state='IN_FLIGHT' AND q.updated_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.marker=p.marker
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token)
    AND NOT COALESCE(q.spreadsheet_id=d.spreadsheet_id AND q.sheet_id=d.raw_sheet_id AND q.marker=d.reservation_marker
      AND q.entity_id=d.c_expense_id AND q.source_version=1 AND q.operation_token=d.raw_operation_token AND q.created_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token AND q.marker=p.marker
      AND q.target_row=p.target_row AND q.before_rows=p.before_rows AND q.before_digest=p.before_digest AND q.payload_digest=p.payload_digest))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE'
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|') AND q.projection<>'DAILY')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND NOT COALESCE(q.spreadsheet_id=d.spreadsheet_id AND q.entity_id=d.c_expense_id AND q.sheet_id=d.raw_sheet_id
      AND q.sheet_name=d.raw_sheet_name AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM' AND q.source_version=1
      AND q.operation_token=d.raw_operation_token AND q.marker=d.marker AND q.target_row=d.target_row AND q.before_rows=d.before_rows
      AND q.write_mode=d.write_mode AND q.before_digest=d.before_digest AND q.payload_digest=d.payload_digest AND q.created_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

DROP VIEW IF EXISTS serial_pilot_release_c_raw_pause_pending;
CREATE VIEW serial_pilot_release_c_raw_pause_pending AS
SELECT p.round_id, p.grant_digest, p.c_job_id, p.c_claim_token, p.c_epoch_id, p.pause_digest, p.lease_token,
  p.adopted_at, p.lease_until, p.pacing_admitted_ms, p.pacing_total_admissions, p.adoption_digest,
  p.spreadsheet_id, p.receipt_digest, p.c_source_revision, p.c_source_digest, p.c_expense_id, p.c_trace_id,
  p.incident_fingerprint, p.b_job_id, p.close_token, p.close_digest, p.posting_month, p.c_pause_stamp,
  p.c_pause_attempt_token, p.c_pause_request_digest, p.c_pause_dispatch_token, p.origin_notice_identity,
  p.notice_style_digest, p.notice_sheet_id, p.notice_sheet_name, p.daily_sheet_id, p.daily_sheet_name,
  p.raw_sheet_id, p.raw_sheet_name, p.detail_sheet_id, p.detail_sheet_name, p.worker_version, p.writer_digest,
  p.external_fence_digest, p.prepare_token, p.marker, p.target_row, p.before_rows, p.before_columns, p.blank_tail,
  p.before_digest, p.payload_digest, p.request_body, p.request_digest, p.daily_grant_digest, p.daily_fence,
  p.journal_rowid, p.journal_state, p.dispatch_token, p.proof_grant_digest, p.proof_worker, p.proof_reader,
  p.proof_fence, p.preimage_digest, p.proof_digest, p.verified_at, p.c_ready_attempt_token,
  p.c_ready_dispatch_token, p.c_ready_status, p.c_ready_stamp, p.c_ready_request_body, p.c_ready_request_digest,
  p.c_ready_dispatch_grant_digest, p.c_ready_dispatch_fence, p.c_ready_observer_grant_digest,
  p.c_ready_observer_fence, p.c_ready_digest, p.c_ready_verified_at, p.c_ready_next_stage, p.raw_operation_token,
  p.raw_lease_token, p.raw_lease_until, p.raw_admitted_at, p.raw_pacing_limit, p.raw_pacing_total_admissions,
  p.raw_pacing_admitted_ms, p.raw_receipt_digest, p.raw_grant_digest, p.raw_worker, p.raw_reader, p.raw_fence
FROM serial_pilot_release_c_raw_initial p
WHERE p.raw_lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r WHERE r.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status='CONFIRMED'
    AND date(x.transaction_date,'+0 days')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type='EXPENSE' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.marker_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>p.evidence_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE'
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|') AND q.projection<>'DAILY')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token IN(p.c_claim_token,p.raw_operation_token)
    OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

DROP VIEW IF EXISTS serial_pilot_release_c_raw_pending;
CREATE VIEW serial_pilot_release_c_raw_pending AS
SELECT p.*
FROM serial_pilot_release_c_daily_ready_cursor p
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status='CONFIRMED'
    AND date(x.transaction_date,'+0 days')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.last_admission_ms=p.pacing_admitted_ms
    AND s.window_minute=p.pacing_admitted_ms/60000 AND s.reserved_units=52 AND s.total_admissions=p.pacing_total_admissions)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token<>p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid AND (q.operation_token=p.c_claim_token OR
    (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.marker_rowid AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>p.evidence_rowid AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE' AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE'
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|') AND q.projection<>'DAILY')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token=p.c_claim_token OR
    q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

DROP VIEW IF EXISTS serial_pilot_release_c_raw_proof_scope;
CREATE VIEW serial_pilot_release_c_raw_proof_scope AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_source_revision,p.c_source_digest,p.c_epoch_id,
  p.posting_month,p.origin_notice_identity,p.notice_style_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.proof_digest,p.preimage_digest,p.c_ready_digest,p.raw_receipt_digest,
  p.raw_pause_digest,p.raw_pause_stamp,p.raw_pause_verified_at,p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,
  p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,
  d.reservation_marker AS ledger_reservation_marker,d.marker AS ledger_marker,d.target_row AS ledger_target_row,
  d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,d.before_digest AS ledger_before_digest,d.grid_digest,
  d.payload_digest AS ledger_payload_digest,d.request_body,d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at,
  s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at,j.rowid AS ledger_journal_rowid
FROM serial_pilot_release_c_raw_ledger_hold p
JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id
  AND d.spreadsheet_id=p.spreadsheet_id AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest
  AND d.raw_sheet_id=p.raw_sheet_id AND d.raw_sheet_name=p.raw_sheet_name
  AND d.raw_operation_token=p.raw_operation_token AND d.raw_lease_token=p.raw_lease_token
JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=d.round_id AND s.prepare_token=d.prepare_token
  AND s.request_digest=d.request_digest AND s.started_at>=d.prepared_at AND s.started_at<p.raw_lease_until
JOIN serial_pilot_release_c_raw_ledger_grants writer ON writer.grant_digest=d.grant_digest AND writer.round_id=p.round_id
  AND writer.raw_receipt_digest=p.raw_receipt_digest AND writer.pause_digest=p.raw_pause_digest
  AND writer.operation_token=p.raw_operation_token AND writer.lease_token=p.raw_lease_token
  AND writer.approved_at>=p.raw_pause_verified_at AND writer.approved_at<=d.prepared_at
  AND s.started_at<writer.expires_at AND writer.expires_at<=p.raw_lease_until
  AND (writer.revoked_at IS NULL OR s.started_at<=writer.revoked_at)
JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type='EXPENSE' AND j.entity_id=d.c_expense_id
  AND j.projection='EXPENSE_RAW' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
  AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state='IN_FLIGHT' AND j.updated_at=d.prepared_at
WHERE (writer.revoked_at IS NOT NULL OR writer.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r WHERE r.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_prepared_rows d2 WHERE d2.round_id=p.round_id
    AND d2.grant_digest=d.grant_digest AND d2.prepare_token=d.prepare_token AND d2.request_digest=d.request_digest)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes q WHERE q.round_id=p.round_id AND q.spreadsheet_id=p.spreadsheet_id
    AND q.fingerprint=p.incident_fingerprint AND q.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status='CONFIRMED'
    AND date(x.transaction_date,'+0 days')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid NOT IN(p.journal_rowid,j.rowid)
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type='EXPENSE' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.marker=p.marker
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token)
    AND NOT (q.spreadsheet_id=d.spreadsheet_id AND q.sheet_id=d.raw_sheet_id AND q.marker=d.reservation_marker
      AND q.entity_id=d.c_expense_id AND q.source_version=1 AND q.operation_token=d.raw_operation_token AND q.created_at=d.prepared_at))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token AND q.marker=p.marker
      AND q.target_row=p.target_row AND q.before_rows=p.before_rows AND q.before_digest=p.before_digest AND q.payload_digest=p.payload_digest))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE'
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|') AND q.projection<>'DAILY')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND NOT (q.spreadsheet_id=d.spreadsheet_id AND q.entity_id=d.c_expense_id AND q.sheet_id=d.raw_sheet_id
      AND q.sheet_name=d.raw_sheet_name AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM' AND q.source_version=1
      AND q.operation_token=d.raw_operation_token AND q.marker=d.marker AND q.target_row=d.target_row AND q.before_rows=d.before_rows
      AND q.write_mode=d.write_mode AND q.before_digest=d.before_digest AND q.payload_digest=d.payload_digest AND q.created_at=d.prepared_at))
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

DROP VIEW IF EXISTS serial_pilot_release_c_raw_ready_hold;
CREATE VIEW serial_pilot_release_c_raw_ready_hold AS
SELECT h.round_id,h.spreadsheet_id,h.c_job_id,h.c_expense_id,h.c_trace_id,h.c_epoch_id,h.c_source_revision,h.c_source_digest,
  h.incident_fingerprint,h.posting_month,h.notice_sheet_id,h.notice_sheet_name,h.daily_sheet_id,h.daily_sheet_name,
  h.raw_sheet_id,h.raw_sheet_name,h.detail_sheet_id,h.detail_sheet_name,h.origin_notice_identity,h.notice_style_digest,
  h.raw_receipt_digest,h.raw_pause_digest,h.raw_pause_stamp,h.raw_operation_token,h.raw_lease_token,h.raw_lease_until,
  h.raw_pacing_admitted_ms,h.raw_pacing_total_admissions,p.raw_proof_digest,p.raw_preimage_digest,p.raw_proof_verified_at,
  p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,p.ledger_journal_rowid,p.preimage_digest,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
    THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status
FROM serial_pilot_release_c_raw_ledger_hold h
JOIN serial_pilot_release_c_raw_proof_positive p ON p.round_id=h.round_id AND p.spreadsheet_id=h.spreadsheet_id
  AND p.c_job_id=h.c_job_id AND p.c_epoch_id=h.c_epoch_id AND p.c_expense_id=h.c_expense_id AND p.c_source_revision=h.c_source_revision
  AND p.c_source_digest=h.c_source_digest AND p.proof_digest=h.proof_digest AND p.preimage_digest=h.preimage_digest
  AND p.raw_receipt_digest=h.raw_receipt_digest AND p.raw_pause_digest=h.raw_pause_digest AND p.raw_pause_stamp=h.raw_pause_stamp
  AND p.raw_operation_token=h.raw_operation_token AND p.raw_lease_token=h.raw_lease_token AND p.raw_lease_until=h.raw_lease_until
  AND p.raw_pacing_admitted_ms=h.raw_pacing_admitted_ms AND p.raw_pacing_total_admissions=h.raw_pacing_total_admissions
  AND p.origin_notice_identity=h.origin_notice_identity AND p.notice_style_digest=h.notice_style_digest
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes q WHERE q.round_id=h.round_id AND q.spreadsheet_id=h.spreadsheet_id
    AND q.fingerprint=h.incident_fingerprint AND q.source_revision=h.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=h.round_id AND m.ordinal=1 AND m.job_id=h.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=h.c_expense_id AND x.version=1 AND x.status='CONFIRMED'
    AND date(x.transaction_date,'+0 days')=x.transaction_date AND substr(x.transaction_date,1,7)=h.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=h.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=h.notice_sheet_id AND w.legacy_sheet_name=h.notice_sheet_name
    AND w.continuous_sheet_id=h.daily_sheet_id AND w.continuous_sheet_name=h.daily_sheet_name
    AND w.raw_sheet_id=h.raw_sheet_id AND w.raw_sheet_name=h.raw_sheet_name
    AND w.detail_sheet_id=h.detail_sheet_id AND w.detail_sheet_name=h.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=h.c_expense_id AND q.spreadsheet_id=h.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=h.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=h.c_epoch_id
    AND o.operation_token NOT IN(h.c_claim_token,h.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status='PROCESSING' AND q.job_id<>h.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type='EXPENSE' AND q.entity_key=h.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||h.c_expense_id||':1','EXPENSE:'||h.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid NOT IN(h.journal_rowid,p.ledger_journal_rowid)
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR (q.entity_type='EXPENSE' AND
      (q.entity_id=h.c_expense_id OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR q.entity_id=h.c_expense_id
      OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=h.c_expense_id OR substr(q.entity_key,1,length(h.c_expense_id)+1)=h.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=h.c_expense_id OR q.epoch_id=h.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=h.c_expense_id
    OR (q.spreadsheet_id=h.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=h.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3;

DROP VIEW IF EXISTS serial_pilot_release_c_raw_transition;
CREATE VIEW serial_pilot_release_c_raw_transition AS
SELECT a.*,old.c_job_id,old.c_claim_token,old.c_epoch_id,old.adopted_at,p.c_expense_id,p.reserved_at,
  original.c_trace_id,b.spreadsheet_id,b.origin_notice_identity,json_extract(origin.lineage,'$.c_pause_stamp') AS pause_stamp,result.verified_at AS ready_at
FROM serial_pilot_release_c_raw_admissions a
JOIN serial_pilot_release_c_daily_ready_results result ON result.round_id=a.round_id AND result.next_stage='EXPENSE_RAW'
JOIN serial_pilot_release_c_after_b_adoptions old ON old.round_id=a.round_id
JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=old.round_id AND p.c_claim_token=old.c_claim_token
JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
JOIN serial_pilot_release_c_execution_origins origin ON origin.round_id=old.round_id AND origin.c_job_id=old.c_job_id
JOIN stable_recovery_operations o ON o.epoch_id=old.c_epoch_id AND o.operation_token=old.c_claim_token
  AND o.state='VERIFIED' AND o.admitted_at=old.adopted_at AND o.verified_at=result.verified_at;

DROP VIEW IF EXISTS serial_pilot_release_c_after_b_adoption_catalogue;
CREATE VIEW serial_pilot_release_c_after_b_adoption_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_after_b_adoption_grants','serial_pilot_release_c_after_b_adoption_grants',
  'CREATE TABLE serial_pilot_release_c_after_b_adoption_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(round_id),
  c_job_id TEXT NOT NULL,
  c_claim_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(c_claim_token),
  c_epoch_id TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(c_epoch_id),
  reservation_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_reservations(receipt_digest),
  pause_digest TEXT REFERENCES serial_pilot_release_c_pause_results(observation_digest),
  park_bridge_digest TEXT UNIQUE CHECK(park_bridge_digest IS NULL OR (length(park_bridge_digest)=64 AND park_bridge_digest NOT GLOB ''*[^a-f0-9]*'')),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id),
  CHECK((park_bridge_digest IS NULL AND pause_digest IS NOT NULL)
    OR (park_bridge_digest IS NOT NULL AND pause_digest IS NULL))
) STRICT'),
 ('table','serial_pilot_release_c_after_b_adoptions','serial_pilot_release_c_after_b_adoptions',
  'CREATE TABLE serial_pilot_release_c_after_b_adoptions (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_after_b_reservations(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_adoption_grants(grant_digest),
  c_job_id TEXT NOT NULL UNIQUE,
  c_claim_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(c_claim_token),
  c_epoch_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_reservations(c_epoch_id),
  pause_digest TEXT UNIQUE REFERENCES serial_pilot_release_c_pause_results(observation_digest),
  park_bridge_digest TEXT UNIQUE CHECK(park_bridge_digest IS NULL OR (length(park_bridge_digest)=64 AND park_bridge_digest NOT GLOB ''*[^a-f0-9]*'')),
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36 AND lease_token<>c_claim_token),
  adopted_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',adopted_at) IS adopted_at),
  lease_until TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',adopted_at,''+15 minutes'') IS lease_until),
  pacing_admitted_ms INTEGER NOT NULL CHECK(pacing_admitted_ms>0),
  pacing_total_admissions INTEGER NOT NULL CHECK(pacing_total_admissions>0),
  adoption_digest TEXT NOT NULL UNIQUE CHECK(length(adoption_digest)=64 AND adoption_digest NOT GLOB ''*[^a-f0-9]*''),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id),
  CHECK((park_bridge_digest IS NULL AND pause_digest IS NOT NULL)
    OR (park_bridge_digest IS NOT NULL AND pause_digest IS NULL))
) STRICT'),
 ('view','serial_pilot_release_c_after_b_adoption_scope','serial_pilot_release_c_after_b_adoption_scope',
  'CREATE VIEW serial_pilot_release_c_after_b_adoption_scope AS
SELECT p.* FROM serial_pilot_release_c_pause_positive p
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_scope blank
  WHERE blank.round_id=p.round_id AND blank.spreadsheet_id=p.spreadsheet_id AND blank.c_job_id=p.c_job_id
    AND blank.c_claim_token=p.c_claim_token AND blank.c_epoch_id=p.c_epoch_id AND blank.receipt_digest=p.receipt_digest
    AND blank.c_source_revision=p.c_source_revision AND blank.c_source_digest=p.c_source_digest)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a WHERE a.round_id=p.round_id OR a.c_claim_token=p.c_claim_token)'),
 ('view','serial_pilot_release_c_after_b_adoption_authority','serial_pilot_release_c_after_b_adoption_authority',
  'CREATE VIEW serial_pilot_release_c_after_b_adoption_authority AS
SELECT p.*,g.grant_digest AS adoption_grant_digest,g.worker_version AS adoption_worker,
  g.writer_digest AS adoption_writer,g.external_fence_digest AS adoption_fence
FROM serial_pilot_release_c_after_b_adoption_scope p
JOIN serial_pilot_release_c_after_b_adoption_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id
  AND g.c_claim_token=p.c_claim_token AND g.c_epoch_id=p.c_epoch_id AND g.reservation_digest=p.receipt_digest
  AND g.pause_digest=p.c_pause_digest AND g.c_source_revision=p.c_source_revision AND g.c_source_digest=p.c_source_digest
  AND p.c_pause_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_grants other
    WHERE (other.round_id=g.round_id OR other.c_claim_token=g.c_claim_token) AND other.grant_digest<>g.grant_digest
      AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_after_b_adoption_lineage','serial_pilot_release_c_after_b_adoption_lineage',
  'CREATE VIEW serial_pilot_release_c_after_b_adoption_lineage AS
SELECT json_extract(origin.lineage,''$.round_id'') AS round_id,
  json_extract(origin.lineage,''$.grant_digest'') AS grant_digest,
  json_extract(origin.lineage,''$.c_job_id'') AS c_job_id,
  json_extract(origin.lineage,''$.c_claim_token'') AS c_claim_token,
  json_extract(origin.lineage,''$.c_epoch_id'') AS c_epoch_id,
  json_extract(origin.lineage,''$.pause_digest'') AS pause_digest,
  json_extract(origin.lineage,''$.lease_token'') AS lease_token,
  json_extract(origin.lineage,''$.adopted_at'') AS adopted_at,
  json_extract(origin.lineage,''$.lease_until'') AS lease_until,
  json_extract(origin.lineage,''$.pacing_admitted_ms'') AS pacing_admitted_ms,
  json_extract(origin.lineage,''$.pacing_total_admissions'') AS pacing_total_admissions,
  json_extract(origin.lineage,''$.adoption_digest'') AS adoption_digest,
  json_extract(origin.lineage,''$.spreadsheet_id'') AS spreadsheet_id,
  json_extract(origin.lineage,''$.receipt_digest'') AS receipt_digest,
  json_extract(origin.lineage,''$.c_source_revision'') AS c_source_revision,
  json_extract(origin.lineage,''$.c_source_digest'') AS c_source_digest,
  json_extract(origin.lineage,''$.c_expense_id'') AS c_expense_id,
  json_extract(origin.lineage,''$.c_trace_id'') AS c_trace_id,
  json_extract(origin.lineage,''$.incident_fingerprint'') AS incident_fingerprint,
  json_extract(origin.lineage,''$.b_job_id'') AS b_job_id,
  json_extract(origin.lineage,''$.close_token'') AS close_token,
  json_extract(origin.lineage,''$.close_digest'') AS close_digest,
  json_extract(origin.lineage,''$.posting_month'') AS posting_month,
  json_extract(origin.lineage,''$.c_pause_stamp'') AS c_pause_stamp,
  json_extract(origin.lineage,''$.c_pause_attempt_token'') AS c_pause_attempt_token,
  json_extract(origin.lineage,''$.c_pause_request_digest'') AS c_pause_request_digest,
  json_extract(origin.lineage,''$.c_pause_dispatch_token'') AS c_pause_dispatch_token,
  json_extract(origin.lineage,''$.origin_notice_identity'') AS origin_notice_identity,
  json_extract(origin.lineage,''$.notice_style_digest'') AS notice_style_digest,
  json_extract(origin.lineage,''$.notice_sheet_id'') AS notice_sheet_id,
  json_extract(origin.lineage,''$.notice_sheet_name'') AS notice_sheet_name,
  json_extract(origin.lineage,''$.daily_sheet_id'') AS daily_sheet_id,
  json_extract(origin.lineage,''$.daily_sheet_name'') AS daily_sheet_name,
  json_extract(origin.lineage,''$.raw_sheet_id'') AS raw_sheet_id,
  json_extract(origin.lineage,''$.raw_sheet_name'') AS raw_sheet_name,
  json_extract(origin.lineage,''$.detail_sheet_id'') AS detail_sheet_id,
  json_extract(origin.lineage,''$.detail_sheet_name'') AS detail_sheet_name,
  json_extract(origin.lineage,''$.worker_version'') AS worker_version,
  json_extract(origin.lineage,''$.writer_digest'') AS writer_digest,
  json_extract(origin.lineage,''$.external_fence_digest'') AS external_fence_digest,
  json_extract(origin.lineage,''$.expires_at'') AS expires_at,
  grant.revoked_at
FROM serial_pilot_release_c_execution_origins origin JOIN serial_pilot_release_c_after_b_adoption_grants grant
  ON grant.grant_digest=json_extract(origin.lineage,''$.grant_digest'') AND grant.round_id=origin.round_id'),
 ('view','serial_pilot_release_c_after_b_adoption_initial','serial_pilot_release_c_after_b_adoption_initial',
  'CREATE VIEW serial_pilot_release_c_after_b_adoption_initial AS
SELECT a.* FROM serial_pilot_release_c_after_b_adoption_lineage a
JOIN serial_pilot_rounds r ON r.round_id=a.round_id AND r.state=''OPEN''
JOIN stable_source_revision v ON v.singleton=1 AND v.revision=a.c_source_revision
JOIN stable_sync_cutover cut ON cut.singleton=1 AND cut.state=''ACTIVE''
JOIN continuous_daily_cutovers w ON w.spreadsheet_id=a.spreadsheet_id AND w.state=''ACTIVE''
  AND w.legacy_sheet_id=a.notice_sheet_id AND w.legacy_sheet_name=a.notice_sheet_name
  AND w.continuous_sheet_id=a.daily_sheet_id AND w.continuous_sheet_name=a.daily_sheet_name
  AND w.raw_sheet_id=a.raw_sheet_id AND w.raw_sheet_name=a.raw_sheet_name
  AND w.detail_sheet_id=a.detail_sheet_id AND w.detail_sheet_name=a.detail_sheet_name
JOIN expense_events source ON source.expense_id=a.c_expense_id AND source.version=1 AND source.status=''CONFIRMED''
  AND date(source.transaction_date,''+0 days'')=source.transaction_date AND substr(source.transaction_date,1,7)=a.posting_month
JOIN stable_recovery_epochs e ON e.epoch_id=a.c_epoch_id AND e.spreadsheet_id=a.spreadsheet_id AND e.target_type=''EXPENSE''
  AND e.target_key=a.c_expense_id AND e.target_version=1 AND e.state=''ARMED''
JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=a.c_expense_id AND j.entity_version=1
  AND j.trace_id=a.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=1 AND j.updated_at=a.adopted_at
  AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
  AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=a.adopted_at
  AND c.notice_stamp=a.c_pause_stamp AND c.notice_identity=a.origin_notice_identity
JOIN stable_recovery_operations o ON o.operation_token=a.c_claim_token AND o.epoch_id=a.c_epoch_id AND o.state=''ADMITTED''
  AND o.verified_at IS NULL AND o.admitted_at=a.adopted_at
JOIN stable_sheet_pacing p ON p.spreadsheet_id=a.spreadsheet_id AND p.last_admission_ms=a.pacing_admitted_ms
  AND p.window_minute=a.pacing_admitted_ms/60000 AND p.reserved_units=52 AND p.total_admissions=a.pacing_total_admissions
WHERE a.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'') AND a.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||a.c_expense_id||'':1'',''EXPENSE:''||a.c_expense_id||'':2''))'),
 ('trigger','serial_pilot_release_c_after_b_adoption_grant_guard','serial_pilot_release_c_after_b_adoption_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_grant_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_adoption_grants
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.round_id=NEW.round_id OR g.c_claim_token=NEW.c_claim_token) AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_scope p WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id
   AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.receipt_digest=NEW.reservation_digest
   AND p.c_pause_digest=NEW.pause_digest AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
   AND p.c_pause_verified_at<=NEW.approved_at)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_grants q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.grant_digest=NEW.grant_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND p.c_job_id=NEW.c_job_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.receipt_digest=NEW.reservation_digest
  AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest AND p.worker_version=NEW.worker_version
  AND p.external_fence_digest=NEW.external_fence_digest AND native.writer_digest=NEW.writer_digest
  AND source.approved_at=NEW.approved_at AND source.expires_at=NEW.expires_at AND NEW.revoked_at IS NULL
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption grant unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_grant_update','serial_pilot_release_c_after_b_adoption_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_grant_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_adoption_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.park_bridge_digest IS NOT NEW.park_bridge_digest OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.c_job_id<>NEW.c_job_id OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_epoch_id<>NEW.c_epoch_id
 OR OLD.reservation_digest<>NEW.reservation_digest OR OLD.pause_digest IS NOT NEW.pause_digest
 OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption grant retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_grant_no_delete','serial_pilot_release_c_after_b_adoption_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_after_b_adoption_grants
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption grant retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_guard','serial_pilot_release_c_after_b_adoptions',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_adoptions
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.adopted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR abs(unixepoch(NEW.adopted_at,''subsec'')*1000-NEW.pacing_admitted_ms)>5000
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.c_job_id=NEW.c_job_id OR a.c_claim_token=NEW.c_claim_token OR a.c_epoch_id=NEW.c_epoch_id
   OR a.pause_digest=NEW.pause_digest OR a.lease_token=NEW.lease_token OR a.adoption_digest=NEW.adoption_digest)
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token=NEW.lease_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_authority p
   JOIN stable_sheet_pacing s ON s.spreadsheet_id=p.spreadsheet_id AND s.last_admission_ms=NEW.pacing_admitted_ms
     AND s.window_minute=NEW.pacing_admitted_ms/60000 AND s.reserved_units=52 AND s.total_admissions=NEW.pacing_total_admissions
   WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id
     AND p.adoption_grant_digest=NEW.grant_digest AND p.c_pause_digest=NEW.pause_digest)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.adoption_digest=NEW.adoption_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND p.c_job_id=NEW.c_job_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.lease_token=NEW.lease_token
  AND p.adopted_at=NEW.adopted_at AND p.lease_until=NEW.lease_until AND p.pacing_admitted_ms=NEW.pacing_admitted_ms
  AND p.pacing_total_admissions=NEW.pacing_total_admissions AND p.receipt_digest=NEW.adoption_digest
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_apply','serial_pilot_release_c_after_b_adoptions',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_apply
AFTER INSERT ON serial_pilot_release_c_after_b_adoptions
WHEN NEW.park_bridge_digest IS NULL
BEGIN
  UPDATE sync_jobs SET status=''PROCESSING'',attempt_count=1,last_error=NULL,updated_at=NEW.adopted_at,
    next_attempt_at=NULL,lease_token=NEW.lease_token,lease_until=NEW.lease_until
    WHERE job_id=NEW.c_job_id AND status=''PENDING'' AND attempt_count=0 AND lease_token IS NULL AND lease_until IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release completed-B C adoption lease unapplied'') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    VALUES(NEW.c_claim_token,NEW.c_epoch_id,''ADMITTED'',NEW.adopted_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release completed-B C adoption operation unapplied'') END;
  UPDATE stable_workbook_claims SET notice_stamp=original.pause_stamp,notice_identity=b.origin_notice_identity,updated_at=NEW.adopted_at
    FROM serial_pilot_release_c_pause_results result JOIN serial_pilot_release_c_pause_attempts original
      ON original.c_claim_token=result.c_claim_token AND original.attempt_token=result.attempt_token
    JOIN serial_pilot_release_b_reservations b ON b.round_id=result.round_id
    WHERE result.c_claim_token=NEW.c_claim_token AND result.observation_digest=NEW.pause_digest
      AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id AND stable_workbook_claims.operation_token=NEW.c_claim_token
      AND stable_workbook_claims.state=''HELD'' AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED''
      AND stable_workbook_claims.notice_stamp IS NULL AND stable_workbook_claims.notice_identity IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release completed-B C adoption notice unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_no_update','serial_pilot_release_c_after_b_adoptions',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_no_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_adoptions
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption immutable''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_no_delete','serial_pilot_release_c_after_b_adoptions',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_no_delete
BEFORE DELETE ON serial_pilot_release_c_after_b_adoptions
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_no_operation_update','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_epoch_id IN (OLD.epoch_id,NEW.epoch_id) OR p.c_claim_token IN (OLD.operation_token,NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PENDING'' AND j.attempt_count=1
       AND j.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND j.updated_at=r.verified_at
       AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
     WHERE a.c_claim_token=OLD.operation_token AND a.c_epoch_id=OLD.epoch_id AND a.adopted_at=OLD.admitted_at
       AND r.verified_at=NEW.verified_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     WHERE t.next_stage=''DETAIL'' AND t.raw_operation_token=OLD.operation_token AND t.c_epoch_id=OLD.epoch_id
       AND t.raw_admitted_at=OLD.admitted_at AND t.admitted_at=NEW.verified_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.next_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.recorded_at AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     WHERE t.disposition=''DETAIL'' AND t.prior_operation_token=OLD.operation_token AND t.c_epoch_id=OLD.epoch_id
       AND t.prior_admitted_at=OLD.admitted_at AND t.recorded_at=NEW.verified_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     WHERE d.operation_token=OLD.operation_token AND d.c_epoch_id=OLD.epoch_id AND d.admitted_at=OLD.admitted_at
       AND d.verified_at=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_job_update','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type=''EXPENSE'' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.last_error IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_job_id=OLD.job_id AND p.c_expense_id=OLD.entity_key AND original.c_trace_id=OLD.trace_id AND OLD.updated_at=original.c_updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=a.c_claim_token OR o.epoch_id=a.c_epoch_id)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND OLD.attempt_count=1 AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL
   AND NEW.status=''PENDING'' AND NEW.attempt_count=1 AND NEW.last_error=''ISSUE348_RELEASE_C_RAW_READY''
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id AND a.c_job_id=OLD.job_id
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest AND original.c_trace_id=OLD.trace_id
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at AND o.verified_at IS NULL
     WHERE a.lease_token=OLD.lease_token AND a.lease_until=OLD.lease_until AND a.adopted_at=OLD.updated_at
       AND r.verified_at=NEW.updated_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=1 AND OLD.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND OLD.next_attempt_at IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status=''PROCESSING'' AND NEW.attempt_count=2
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.adopted_at
     WHERE a.c_job_id=OLD.job_id AND a.c_expense_id=OLD.entity_key AND a.c_trace_id=OLD.trace_id
       AND a.ready_at=OLD.updated_at AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.raw_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.raw_pause_verified_at
       AND c.notice_stamp=t.raw_pause_stamp AND c.notice_identity=t.origin_notice_identity
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.pacing_total_admissions
       AND s.last_admission_ms=CAST(round(unixepoch(t.admitted_at,''subsec'')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.next_stage=''DETAIL'' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND t.raw_lease_token=OLD.lease_token AND t.raw_lease_until=OLD.lease_until AND t.raw_admitted_at=OLD.updated_at
       AND t.lease_token=NEW.lease_token AND t.lease_until=NEW.lease_until AND t.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.last_error IS NULL AND NEW.last_error IS NULL
   AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.prior_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=t.prior_pause_verified_at
       AND c.notice_stamp=t.prior_pause_stamp AND c.notice_identity=t.origin_notice_identity AND c.created_at=t.reserved_at
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.prior_pacing_total_admissions+1
       AND s.last_admission_ms=CAST(round(unixepoch(t.recorded_at,''subsec'')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.disposition=''DETAIL'' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND OLD.attempt_count=t.prior_stage_index+2 AND NEW.attempt_count=t.next_stage_index+2
       AND t.prior_lease_token=OLD.lease_token AND t.prior_lease_until=OLD.lease_until AND t.prior_admitted_at=OLD.updated_at
       AND t.next_lease_token=NEW.lease_token AND t.next_lease_until=NEW.lease_until AND t.recorded_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND NEW.entity_type=OLD.entity_type AND NEW.entity_key=OLD.entity_key
   AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id AND NEW.attempt_count=OLD.attempt_count
   AND OLD.status=''PROCESSING'' AND NEW.status=''COMPLETED'' AND OLD.last_error IS NULL AND NEW.last_error IS NULL
   AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     JOIN stable_recovery_epochs e ON e.epoch_id=d.c_epoch_id AND e.state=''COMPLETE'' AND e.updated_at=d.verified_at
     JOIN stable_recovery_operations o ON o.operation_token=d.operation_token AND o.epoch_id=e.epoch_id
       AND o.state=''VERIFIED'' AND o.verified_at=d.verified_at
     WHERE d.c_job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND OLD.entity_version=1 AND d.c_expense_id=OLD.entity_key
       AND d.c_trace_id=OLD.trace_id AND OLD.attempt_count=d.item_count+2 AND OLD.updated_at=d.admitted_at
       AND d.lease_token=OLD.lease_token AND d.lease_until=OLD.lease_until AND d.verified_at=NEW.updated_at))
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_operation','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o
     WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.c_claim_token=NEW.operation_token AND a.adopted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
      OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=a.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.operation_token=NEW.operation_token AND a.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state=''VERIFIED'' AND o.admitted_at=t.raw_admitted_at AND o.verified_at=t.admitted_at
     WHERE t.next_stage=''DETAIL'' AND t.c_epoch_id=NEW.epoch_id AND t.operation_token=NEW.operation_token AND t.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.next_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.recorded_at AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state=''VERIFIED'' AND o.admitted_at=t.prior_admitted_at AND o.verified_at=t.recorded_at
     WHERE t.disposition=''DETAIL'' AND t.c_epoch_id=NEW.epoch_id AND t.next_operation_token=NEW.operation_token AND t.recorded_at=NEW.admitted_at))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_after_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_after_b_reservations p ON p.c_claim_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
      OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_pause_results result ON result.c_claim_token=a.c_claim_token AND result.observation_digest=a.pause_digest
     JOIN serial_pilot_release_c_pause_attempts original ON original.c_claim_token=result.c_claim_token AND original.attempt_token=result.attempt_token
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     WHERE a.c_claim_token=OLD.operation_token AND OLD.created_at=p.reserved_at AND OLD.updated_at=p.reserved_at
       AND NEW.updated_at=a.adopted_at AND NEW.notice_stamp=original.pause_stamp AND NEW.notice_identity=b.origin_notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE a.spreadsheet_id=OLD.spreadsheet_id AND a.c_claim_token=OLD.operation_token AND a.operation_token=NEW.operation_token
       AND a.reserved_at=OLD.created_at AND a.adopted_at=OLD.updated_at AND a.admitted_at=NEW.updated_at
       AND a.pause_stamp=OLD.notice_stamp AND a.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END')
)
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema seen
  WHERE seen.type=e.kind AND seen.name=e.name AND seen.tbl_name=e.subject AND seen.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_after_b_catalogue;
CREATE VIEW serial_pilot_release_c_after_b_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_after_b_grants','serial_pilot_release_c_after_b_grants',
  'CREATE TABLE serial_pilot_release_c_after_b_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_reservations(round_id),
  b_close_token TEXT REFERENCES serial_pilot_release_b_final_closes(close_token),
  b_close_digest TEXT REFERENCES serial_pilot_release_b_final_closes(close_digest),
  park_bridge_digest TEXT UNIQUE CHECK(park_bridge_digest IS NULL OR (length(park_bridge_digest)=64 AND park_bridge_digest NOT GLOB ''*[^a-f0-9]*'')),
  c_job_id TEXT NOT NULL,
  c_expense_id TEXT NOT NULL CHECK(length(c_expense_id) BETWEEN 1 AND 256),
  c_trace_id TEXT NOT NULL CHECK(length(c_trace_id)>0),
  c_updated_at TEXT NOT NULL CHECK(length(c_updated_at)>0),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id),
  CHECK((park_bridge_digest IS NULL AND b_close_token IS NOT NULL AND b_close_digest IS NOT NULL)
    OR (park_bridge_digest IS NOT NULL AND b_close_token IS NULL AND b_close_digest IS NULL))
) STRICT'),
 ('table','serial_pilot_release_c_after_b_reservations','serial_pilot_release_c_after_b_reservations',
  'CREATE TABLE serial_pilot_release_c_after_b_reservations (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_reservations(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_after_b_grants(grant_digest),
  b_close_token TEXT UNIQUE REFERENCES serial_pilot_release_b_final_closes(close_token),
  b_close_digest TEXT UNIQUE REFERENCES serial_pilot_release_b_final_closes(close_digest),
  park_bridge_digest TEXT UNIQUE CHECK(park_bridge_digest IS NULL OR (length(park_bridge_digest)=64 AND park_bridge_digest NOT GLOB ''*[^a-f0-9]*'')),
  c_job_id TEXT NOT NULL UNIQUE,
  c_expense_id TEXT NOT NULL UNIQUE CHECK(length(c_expense_id) BETWEEN 1 AND 256),
  c_claim_token TEXT NOT NULL UNIQUE CHECK(length(c_claim_token)=36),
  c_epoch_id TEXT NOT NULL UNIQUE CHECK(c_epoch_id=''normal_scoped348_c_''||round_id),
  c_source_revision INTEGER NOT NULL CHECK(c_source_revision>=0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  provider_digest TEXT NOT NULL CHECK(length(provider_digest)=64 AND provider_digest NOT GLOB ''*[^a-f0-9]*''),
  receipt_digest TEXT NOT NULL UNIQUE CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB ''*[^a-f0-9]*''),
  reserved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',reserved_at) IS reserved_at),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id),
  CHECK((park_bridge_digest IS NULL AND b_close_token IS NOT NULL AND b_close_digest IS NOT NULL)
    OR (park_bridge_digest IS NOT NULL AND b_close_token IS NULL AND b_close_digest IS NULL))
) STRICT'),
 ('view','serial_pilot_release_c_after_b_scope','serial_pilot_release_c_after_b_scope',
  'CREATE VIEW serial_pilot_release_c_after_b_scope AS
SELECT b.*,c.job_id AS c_job_id,c.entity_key AS c_expense_id,c.trace_id AS c_trace_id,c.updated_at AS c_updated_at
FROM serial_pilot_release_b_final_close_lineage b
JOIN serial_pilot_rounds r ON r.round_id=b.round_id AND r.state=''OPEN'' AND r.selected_count>=2
JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id AND s.spreadsheet_id=b.spreadsheet_id
  AND s.fingerprint=b.incident_fingerprint AND s.source_revision=b.source_revision
JOIN stable_source_revision v ON v.singleton=1 AND v.revision=b.source_revision
JOIN stable_sync_cutover cutover ON cutover.singleton=1 AND cutover.state=''ACTIVE''
JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.ordinal=0 AND i.job_id=b.job_id
JOIN serial_pilot_round_items next ON next.round_id=r.round_id AND next.ordinal=i.ordinal+1
JOIN sync_jobs c ON c.job_id=next.job_id AND c.entity_type=''EXPENSE'' AND c.entity_version=1
  AND c.job_id<>b.job_id AND c.entity_key<>b.expense_id AND c.status=''PENDING'' AND c.attempt_count=0
  AND c.lease_token IS NULL AND c.lease_until IS NULL AND c.last_error IS NULL
  AND (c.next_attempt_at IS NULL OR c.next_attempt_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))
JOIN expense_events expense ON expense.expense_id=c.entity_key AND expense.version=1 AND expense.status=''CONFIRMED''
  AND date(expense.transaction_date,''+0 days'')=expense.transaction_date AND substr(expense.transaction_date,1,7)=b.posting_month
JOIN expense_events previous ON previous.expense_id=b.expense_id AND previous.version=b.source_version AND previous.status=''CONFIRMED''
  AND date(previous.transaction_date,''+0 days'')=previous.transaction_date AND substr(previous.transaction_date,1,7)=b.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=b.spreadsheet_id AND post.expense_id=c.entity_key
JOIN continuous_daily_post_cutover_expenses prior ON prior.spreadsheet_id=b.spreadsheet_id AND prior.expense_id=b.expense_id
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=b.spreadsheet_id AND cut.state=''ACTIVE''
  AND cut.legacy_sheet_id=b.notice_sheet_id AND cut.legacy_sheet_name=b.notice_sheet_name
  AND cut.continuous_sheet_id=b.daily_sheet_id AND cut.continuous_sheet_name=b.daily_sheet_name
  AND cut.raw_sheet_id=b.raw_sheet_id AND cut.raw_sheet_name=b.raw_sheet_name
  AND cut.detail_sheet_id=b.detail_sheet_id AND cut.detail_sheet_name=b.detail_sheet_name
WHERE b.source_version=1 AND b.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND (SELECT count(*) FROM serial_pilot_round_items member WHERE member.round_id=r.round_id)=r.selected_count
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=b.round_id OR q.c_job_id=c.job_id OR q.c_expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations q WHERE q.round_id=b.round_id OR q.c_job_id=c.job_id OR q.c_expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims q WHERE q.spreadsheet_id=b.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.spreadsheet_id=b.spreadsheet_id
    AND (e.state IN (''ARMED'',''REVIEW'') OR (e.target_type=''EXPENSE'' AND e.target_key=c.entity_key AND e.target_version=1)))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN stable_recovery_epochs e ON e.epoch_id=o.epoch_id
    WHERE e.spreadsheet_id=b.spreadsheet_id AND o.state=''ADMITTED'')
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type=''EXPENSE'' AND pre.entity_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key IN (b.expense_id,c.entity_key) AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN
    (''EXPENSE:''||b.expense_id||'':1'',''EXPENSE:''||b.expense_id||'':2'',''EXPENSE:''||c.entity_key||'':1'',''EXPENSE:''||c.entity_key||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=c.entity_key OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id IN (c.entity_key,b.expense_id)
     OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|'' OR substr(w.entity_id,1,length(b.expense_id)+1)=b.expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=c.entity_key OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|''))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.entity_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w
    WHERE w.entity_id=c.entity_key OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|'')
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w
    WHERE w.entity_id=c.entity_key OR substr(w.entity_id,1,length(c.entity_key)+1)=c.entity_key||''|'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index i
    WHERE i.entity_key=c.entity_key OR substr(i.entity_key,1,length(c.entity_key)+1)=c.entity_key||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h WHERE h.expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence h WHERE h.expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches h WHERE h.expense_id=c.entity_key)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.entity_id IN (c.entity_key,b.expense_id)
    OR (w.spreadsheet_id=b.spreadsheet_id AND w.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=b.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_after_b_authority','serial_pilot_release_c_after_b_authority',
  'CREATE VIEW serial_pilot_release_c_after_b_authority AS
SELECT p.*,g.grant_digest AS successor_grant_digest,g.worker_version AS successor_worker,g.reader_digest AS successor_reader,
  g.external_fence_digest AS successor_fence,g.c_source_digest
FROM serial_pilot_release_c_after_b_scope p
JOIN serial_pilot_release_c_after_b_grants g ON g.round_id=p.round_id AND g.b_close_token=p.close_token AND g.b_close_digest=p.close_digest
  AND g.c_job_id=p.c_job_id AND g.c_expense_id=p.c_expense_id AND g.c_trace_id=p.c_trace_id AND g.c_updated_at=p.c_updated_at
  AND g.c_source_revision=p.source_revision AND p.closed_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants other
    WHERE (other.round_id=g.round_id OR other.c_job_id=g.c_job_id) AND other.grant_digest<>g.grant_digest
      AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_after_b_lineage','serial_pilot_release_c_after_b_lineage',
  'CREATE VIEW serial_pilot_release_c_after_b_lineage AS
SELECT p.*,r.c_job_id,r.c_expense_id,r.c_claim_token,r.c_epoch_id,r.c_source_digest,r.c_source_revision,r.receipt_digest,r.reserved_at,
  g.c_trace_id,g.c_updated_at,g.grant_digest AS successor_grant_digest,g.worker_version AS successor_worker,
  g.reader_digest AS successor_reader,g.external_fence_digest AS successor_fence
FROM serial_pilot_release_b_final_close_lineage p
JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=p.round_id AND r.b_close_token=p.close_token AND r.b_close_digest=p.close_digest
  AND r.c_source_revision=p.source_revision AND r.provider_digest=p.provider_digest
JOIN serial_pilot_release_c_after_b_grants g ON g.grant_digest=r.grant_digest AND g.round_id=r.round_id
  AND g.b_close_token=r.b_close_token AND g.b_close_digest=r.b_close_digest AND g.c_job_id=r.c_job_id AND g.c_expense_id=r.c_expense_id
  AND g.c_source_revision=r.c_source_revision AND g.c_source_digest=r.c_source_digest
  AND p.closed_at<=g.approved_at AND g.approved_at<=r.reserved_at AND r.reserved_at<g.expires_at
  AND (g.revoked_at IS NULL OR r.reserved_at<=g.revoked_at)
JOIN serial_pilot_round_items member ON member.round_id=r.round_id AND member.ordinal=1 AND member.job_id=r.c_job_id
JOIN stable_recovery_epochs e ON e.epoch_id=r.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id AND e.target_type=''EXPENSE''
  AND e.target_key=r.c_expense_id AND e.target_version=1 AND e.created_at=r.reserved_at
JOIN continuous_normal_recovery_admissions a ON a.epoch_id=e.epoch_id AND a.spreadsheet_id=e.spreadsheet_id
  AND a.expense_id=e.target_key AND a.source_version=e.target_version AND a.created_at=r.reserved_at'),
 ('trigger','serial_pilot_release_c_after_b_grant_guard','serial_pilot_release_c_after_b_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_grant_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_grants
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR ((g.round_id=NEW.round_id OR g.c_job_id=NEW.c_job_id) AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_scope p WHERE p.round_id=NEW.round_id AND p.close_token=NEW.b_close_token
   AND p.close_digest=NEW.b_close_digest AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id
   AND p.c_trace_id=NEW.c_trace_id AND p.c_updated_at=NEW.c_updated_at AND p.source_revision=NEW.c_source_revision AND p.closed_at<=NEW.approved_at)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.grant_digest=NEW.grant_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id AND p.c_trace_id=NEW.c_trace_id AND p.adopted_at=NEW.c_updated_at
  AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
  AND p.worker_version=NEW.worker_version AND p.reader_digest=NEW.reader_digest AND p.external_fence_digest=NEW.external_fence_digest
  AND source.approved_at=NEW.approved_at AND source.expires_at=NEW.expires_at AND NEW.revoked_at IS NULL
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,''release C completed-B grant unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_grant_update','serial_pilot_release_c_after_b_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_grant_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.park_bridge_digest IS NOT NEW.park_bridge_digest OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.b_close_token IS NOT NEW.b_close_token OR OLD.b_close_digest IS NOT NEW.b_close_digest OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.c_expense_id<>NEW.c_expense_id OR OLD.c_trace_id<>NEW.c_trace_id OR OLD.c_updated_at<>NEW.c_updated_at
 OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C completed-B grant retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_grant_no_delete','serial_pilot_release_c_after_b_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_after_b_grants
BEGIN SELECT RAISE(ABORT,''release C completed-B grant retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_guard','serial_pilot_release_c_after_b_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_reservations
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.reserved_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id OR r.grant_digest=NEW.grant_digest
   OR r.b_close_token=NEW.b_close_token OR r.b_close_digest=NEW.b_close_digest OR r.c_job_id=NEW.c_job_id OR r.c_expense_id=NEW.c_expense_id
   OR r.c_claim_token=NEW.c_claim_token OR r.c_epoch_id=NEW.c_epoch_id OR r.receipt_digest=NEW.receipt_digest)
 OR EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=NEW.c_epoch_id)
 OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=NEW.c_claim_token)
 OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=NEW.c_claim_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_authority p WHERE p.round_id=NEW.round_id AND p.close_token=NEW.b_close_token
   AND p.close_digest=NEW.b_close_digest AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id
   AND p.successor_grant_digest=NEW.grant_digest AND p.source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
   AND p.provider_digest=NEW.provider_digest AND NEW.c_claim_token NOT IN (p.operation_token,p.admission_token,p.lease_token,p.close_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs p JOIN serial_pilot_release_b_final_closes c ON c.operation_token=p.operation_token
   JOIN serial_pilot_release_b_final_proof_manifests m ON m.round_id=p.round_id AND m.operation_token=p.operation_token
     AND m.projection_manifest=p.projection_manifest
   WHERE c.round_id=NEW.round_id AND c.close_token=NEW.b_close_token AND c.close_digest=NEW.b_close_digest)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.receipt_digest=NEW.receipt_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id
  AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
  AND p.park_proof_digest=NEW.provider_digest AND p.receipt_digest=NEW.receipt_digest AND p.parked_at=NEW.reserved_at
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,''release C completed-B reservation unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_apply','serial_pilot_release_c_after_b_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_apply
AFTER INSERT ON serial_pilot_release_c_after_b_reservations
WHEN NEW.park_bridge_digest IS NULL
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
    THEN RAISE(ABORT,''release C completed-B schema unverified'') END;
  INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,created_at,updated_at)
    SELECT spreadsheet_id,NEW.c_claim_token,''HELD'',''SERIAL_PILOT_ADOPTED'',NEW.reserved_at,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C completed-B claim unapplied'') END;
  INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,''ARMED'',''EXPENSE'',NEW.c_expense_id,1,NEW.reserved_at,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C completed-B epoch unapplied'') END;
  INSERT INTO continuous_normal_recovery_admissions(epoch_id,spreadsheet_id,expense_id,source_version,created_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,NEW.c_expense_id,1,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C completed-B admission unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_after_b_no_update','serial_pilot_release_c_after_b_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_reservations
BEGIN SELECT RAISE(ABORT,''release C completed-B receipt immutable''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_delete','serial_pilot_release_c_after_b_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_delete
BEFORE DELETE ON serial_pilot_release_c_after_b_reservations
BEGIN SELECT RAISE(ABORT,''release C completed-B receipt retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_job_insert','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_insert
BEFORE INSERT ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_job_id=NEW.job_id OR (NEW.entity_type=''EXPENSE'' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_after_b_job_update','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type=''EXPENSE'' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.last_error IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_job_id=OLD.job_id AND p.c_expense_id=OLD.entity_key AND original.c_trace_id=OLD.trace_id AND OLD.updated_at=original.c_updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=a.c_claim_token OR o.epoch_id=a.c_epoch_id)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND OLD.attempt_count=1 AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL
   AND NEW.status=''PENDING'' AND NEW.attempt_count=1 AND NEW.last_error=''ISSUE348_RELEASE_C_RAW_READY''
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id AND a.c_job_id=OLD.job_id
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest AND original.c_trace_id=OLD.trace_id
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at AND o.verified_at IS NULL
     WHERE a.lease_token=OLD.lease_token AND a.lease_until=OLD.lease_until AND a.adopted_at=OLD.updated_at
       AND r.verified_at=NEW.updated_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=1 AND OLD.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND OLD.next_attempt_at IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status=''PROCESSING'' AND NEW.attempt_count=2
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.adopted_at
     WHERE a.c_job_id=OLD.job_id AND a.c_expense_id=OLD.entity_key AND a.c_trace_id=OLD.trace_id
       AND a.ready_at=OLD.updated_at AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.raw_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.raw_pause_verified_at
       AND c.notice_stamp=t.raw_pause_stamp AND c.notice_identity=t.origin_notice_identity
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.pacing_total_admissions
       AND s.last_admission_ms=CAST(round(unixepoch(t.admitted_at,''subsec'')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.next_stage=''DETAIL'' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND t.raw_lease_token=OLD.lease_token AND t.raw_lease_until=OLD.lease_until AND t.raw_admitted_at=OLD.updated_at
       AND t.lease_token=NEW.lease_token AND t.lease_until=NEW.lease_until AND t.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.last_error IS NULL AND NEW.last_error IS NULL
   AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.prior_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=t.prior_pause_verified_at
       AND c.notice_stamp=t.prior_pause_stamp AND c.notice_identity=t.origin_notice_identity AND c.created_at=t.reserved_at
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.prior_pacing_total_admissions+1
       AND s.last_admission_ms=CAST(round(unixepoch(t.recorded_at,''subsec'')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.disposition=''DETAIL'' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND OLD.attempt_count=t.prior_stage_index+2 AND NEW.attempt_count=t.next_stage_index+2
       AND t.prior_lease_token=OLD.lease_token AND t.prior_lease_until=OLD.lease_until AND t.prior_admitted_at=OLD.updated_at
       AND t.next_lease_token=NEW.lease_token AND t.next_lease_until=NEW.lease_until AND t.recorded_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND NEW.entity_type=OLD.entity_type AND NEW.entity_key=OLD.entity_key
   AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id AND NEW.attempt_count=OLD.attempt_count
   AND OLD.status=''PROCESSING'' AND NEW.status=''COMPLETED'' AND OLD.last_error IS NULL AND NEW.last_error IS NULL
   AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     JOIN stable_recovery_epochs e ON e.epoch_id=d.c_epoch_id AND e.state=''COMPLETE'' AND e.updated_at=d.verified_at
     JOIN stable_recovery_operations o ON o.operation_token=d.operation_token AND o.epoch_id=e.epoch_id
       AND o.state=''VERIFIED'' AND o.verified_at=d.verified_at
     WHERE d.c_job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND OLD.entity_version=1 AND d.c_expense_id=OLD.entity_key
       AND d.c_trace_id=OLD.trace_id AND OLD.attempt_count=d.item_count+2 AND OLD.updated_at=d.admitted_at
       AND d.lease_token=OLD.lease_token AND d.lease_until=OLD.lease_until AND d.verified_at=NEW.updated_at))
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_after_b_job_delete','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_delete
BEFORE DELETE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations WHERE c_job_id=OLD.job_id)
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_after_b_claim_insert','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_after_b_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE (NEW.operation_token=p.c_claim_token OR NEW.spreadsheet_id=b.spreadsheet_id)
    AND NOT (NEW.operation_token=p.c_claim_token AND NEW.spreadsheet_id=b.spreadsheet_id
      AND NEW.state=''HELD'' AND NEW.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.notice_stamp IS NULL
      AND NEW.notice_identity IS NULL AND NEW.review_reason IS NULL
      AND NEW.created_at=p.reserved_at AND NEW.updated_at=p.reserved_at
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid OR c.spreadsheet_id=b.spreadsheet_id)))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_after_b_reservations p ON p.c_claim_token=c.operation_token
   WHERE c.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_after_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_after_b_reservations p ON p.c_claim_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
      OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_pause_results result ON result.c_claim_token=a.c_claim_token AND result.observation_digest=a.pause_digest
     JOIN serial_pilot_release_c_pause_attempts original ON original.c_claim_token=result.c_claim_token AND original.attempt_token=result.attempt_token
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     WHERE a.c_claim_token=OLD.operation_token AND OLD.created_at=p.reserved_at AND OLD.updated_at=p.reserved_at
       AND NEW.updated_at=a.adopted_at AND NEW.notice_stamp=original.pause_stamp AND NEW.notice_identity=b.origin_notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE a.spreadsheet_id=OLD.spreadsheet_id AND a.c_claim_token=OLD.operation_token AND a.operation_token=NEW.operation_token
       AND a.reserved_at=OLD.created_at AND a.adopted_at=OLD.updated_at AND a.admitted_at=NEW.updated_at
       AND a.pause_stamp=OLD.notice_stamp AND a.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_after_b_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations WHERE c_claim_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_epoch_insert','stable_recovery_epochs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_epoch_insert
BEFORE INSERT ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE (NEW.epoch_id=p.c_epoch_id OR (NEW.spreadsheet_id=b.spreadsheet_id AND NEW.state IN (''ARMED'',''REVIEW'')))
    AND NOT (NEW.epoch_id=p.c_epoch_id AND NEW.spreadsheet_id=b.spreadsheet_id AND NEW.state=''ARMED''
      AND NEW.target_type=''EXPENSE'' AND NEW.target_key=p.c_expense_id AND NEW.target_version=1
      AND NEW.created_at=p.reserved_at AND NEW.updated_at=p.reserved_at
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.rowid=NEW.rowid OR e.epoch_id=p.c_epoch_id)))
 OR EXISTS(SELECT 1 FROM stable_recovery_epochs e JOIN serial_pilot_release_c_after_b_reservations p ON p.c_epoch_id=e.epoch_id
   WHERE e.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,''release C epoch fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_epoch_update','stable_recovery_epochs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_epoch_update
BEFORE UPDATE ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p JOIN stable_recovery_epochs e ON e.epoch_id=p.c_epoch_id
  WHERE e.rowid IN (OLD.rowid,NEW.rowid) OR e.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN (''ARMED'',''REVIEW'') AND NEW.state IN (''ARMED'',''REVIEW'')))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.epoch_id=OLD.epoch_id AND NEW.spreadsheet_id=OLD.spreadsheet_id
   AND NEW.target_type=OLD.target_type AND NEW.target_key=OLD.target_key AND NEW.target_version=OLD.target_version
   AND NEW.created_at=OLD.created_at AND OLD.state=''ARMED'' AND NEW.state=''COMPLETE''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     JOIN stable_recovery_operations o ON o.operation_token=d.operation_token AND o.epoch_id=d.c_epoch_id
       AND o.state=''VERIFIED'' AND o.verified_at=d.verified_at
     WHERE d.c_epoch_id=OLD.epoch_id AND d.spreadsheet_id=OLD.spreadsheet_id AND d.c_expense_id=OLD.target_key
       AND OLD.target_type=''EXPENSE'' AND OLD.target_version=1 AND d.verified_at=NEW.updated_at)
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=OLD.epoch_id AND o.state=''ADMITTED''))
BEGIN SELECT RAISE(ABORT,''release C epoch fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_operation','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o
     WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.c_claim_token=NEW.operation_token AND a.adopted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
      OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=a.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.operation_token=NEW.operation_token AND a.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state=''VERIFIED'' AND o.admitted_at=t.raw_admitted_at AND o.verified_at=t.admitted_at
     WHERE t.next_stage=''DETAIL'' AND t.c_epoch_id=NEW.epoch_id AND t.operation_token=NEW.operation_token AND t.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.next_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.recorded_at AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state=''VERIFIED'' AND o.admitted_at=t.prior_admitted_at AND o.verified_at=t.recorded_at
     WHERE t.disposition=''DETAIL'' AND t.c_epoch_id=NEW.epoch_id AND t.next_operation_token=NEW.operation_token AND t.recorded_at=NEW.admitted_at))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_claim_token=NEW.operation_token
  OR (NEW.entity_type=''EXPENSE'' AND (p.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  OR EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid AND j.operation_token=p.c_claim_token))
 AND NOT (NEW.entity_type=''EXPENSE'' AND NEW.projection=''DAILY'' AND NEW.source_version=1 AND NEW.state=''IN_FLIGHT''
   AND NOT EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid OR j.operation_token=NEW.operation_token)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=a.spreadsheet_id AND m.sheet_id=a.daily_sheet_id
       AND m.marker=d.marker AND m.entity_id=a.c_expense_id AND m.operation_token=d.c_claim_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.sheet_id=a.daily_sheet_id AND NEW.sheet_name=a.daily_sheet_name
       AND NEW.entity_id=a.c_expense_id AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.c_claim_token
       AND NEW.updated_at=d.prepared_at))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider projection fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE NEW.operation_token=p.c_claim_token OR (NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=p.c_expense_id)
    OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid=NEW.rowid AND m.operation_token=p.c_claim_token))
 AND NOT (NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid=NEW.rowid OR m.operation_token=NEW.operation_token
     OR (m.spreadsheet_id=NEW.spreadsheet_id AND m.sheet_id=NEW.sheet_id AND m.marker=NEW.marker))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.sheet_id=a.daily_sheet_id AND NEW.entity_id=a.c_expense_id
       AND NEW.source_version=1 AND NEW.operation_token=d.c_claim_token AND NEW.marker=d.marker AND NEW.created_at=d.prepared_at))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.raw_sheet_id AND NEW.marker=d.reservation_marker
       AND NEW.entity_id=d.c_expense_id AND NEW.source_version=1 AND NEW.operation_token=d.raw_operation_token
       AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider marker fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_cancel','stable_expense_cancellation_writes',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_cancel
BEFORE INSERT ON stable_expense_cancellation_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (NEW.entity_type=''EXPENSE'' AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_daily_evidence','continuous_daily_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_daily_evidence
BEFORE INSERT ON continuous_daily_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''
    OR EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid=NEW.rowid AND w.operation_token=p.c_claim_token))
 AND NOT (NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid=NEW.rowid OR w.operation_token=NEW.operation_token
     OR (w.spreadsheet_id=NEW.spreadsheet_id AND w.entity_id=NEW.entity_id))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     JOIN stable_projection_writes j ON j.spreadsheet_id=a.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=a.c_expense_id
       AND j.projection=''DAILY'' AND j.operation_token=d.c_claim_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.entity_id=a.c_expense_id AND NEW.sheet_id=a.daily_sheet_id
       AND NEW.sheet_name=a.daily_sheet_name AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest
       AND NEW.operation_token=d.c_claim_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
       AND NEW.before_rows=d.before_rows AND NEW.before_columns=d.before_columns AND NEW.before_digest=d.before_digest
       AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
       AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
       AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.claim_token OR (1 AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_notice','continuous_notice_dispatches',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_notice
BEFORE INSERT ON continuous_notice_dispatches
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.expense_id
    OR substr(NEW.expense_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_handoff','continuous_normal_notice_handoffs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_handoff
BEFORE INSERT ON continuous_normal_notice_handoffs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.expense_id
    OR substr(NEW.expense_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_final_notice','continuous_final_notice_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_final_notice
BEFORE INSERT ON continuous_final_notice_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.expense_id
    OR substr(NEW.expense_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('view','serial_pilot_release_b_protected_failures','serial_pilot_release_b_protected_failures',
  'CREATE VIEW serial_pilot_release_b_protected_failures AS
SELECT ''malipang-jobs'' AS queue_name, ''EXPENSE:''||b.expense_id||'':''||b.source_version AS job_key
FROM serial_pilot_release_b_reservations b
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=b.round_id AND r.state=''CLOSED'')
UNION ALL
SELECT ''malipang-jobs'',''EXPENSE:''||c.c_expense_id||'':1'' FROM serial_pilot_release_c_park_reservations c
UNION ALL
SELECT ''malipang-jobs'',''EXPENSE:''||c.c_expense_id||'':1'' FROM serial_pilot_release_c_after_b_reservations c'),
 ('trigger','serial_pilot_release_b_raw_claim_replace','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_raw_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a
  JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
  WHERE b.spreadsheet_id=NEW.spreadsheet_id OR a.operation_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid AND c.operation_token=a.operation_token))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=NEW.spreadsheet_id
  JOIN serial_pilot_release_b_final_closes terminal ON terminal.round_id=p.round_id AND terminal.close_token=p.b_close_token
    AND terminal.close_digest=p.b_close_digest
  WHERE p.c_claim_token=NEW.operation_token AND NEW.state=''HELD'' AND NEW.phase=''SERIAL_PILOT_ADOPTED''
    AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL AND NEW.review_reason IS NULL
    AND NEW.created_at=p.reserved_at AND NEW.updated_at=p.reserved_at
    AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c
      WHERE c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id OR c.operation_token=NEW.operation_token))
BEGIN SELECT RAISE(ABORT,''release B RAW claim fenced''); END'))
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_continuation_integrity;
CREATE VIEW serial_pilot_release_c_detail_continuation_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_detail_continuation_grants','serial_pilot_release_c_detail_continuation_grants',
  'CREATE TABLE serial_pilot_release_c_detail_continuation_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  prior_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_ready_results(operation_token),
  prior_lease_token TEXT NOT NULL CHECK(length(prior_lease_token)=36 AND prior_lease_token<>prior_operation_token),
  prior_stage_index INTEGER NOT NULL CHECK(prior_stage_index BETWEEN 1 AND 500),
  prior_item_id TEXT NOT NULL CHECK(length(prior_item_id) BETWEEN 6 AND 133 AND substr(prior_item_id,1,5)=''item_'' AND substr(prior_item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  prior_ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_ready_results(ready_digest),
  prior_proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_proofs(proof_digest),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 ('table','serial_pilot_release_c_detail_continuations','serial_pilot_release_c_detail_continuations',
  'CREATE TABLE serial_pilot_release_c_detail_continuations (
  admission_token TEXT PRIMARY KEY CHECK(length(admission_token)=36 AND admission_token NOT IN(prior_operation_token,prior_lease_token)),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_continuation_grants(grant_digest),
  prior_operation_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ready_results(operation_token),
  prior_lease_token TEXT NOT NULL CHECK(length(prior_lease_token)=36 AND prior_lease_token<>prior_operation_token),
  prior_stage_index INTEGER NOT NULL CHECK(prior_stage_index BETWEEN 1 AND 500),
  prior_item_id TEXT NOT NULL CHECK(length(prior_item_id) BETWEEN 6 AND 133 AND substr(prior_item_id,1,5)=''item_'' AND substr(prior_item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  prior_ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_ready_results(ready_digest),
  prior_proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_proofs(proof_digest),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  prior_admitted_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prior_admitted_at) IS prior_admitted_at),
  prior_lease_until TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prior_admitted_at,''+15 minutes'') IS prior_lease_until),
  prior_pacing_total_admissions INTEGER NOT NULL CHECK(prior_pacing_total_admissions>0),
  disposition TEXT NOT NULL CHECK(disposition IN (''DETAIL'',''FINAL'')),
  next_stage_index INTEGER CHECK(next_stage_index IS NULL OR (next_stage_index=prior_stage_index+1 AND next_stage_index BETWEEN 2 AND 500)),
  next_item_id TEXT CHECK(next_item_id IS NULL OR (length(next_item_id) BETWEEN 6 AND 133 AND substr(next_item_id,1,5)=''item_''
    AND substr(next_item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*'' AND next_item_id<>prior_item_id)),
  next_operation_token TEXT UNIQUE CHECK(next_operation_token IS NULL OR (length(next_operation_token)=36
    AND next_operation_token NOT IN (prior_operation_token,prior_lease_token,admission_token))),
  next_lease_token TEXT UNIQUE CHECK(next_lease_token IS NULL OR (length(next_lease_token)=36
    AND next_lease_token NOT IN (prior_operation_token,prior_lease_token,admission_token,next_operation_token))),
  next_lease_until TEXT CHECK(next_lease_until IS NULL OR strftime(''%Y-%m-%dT%H:%M:%fZ'',recorded_at,''+15 minutes'') IS next_lease_until),
  pacing_limit INTEGER CHECK(pacing_limit IS NULL OR pacing_limit BETWEEN 52 AND 60),
  continuation_digest TEXT NOT NULL UNIQUE CHECK(length(continuation_digest)=64 AND continuation_digest NOT GLOB ''*[^a-f0-9]*''),
  recorded_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',recorded_at) IS recorded_at),
  UNIQUE(round_id,prior_stage_index),
  UNIQUE(round_id,next_stage_index),
  CHECK((disposition=''DETAIL'' AND next_stage_index IS NOT NULL AND next_item_id IS NOT NULL AND next_operation_token IS NOT NULL
        AND next_lease_token IS NOT NULL AND next_lease_until IS NOT NULL AND pacing_limit IS NOT NULL)
    OR (disposition=''FINAL'' AND next_stage_index IS NULL AND next_item_id IS NULL AND next_operation_token IS NULL
        AND next_lease_token IS NULL AND next_lease_until IS NULL AND pacing_limit IS NULL))
) STRICT'),
 ('view','serial_pilot_release_c_detail_continuation_hold','serial_pilot_release_c_detail_continuation_hold',
  'CREATE VIEW serial_pilot_release_c_detail_continuation_hold AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.incident_fingerprint,p.posting_month,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,
  p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.detail_pause_stamp,p.operation_token,p.lease_token,p.lease_until,
  p.stage_index,p.first_item_id,p.admitted_at,p.pacing_total_admissions,q.proof_digest AS detail_proof_digest,
  q.preimage_digest AS detail_preimage_digest,q.verified_at AS detail_proof_verified_at,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
    THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_c_detail_ledger_lineage p
JOIN serial_pilot_release_c_detail_proofs q ON q.operation_token=p.operation_token
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=q.operation_token AND d.prepare_token=q.prepare_token
  AND d.request_digest=q.request_digest AND d.ledger_journal_rowid=q.journal_rowid AND d.ledger_state=''VERIFIED''
  AND d.ledger_journal_updated_at=q.verified_at AND d.round_id=p.round_id AND d.c_expense_id=p.c_expense_id
  AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id AND d.detail_sheet_id=p.detail_sheet_id
  AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id
JOIN serial_pilot_release_c_detail_ledger_spends sent ON sent.operation_token=d.operation_token AND sent.prepare_token=d.prepare_token
  AND sent.dispatch_token=q.dispatch_token AND sent.request_digest=q.request_digest AND d.prepared_at<=sent.started_at
JOIN serial_pilot_release_c_detail_ledger_grants writer ON writer.grant_digest=d.grant_digest AND writer.operation_token=d.operation_token
  AND writer.round_id=p.round_id AND writer.lease_token=p.lease_token AND writer.stage_index=p.stage_index AND writer.item_id=p.first_item_id
  AND writer.receipt_digest=p.receipt_digest AND writer.plan_digest=p.plan_digest AND writer.pause_digest=p.detail_pause_digest
  AND p.detail_pause_verified_at<=writer.approved_at AND writer.approved_at<=d.prepared_at AND sent.started_at<writer.expires_at
  AND (writer.revoked_at IS NULL OR sent.started_at<=writer.revoked_at) AND writer.expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_proof_grants reader ON reader.grant_digest=q.grant_digest AND reader.operation_token=p.operation_token
  AND reader.round_id=p.round_id AND reader.lease_token=p.lease_token AND reader.stage_index=p.stage_index AND reader.item_id=p.first_item_id
  AND reader.receipt_digest=p.receipt_digest AND reader.plan_digest=p.plan_digest AND reader.pause_digest=p.detail_pause_digest
  AND reader.prepare_token=q.prepare_token AND reader.dispatch_token=q.dispatch_token AND reader.request_digest=q.request_digest
  AND sent.started_at<=reader.approved_at AND (writer.revoked_at<=reader.approved_at OR writer.expires_at<=reader.approved_at)
  AND reader.approved_at<=q.verified_at AND q.verified_at<reader.expires_at AND (reader.revoked_at IS NULL OR q.verified_at<=reader.revoked_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=''EXPENSE''
  AND i.entity_id=d.entity_id AND i.projection=''DETAIL'' AND i.sheet_id=p.detail_sheet_id AND i.sheet_name=p.detail_sheet_name
  AND i.source_version=1 AND i.source_digest=p.c_source_digest AND i.preimage_width=26 AND i.preimage_digest=q.preimage_digest AND i.created_at=q.verified_at
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  )
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>d.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>d.ledger_evidence_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>d.ledger_marker_rowid
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_detail_continuation_scope','serial_pilot_release_c_detail_continuation_scope',
  'CREATE VIEW serial_pilot_release_c_detail_continuation_scope AS
SELECT h.*,r.ready_digest AS prior_ready_digest,r.verified_at AS ready_verified_at,
  s.ready_status,s.ready_stamp,p.item_count,p.plan_json,
  CASE WHEN h.stage_index<p.item_count THEN ''DETAIL'' ELSE ''FINAL'' END AS disposition,
  CASE WHEN h.stage_index<p.item_count THEN h.stage_index+1 END AS next_stage_index,
  CASE WHEN h.stage_index<p.item_count THEN json_extract(p.plan_json,''$[''||h.stage_index||'']'') END AS next_item_id
FROM serial_pilot_release_c_detail_continuation_hold h
JOIN serial_pilot_release_c_detail_plans p ON p.round_id=h.round_id AND p.plan_digest=h.plan_digest AND p.receipt_digest=h.receipt_digest
  AND h.stage_index BETWEEN 1 AND p.item_count AND json_extract(p.plan_json,''$[''||(h.stage_index-1)||'']'')=h.first_item_id
JOIN serial_pilot_release_c_detail_ready_results r ON r.operation_token=h.operation_token
JOIN serial_pilot_release_c_detail_ready_spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at AND s.round_id=h.round_id AND s.lease_token=h.lease_token
  AND s.stage_index=h.stage_index AND s.item_id=h.first_item_id AND s.proof_digest=h.detail_proof_digest AND s.receipt_digest=h.receipt_digest
  AND s.plan_digest=h.plan_digest AND s.pause_digest=h.detail_pause_digest AND s.prepared_at>=h.detail_proof_verified_at
  AND s.dispatch_expires_at<=h.lease_until AND s.ready_status=h.next_ready_status
JOIN serial_pilot_release_c_detail_ready_grants reader ON reader.grant_digest=r.observation_grant_digest
  AND reader.operation_token=s.operation_token AND reader.round_id=s.round_id AND reader.lease_token=s.lease_token
  AND reader.stage_index=s.stage_index AND reader.item_id=s.item_id AND reader.receipt_digest=s.receipt_digest
  AND reader.plan_digest=s.plan_digest AND reader.pause_digest=s.pause_digest AND reader.proof_digest=s.proof_digest
  AND reader.mode=''OBSERVE'' AND reader.observer_attempt_token=s.attempt_token AND reader.grant_digest<>s.dispatch_grant_digest
  AND s.started_at<=reader.approved_at AND (s.dispatch_revoked_at<=reader.approved_at OR s.dispatch_expires_at<=reader.approved_at)
  AND reader.approved_at<=r.verified_at AND r.verified_at<reader.expires_at AND (reader.revoked_at IS NULL OR r.verified_at<=reader.revoked_at)
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n
    WHERE n.prior_operation_token=h.operation_token OR (n.round_id=h.round_id AND n.prior_stage_index=h.stage_index))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=h.c_expense_id OR substr(q.entity_key,1,length(h.c_expense_id)+1)=h.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations q WHERE q.round_id=h.round_id AND q.operation_token<>h.operation_token)'),
 ('view','serial_pilot_release_c_detail_continuation_authority','serial_pilot_release_c_detail_continuation_authority',
  'CREATE VIEW serial_pilot_release_c_detail_continuation_authority AS
SELECT h.*,g.grant_digest AS continuation_grant_digest,g.worker_version AS continuation_worker,
  g.reader_digest AS continuation_reader,g.external_fence_digest AS continuation_fence
FROM serial_pilot_release_c_detail_continuation_scope h
JOIN serial_pilot_release_c_detail_continuation_grants g ON g.prior_operation_token=h.operation_token AND g.round_id=h.round_id
  AND g.prior_lease_token=h.lease_token AND g.prior_stage_index=h.stage_index AND g.prior_item_id=h.first_item_id
  AND g.prior_ready_digest=h.prior_ready_digest AND g.prior_proof_digest=h.detail_proof_digest
  AND g.receipt_digest=h.receipt_digest AND g.plan_digest=h.plan_digest AND h.ready_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_grants other WHERE other.prior_operation_token=g.prior_operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_detail_continuation_intents','serial_pilot_release_c_detail_continuation_intents',
  'CREATE VIEW serial_pilot_release_c_detail_continuation_intents AS
SELECT n.*,b.spreadsheet_id,b.origin_notice_identity,c.c_job_id,c.c_expense_id,c.c_epoch_id,c.c_source_revision,c.c_source_digest,
  c.reserved_at,original.c_trace_id,paused.verified_at AS prior_pause_verified_at,attempt.pause_stamp AS prior_pause_stamp
FROM serial_pilot_release_c_detail_continuations n
JOIN serial_pilot_release_c_after_b_reservations c ON c.round_id=n.round_id
JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=c.grant_digest AND original.c_job_id=c.c_job_id
JOIN serial_pilot_release_b_reservations b ON b.round_id=n.round_id
JOIN serial_pilot_release_c_detail_pause_results paused ON paused.operation_token=n.prior_operation_token
JOIN serial_pilot_release_c_detail_pause_attempts attempt ON attempt.operation_token=paused.operation_token AND attempt.attempt_token=paused.attempt_token'),
 ('view','serial_pilot_release_c_detail_continuation_receipts','serial_pilot_release_c_detail_continuation_receipts',
  'CREATE VIEW serial_pilot_release_c_detail_continuation_receipts AS
SELECT n.*,g.worker_version AS continuation_worker,g.reader_digest AS continuation_reader,
  g.external_fence_digest AS continuation_fence,g.expires_at AS continuation_expires_at,g.revoked_at AS continuation_revoked_at
FROM serial_pilot_release_c_detail_continuation_intents n
JOIN serial_pilot_release_c_detail_continuation_grants g ON g.grant_digest=n.grant_digest AND g.prior_operation_token=n.prior_operation_token
  AND g.round_id=n.round_id AND g.prior_lease_token=n.prior_lease_token AND g.prior_stage_index=n.prior_stage_index
  AND g.prior_item_id=n.prior_item_id AND g.prior_ready_digest=n.prior_ready_digest AND g.prior_proof_digest=n.prior_proof_digest
  AND g.receipt_digest=n.receipt_digest AND g.plan_digest=n.plan_digest AND g.approved_at<=n.recorded_at AND n.recorded_at<g.expires_at
  AND (g.revoked_at IS NULL OR n.recorded_at<=g.revoked_at)
JOIN serial_pilot_release_c_detail_ready_results r ON r.operation_token=n.prior_operation_token AND r.ready_digest=n.prior_ready_digest
  AND r.verified_at<=g.approved_at
JOIN serial_pilot_release_c_detail_proofs p ON p.operation_token=n.prior_operation_token AND p.proof_digest=n.prior_proof_digest
WHERE (n.disposition=''FINAL'' OR EXISTS(SELECT 1 FROM stable_recovery_operations old JOIN stable_recovery_operations new
  ON new.epoch_id=old.epoch_id AND new.operation_token=n.next_operation_token AND new.admitted_at=n.recorded_at
    AND ((new.state=''ADMITTED'' AND new.verified_at IS NULL) OR (new.state=''VERIFIED'' AND new.verified_at>=n.recorded_at))
  WHERE old.epoch_id=n.c_epoch_id AND old.operation_token=n.prior_operation_token AND old.admitted_at=n.prior_admitted_at
    AND old.state=''VERIFIED'' AND old.verified_at=n.recorded_at))'),
 ('view','serial_pilot_release_c_detail_final_cursors','serial_pilot_release_c_detail_final_cursors',
  'CREATE VIEW serial_pilot_release_c_detail_final_cursors AS
SELECT n.*
FROM serial_pilot_release_c_detail_continuation_receipts n
JOIN serial_pilot_release_c_detail_plans p ON p.round_id=n.round_id AND p.plan_digest=n.plan_digest
  AND p.receipt_digest=n.receipt_digest AND p.item_count=n.prior_stage_index AND p.item_count>0
WHERE n.disposition=''FINAL''
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_current h WHERE h.operation_token=n.prior_operation_token
    AND h.lease_token=n.prior_lease_token AND h.detail_ready_digest=n.prior_ready_digest
    AND h.detail_proof_digest=n.prior_proof_digest AND h.stage_index=n.prior_stage_index AND h.first_item_id=n.prior_item_id
    AND h.pacing_total_admissions=n.prior_pacing_total_admissions AND h.admitted_at=n.prior_admitted_at)'),
 ('trigger','serial_pilot_release_c_detail_continuation_grant_guard','serial_pilot_release_c_detail_continuation_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_continuation_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.prior_operation_token=NEW.prior_operation_token OR (g.round_id=NEW.round_id AND g.prior_stage_index=NEW.prior_stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,lease_token,stage_index,first_item_id,prior_ready_digest,detail_proof_digest,receipt_digest,plan_digest,ready_verified_at
     FROM serial_pilot_release_c_detail_continuation_scope WHERE operation_token=NEW.prior_operation_token)
   SELECT 1 FROM live p WHERE p.round_id=NEW.round_id AND p.lease_token=NEW.prior_lease_token AND p.stage_index=NEW.prior_stage_index
     AND p.first_item_id=NEW.prior_item_id AND p.prior_ready_digest=NEW.prior_ready_digest AND p.detail_proof_digest=NEW.prior_proof_digest
     AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest AND p.ready_verified_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release C DETAIL continuation grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_grant_update','serial_pilot_release_c_detail_continuation_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_continuation_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.prior_operation_token<>NEW.prior_operation_token OR OLD.prior_lease_token<>NEW.prior_lease_token
 OR OLD.prior_stage_index<>NEW.prior_stage_index OR OLD.prior_item_id<>NEW.prior_item_id
 OR OLD.prior_ready_digest<>NEW.prior_ready_digest OR OLD.prior_proof_digest<>NEW.prior_proof_digest
 OR OLD.receipt_digest<>NEW.receipt_digest OR OLD.plan_digest<>NEW.plan_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DETAIL continuation grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_grant_no_delete','serial_pilot_release_c_detail_continuation_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_continuation_grants
BEGIN SELECT RAISE(ABORT,''release C DETAIL continuation grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_guard','serial_pilot_release_c_detail_continuations',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_guard
BEFORE INSERT ON serial_pilot_release_c_detail_continuations
WHEN NEW.recorded_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.rowid=NEW.rowid OR n.grant_digest=NEW.grant_digest
   OR n.prior_operation_token=NEW.prior_operation_token OR n.continuation_digest=NEW.continuation_digest
   OR (n.round_id=NEW.round_id AND n.prior_stage_index=NEW.prior_stage_index)
   OR n.admission_token IN (NEW.admission_token,NEW.next_operation_token,NEW.next_lease_token)
   OR n.next_operation_token IN (NEW.admission_token,NEW.next_operation_token,NEW.next_lease_token)
   OR n.next_lease_token IN (NEW.admission_token,NEW.next_operation_token,NEW.next_lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token IN (NEW.admission_token,NEW.next_operation_token,NEW.next_lease_token))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token IN (NEW.admission_token,NEW.next_operation_token,NEW.next_lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.lease_token IN (NEW.admission_token,NEW.next_operation_token,NEW.next_lease_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans p
   WHERE p.admission_token IN (NEW.admission_token,NEW.next_operation_token,NEW.next_lease_token)
      OR p.operation_token IN (NEW.admission_token,NEW.next_operation_token,NEW.next_lease_token)
      OR p.lease_token IN (NEW.admission_token,NEW.next_operation_token,NEW.next_lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_integrity)
BEGIN SELECT RAISE(ABORT,''release C DETAIL continuation unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_authority_guard','serial_pilot_release_c_detail_continuations',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_authority_guard
BEFORE INSERT ON serial_pilot_release_c_detail_continuations
WHEN NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,continuation_grant_digest,lease_token,stage_index,first_item_id,prior_ready_digest,detail_proof_digest,
       receipt_digest,plan_digest,admitted_at,lease_until,pacing_total_admissions,disposition,next_stage_index,next_item_id
     FROM serial_pilot_release_c_detail_continuation_authority WHERE operation_token=NEW.prior_operation_token)
   SELECT 1 FROM live p WHERE p.round_id=NEW.round_id AND p.continuation_grant_digest=NEW.grant_digest AND p.lease_token=NEW.prior_lease_token
     AND p.stage_index=NEW.prior_stage_index AND p.first_item_id=NEW.prior_item_id AND p.prior_ready_digest=NEW.prior_ready_digest
     AND p.detail_proof_digest=NEW.prior_proof_digest AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest
     AND p.admitted_at=NEW.prior_admitted_at AND p.lease_until=NEW.prior_lease_until
     AND p.pacing_total_admissions=NEW.prior_pacing_total_admissions AND p.disposition=NEW.disposition
     AND p.next_stage_index IS NEW.next_stage_index AND p.next_item_id IS NEW.next_item_id
     AND (NEW.disposition=''FINAL'' OR unixepoch(NEW.recorded_at,''subsec'')-unixepoch(p.admitted_at,''subsec'')>=75))
BEGIN SELECT RAISE(ABORT,''release C DETAIL continuation unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_apply','serial_pilot_release_c_detail_continuations',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_apply
AFTER INSERT ON serial_pilot_release_c_detail_continuations
WHEN NEW.disposition=''DETAIL''
BEGIN
  UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.recorded_at)/60 AS INTEGER),
    reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.recorded_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
    last_admission_ms=CAST(round(unixepoch(NEW.recorded_at,''subsec'')*1000) AS INTEGER),total_admissions=total_admissions+1
    FROM serial_pilot_release_c_detail_continuation_intents t WHERE t.admission_token=NEW.admission_token
      AND stable_sheet_pacing.spreadsheet_id=t.spreadsheet_id AND stable_sheet_pacing.total_admissions=NEW.prior_pacing_total_admissions
      AND stable_sheet_pacing.reserved_units=52 AND stable_sheet_pacing.window_minute=CAST(unixepoch(NEW.prior_admitted_at)/60 AS INTEGER)
      AND stable_sheet_pacing.last_admission_ms=CAST(round(unixepoch(NEW.prior_admitted_at,''subsec'')*1000) AS INTEGER)
      AND CAST(round(unixepoch(NEW.recorded_at,''subsec'')*1000) AS INTEGER)-stable_sheet_pacing.last_admission_ms>=75000
      AND (CASE WHEN stable_sheet_pacing.window_minute=CAST(unixepoch(NEW.recorded_at)/60 AS INTEGER)
        THEN stable_sheet_pacing.reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL continuation pacing unapplied'') END;
  UPDATE sync_jobs SET attempt_count=NEW.next_stage_index+2,lease_token=NEW.next_lease_token,
    lease_until=NEW.next_lease_until,updated_at=NEW.recorded_at
    FROM serial_pilot_release_c_detail_continuation_intents t WHERE t.admission_token=NEW.admission_token
      AND sync_jobs.job_id=t.c_job_id AND sync_jobs.entity_type=''EXPENSE'' AND sync_jobs.entity_key=t.c_expense_id AND sync_jobs.entity_version=1
      AND sync_jobs.trace_id=t.c_trace_id AND sync_jobs.status=''PROCESSING'' AND sync_jobs.attempt_count=NEW.prior_stage_index+2
      AND sync_jobs.last_error IS NULL AND sync_jobs.next_attempt_at IS NULL AND sync_jobs.lease_token=NEW.prior_lease_token
      AND sync_jobs.lease_until=NEW.prior_lease_until AND sync_jobs.updated_at=NEW.prior_admitted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL continuation lease unapplied'') END;
  UPDATE stable_workbook_claims SET operation_token=NEW.next_operation_token,notice_stamp=NULL,notice_identity=NULL,updated_at=NEW.recorded_at
    FROM serial_pilot_release_c_detail_continuation_intents t WHERE t.admission_token=NEW.admission_token
      AND stable_workbook_claims.spreadsheet_id=t.spreadsheet_id AND stable_workbook_claims.operation_token=t.prior_operation_token
      AND stable_workbook_claims.state=''HELD'' AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED'' AND stable_workbook_claims.review_reason IS NULL
      AND stable_workbook_claims.notice_stamp=t.prior_pause_stamp AND stable_workbook_claims.notice_identity=t.origin_notice_identity
      AND stable_workbook_claims.created_at=t.reserved_at AND stable_workbook_claims.updated_at=t.prior_pause_verified_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL continuation claim unapplied'') END;
  UPDATE stable_recovery_operations SET state=''VERIFIED'',verified_at=NEW.recorded_at
    FROM serial_pilot_release_c_detail_continuation_intents t WHERE t.admission_token=NEW.admission_token
      AND stable_recovery_operations.epoch_id=t.c_epoch_id AND stable_recovery_operations.operation_token=t.prior_operation_token
      AND stable_recovery_operations.state=''ADMITTED'' AND stable_recovery_operations.admitted_at=t.prior_admitted_at
      AND stable_recovery_operations.verified_at IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL continuation predecessor unapplied'') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT next_operation_token,c_epoch_id,''ADMITTED'',recorded_at FROM serial_pilot_release_c_detail_continuation_intents
    WHERE admission_token=NEW.admission_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL continuation operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_delete','serial_pilot_release_c_detail_continuations',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_continuations
BEGIN SELECT RAISE(ABORT,''release C DETAIL continuation retained''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_update','serial_pilot_release_c_detail_continuations',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_continuations
BEGIN SELECT RAISE(ABORT,''release C DETAIL continuation retained''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents n WHERE n.disposition=''DETAIL''
  AND (n.next_operation_token IN (OLD.operation_token,NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=n.next_operation_token AND c.rowid=NEW.rowid)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=t.c_expense_id AND j.entity_version=1
       AND j.trace_id=t.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=t.prior_admitted_at AND o.verified_at IS NULL
     WHERE t.disposition=''DETAIL'' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.prior_operation_token=OLD.operation_token
       AND t.next_operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.prior_pause_verified_at=OLD.updated_at
       AND t.recorded_at=NEW.updated_at AND t.prior_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents n
     JOIN serial_pilot_release_c_detail_recurring_pause_results r ON r.operation_token=n.next_operation_token
     JOIN serial_pilot_release_c_detail_recurring_pause_attempts a ON a.operation_token=r.operation_token AND a.attempt_token=r.attempt_token
     JOIN sync_jobs j ON j.job_id=n.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=n.next_stage_index+2
       AND j.updated_at=n.recorded_at AND j.lease_token=n.next_lease_token AND j.lease_until=n.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=n.c_epoch_id AND o.operation_token=n.next_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=n.recorded_at AND o.verified_at IS NULL
     WHERE n.disposition=''DETAIL'' AND OLD.spreadsheet_id=n.spreadsheet_id AND OLD.operation_token=n.next_operation_token
       AND OLD.updated_at=n.recorded_at AND OLD.created_at=n.reserved_at AND NEW.updated_at=r.verified_at
       AND NEW.notice_stamp=a.pause_stamp AND NEW.notice_identity=n.origin_notice_identity))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_claim_insert','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents n WHERE n.disposition=''DETAIL''
  AND (NEW.operation_token=n.next_operation_token OR EXISTS(SELECT 1 FROM stable_workbook_claims c
    WHERE c.operation_token=n.next_operation_token AND (c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id))))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=OLD.operation_token)
 AND NOT (OLD.state=''HELD'' AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND OLD.review_reason IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     JOIN stable_recovery_epochs e ON e.epoch_id=d.c_epoch_id AND e.state=''COMPLETE'' AND e.updated_at=d.verified_at
     JOIN stable_recovery_operations o ON o.operation_token=d.operation_token AND o.epoch_id=e.epoch_id
       AND o.state=''VERIFIED'' AND o.verified_at=d.verified_at
     JOIN sync_jobs j ON j.job_id=d.c_job_id AND j.status=''COMPLETED'' AND j.updated_at=d.verified_at
       AND j.entity_type=''EXPENSE'' AND j.entity_key=d.c_expense_id AND j.entity_version=1 AND j.trace_id=d.c_trace_id
       AND j.lease_token IS NULL AND j.lease_until IS NULL
     WHERE d.operation_token=OLD.operation_token AND d.spreadsheet_id=OLD.spreadsheet_id AND d.reserved_at=OLD.created_at
       AND d.claim_updated_at=OLD.updated_at AND d.pause_stamp=OLD.notice_stamp AND d.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.rowid=NEW.rowid AND x.operation_token=n.next_operation_token))
 AND (EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations x WHERE x.rowid=NEW.rowid AND x.operation_token=n.next_operation_token))
 AND (EXISTS(SELECT 1 FROM atomic_daily_marker_reservations x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.detail_sheet_id AND NEW.marker=d.reservation_marker
     AND NEW.entity_id=d.entity_id AND NEW.source_version=1 AND NEW.operation_token=d.operation_token
     AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.rowid=NEW.rowid AND x.operation_token=n.next_operation_token))
 AND (EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_cancellation','stable_expense_cancellation_writes',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_cancellation
BEFORE INSERT ON stable_expense_cancellation_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_notice','continuous_notice_dispatches',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_notice
BEFORE INSERT ON continuous_notice_dispatches
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_job_update','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type=''EXPENSE'' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.last_error IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_job_id=OLD.job_id AND p.c_expense_id=OLD.entity_key AND original.c_trace_id=OLD.trace_id AND OLD.updated_at=original.c_updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=a.c_claim_token OR o.epoch_id=a.c_epoch_id)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND OLD.attempt_count=1 AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL
   AND NEW.status=''PENDING'' AND NEW.attempt_count=1 AND NEW.last_error=''ISSUE348_RELEASE_C_RAW_READY''
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id AND a.c_job_id=OLD.job_id
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest AND original.c_trace_id=OLD.trace_id
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at AND o.verified_at IS NULL
     WHERE a.lease_token=OLD.lease_token AND a.lease_until=OLD.lease_until AND a.adopted_at=OLD.updated_at
       AND r.verified_at=NEW.updated_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=1 AND OLD.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND OLD.next_attempt_at IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status=''PROCESSING'' AND NEW.attempt_count=2
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.adopted_at
     WHERE a.c_job_id=OLD.job_id AND a.c_expense_id=OLD.entity_key AND a.c_trace_id=OLD.trace_id
       AND a.ready_at=OLD.updated_at AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.raw_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.raw_pause_verified_at
       AND c.notice_stamp=t.raw_pause_stamp AND c.notice_identity=t.origin_notice_identity
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.pacing_total_admissions
       AND s.last_admission_ms=CAST(round(unixepoch(t.admitted_at,''subsec'')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.next_stage=''DETAIL'' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND t.raw_lease_token=OLD.lease_token AND t.raw_lease_until=OLD.lease_until AND t.raw_admitted_at=OLD.updated_at
       AND t.lease_token=NEW.lease_token AND t.lease_until=NEW.lease_until AND t.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.last_error IS NULL AND NEW.last_error IS NULL
   AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.prior_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=t.prior_pause_verified_at
       AND c.notice_stamp=t.prior_pause_stamp AND c.notice_identity=t.origin_notice_identity AND c.created_at=t.reserved_at
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.prior_pacing_total_admissions+1
       AND s.last_admission_ms=CAST(round(unixepoch(t.recorded_at,''subsec'')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.disposition=''DETAIL'' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND OLD.attempt_count=t.prior_stage_index+2 AND NEW.attempt_count=t.next_stage_index+2
       AND t.prior_lease_token=OLD.lease_token AND t.prior_lease_until=OLD.lease_until AND t.prior_admitted_at=OLD.updated_at
       AND t.next_lease_token=NEW.lease_token AND t.next_lease_until=NEW.lease_until AND t.recorded_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND NEW.entity_type=OLD.entity_type AND NEW.entity_key=OLD.entity_key
   AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id AND NEW.attempt_count=OLD.attempt_count
   AND OLD.status=''PROCESSING'' AND NEW.status=''COMPLETED'' AND OLD.last_error IS NULL AND NEW.last_error IS NULL
   AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     JOIN stable_recovery_epochs e ON e.epoch_id=d.c_epoch_id AND e.state=''COMPLETE'' AND e.updated_at=d.verified_at
     JOIN stable_recovery_operations o ON o.operation_token=d.operation_token AND o.epoch_id=e.epoch_id
       AND o.state=''VERIFIED'' AND o.verified_at=d.verified_at
     WHERE d.c_job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND OLD.entity_version=1 AND d.c_expense_id=OLD.entity_key
       AND d.c_trace_id=OLD.trace_id AND OLD.attempt_count=d.item_count+2 AND OLD.updated_at=d.admitted_at
       AND d.lease_token=OLD.lease_token AND d.lease_until=OLD.lease_until AND d.verified_at=NEW.updated_at))
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_detail_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_detail_plans a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_positive p
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.lease_token=p.lease_token
       AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at AND j.last_error IS NULL AND j.next_attempt_at IS NULL
     JOIN stable_recovery_operations o ON o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
     WHERE p.spreadsheet_id=OLD.spreadsheet_id AND p.operation_token=OLD.operation_token AND p.stage_index=1
       AND p.reserved_at=OLD.created_at AND p.admitted_at=OLD.updated_at AND p.detail_pause_verified_at=NEW.updated_at
       AND p.detail_pause_stamp=NEW.notice_stamp AND p.origin_notice_identity=NEW.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=t.c_expense_id AND j.entity_version=1
       AND j.trace_id=t.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=t.prior_admitted_at AND o.verified_at IS NULL
     WHERE t.disposition=''DETAIL'' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.prior_operation_token=OLD.operation_token
       AND t.next_operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.prior_pause_verified_at=OLD.updated_at
       AND t.recorded_at=NEW.updated_at AND t.prior_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_no_operation_update','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_epoch_id IN (OLD.epoch_id,NEW.epoch_id) OR p.c_claim_token IN (OLD.operation_token,NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PENDING'' AND j.attempt_count=1
       AND j.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND j.updated_at=r.verified_at
       AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
     WHERE a.c_claim_token=OLD.operation_token AND a.c_epoch_id=OLD.epoch_id AND a.adopted_at=OLD.admitted_at
       AND r.verified_at=NEW.verified_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     WHERE t.next_stage=''DETAIL'' AND t.raw_operation_token=OLD.operation_token AND t.c_epoch_id=OLD.epoch_id
       AND t.raw_admitted_at=OLD.admitted_at AND t.admitted_at=NEW.verified_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.next_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.recorded_at AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     WHERE t.disposition=''DETAIL'' AND t.prior_operation_token=OLD.operation_token AND t.c_epoch_id=OLD.epoch_id
       AND t.prior_admitted_at=OLD.admitted_at AND t.recorded_at=NEW.verified_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     WHERE d.operation_token=OLD.operation_token AND d.c_epoch_id=OLD.epoch_id AND d.admitted_at=OLD.admitted_at
       AND d.verified_at=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_operation','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o
     WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.c_claim_token=NEW.operation_token AND a.adopted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
      OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=a.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.operation_token=NEW.operation_token AND a.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state=''VERIFIED'' AND o.admitted_at=t.raw_admitted_at AND o.verified_at=t.admitted_at
     WHERE t.next_stage=''DETAIL'' AND t.c_epoch_id=NEW.epoch_id AND t.operation_token=NEW.operation_token AND t.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.next_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.recorded_at AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state=''VERIFIED'' AND o.admitted_at=t.prior_admitted_at AND o.verified_at=t.recorded_at
     WHERE t.disposition=''DETAIL'' AND t.c_epoch_id=NEW.epoch_id AND t.next_operation_token=NEW.operation_token AND t.recorded_at=NEW.admitted_at))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END')
)
SELECT verified FROM serial_pilot_release_c_detail_ready_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected t WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=t.kind AND s.name=t.name AND s.tbl_name=t.subject AND s.sql=t.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_ledger_integrity;
INSERT INTO serial_pilot_release_c_detail_ledger_catalogue(revision,kind,name,subject,ddl) VALUES
 (122,'table','serial_pilot_release_c_detail_ledger_grants','serial_pilot_release_c_detail_ledger_grants',
  'CREATE TABLE serial_pilot_release_c_detail_ledger_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_pause_results(pause_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 (122,'table','serial_pilot_release_c_detail_ledger_preparations','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TABLE serial_pilot_release_c_detail_ledger_preparations (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_pause_results(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ledger_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE CHECK(length(prepare_token)=36),
  spreadsheet_id TEXT NOT NULL CHECK(length(spreadsheet_id)>0),
  c_expense_id TEXT NOT NULL CHECK(length(c_expense_id)>0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  detail_sheet_id INTEGER NOT NULL CHECK(detail_sheet_id>=0),
  detail_sheet_name TEXT NOT NULL CHECK(length(detail_sheet_name)>0),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  entity_id TEXT GENERATED ALWAYS AS(c_expense_id||''|''||item_id) STORED,
  nonce TEXT NOT NULL UNIQUE CHECK(length(nonce)=32 AND nonce NOT GLOB ''*[^a-f0-9]*''),
  reservation_marker TEXT NOT NULL CHECK(length(reservation_marker) BETWEEN 43 AND 52),
  marker TEXT NOT NULL UNIQUE CHECK(marker=''LWC_''||nonce),
  target_row INTEGER NOT NULL CHECK(target_row BETWEEN 2 AND 5000),
  before_rows INTEGER NOT NULL CHECK(before_rows BETWEEN 2 AND 5000),
  write_mode TEXT NOT NULL CHECK((write_mode=''REPLACE'' AND target_row<=before_rows
      AND substr(reservation_marker,1,length(''MPL1_EMPTY_''||target_row||''_''))=''MPL1_EMPTY_''||target_row||''_''
      AND length(reservation_marker)=length(''MPL1_EMPTY_''||target_row||''_'')+32
      AND substr(reservation_marker,-32) NOT GLOB ''*[^a-f0-9]*'')
    OR (write_mode=''APPEND'' AND target_row=before_rows+1 AND reservation_marker=''MPL1_APPEND_''||nonce)),
  before_digest TEXT NOT NULL CHECK(length(before_digest)=64 AND before_digest NOT GLOB ''*[^a-f0-9]*''),
  grid_digest TEXT NOT NULL CHECK(length(grid_digest)=64 AND grid_digest NOT GLOB ''*[^a-f0-9]*''),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB ''*[^a-f0-9]*''),
  request_body TEXT NOT NULL CHECK(length(request_body)<=120000 AND json_valid(request_body) AND json_type(request_body,''$.requests'') IS ''array''
    AND json_array_length(request_body,''$.requests'')=1),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT'),
 (122,'table','serial_pilot_release_c_detail_ledger_spends','serial_pilot_release_c_detail_ledger_spends',
  'CREATE TABLE serial_pilot_release_c_detail_ledger_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_ledger_preparations(operation_token),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>prepare_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 (122,'view','serial_pilot_release_c_detail_ledger_prepared_rows','serial_pilot_release_c_detail_ledger_prepared_rows',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_prepared_rows AS
SELECT d.*,m.rowid AS ledger_marker_rowid,j.rowid AS ledger_journal_rowid,e.rowid AS ledger_evidence_rowid,
  j.state AS ledger_state,j.updated_at AS ledger_journal_updated_at
FROM serial_pilot_release_c_detail_ledger_preparations d
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
  AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
  AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
  AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
  AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token
  AND ((j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at) OR (j.state=''VERIFIED'' AND j.updated_at>=d.prepared_at))
JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=d.spreadsheet_id AND e.entity_id=d.entity_id
  AND e.projection=''DETAIL'' AND e.operation_kind=''CONFIRM'' AND e.sheet_id=d.detail_sheet_id AND e.sheet_name=d.detail_sheet_name
  AND e.source_version=1 AND e.operation_token=d.operation_token AND e.marker=d.marker AND e.target_row=d.target_row
  AND e.before_rows=d.before_rows AND e.write_mode=d.write_mode AND e.before_digest=d.before_digest
  AND e.payload_digest=d.payload_digest AND e.created_at=d.prepared_at'),
 (122,'view','serial_pilot_release_c_detail_ledger_lineage','serial_pilot_release_c_detail_ledger_lineage',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_lineage AS
SELECT p.*,r.pause_digest AS detail_pause_digest,r.verified_at AS detail_pause_verified_at,t.pause_stamp AS detail_pause_stamp
FROM serial_pilot_release_c_detail_pause_lineage p
JOIN serial_pilot_release_c_detail_pause_results r ON r.operation_token=p.operation_token
JOIN serial_pilot_release_c_detail_pause_attempts t ON t.operation_token=p.operation_token AND t.attempt_token=r.attempt_token
JOIN serial_pilot_release_c_detail_pause_spends s ON s.operation_token=p.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_pause_grants observer ON observer.grant_digest=r.observation_grant_digest
  AND observer.round_id=p.round_id AND observer.receipt_digest=p.receipt_digest AND observer.plan_digest=p.plan_digest
  AND observer.operation_token=p.operation_token AND observer.lease_token=p.lease_token AND observer.stage_index=p.stage_index
  AND observer.item_id=p.first_item_id AND observer.mode=''OBSERVE'' AND observer.observer_attempt_token=t.attempt_token
  AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at)'),
 (122,'view','serial_pilot_release_c_detail_ledger_retained','serial_pilot_release_c_detail_ledger_retained',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_retained AS
SELECT p.*,d.entity_id AS ledger_entity_id,d.grant_digest AS ledger_grant_digest,g.external_fence_digest AS ledger_fence,
  g.expires_at AS ledger_grant_expires_at,g.revoked_at AS ledger_grant_revoked_at,
  d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,d.reservation_marker AS ledger_reservation_marker,
  d.marker AS ledger_marker,d.target_row AS ledger_target_row,d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,
  d.before_digest AS ledger_before_digest,d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,
  d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at,d.ledger_state,d.ledger_journal_updated_at,
  d.ledger_marker_rowid,d.ledger_journal_rowid,d.ledger_evidence_rowid
FROM serial_pilot_release_c_detail_ledger_lineage p
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token
  AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id
JOIN serial_pilot_release_c_detail_ledger_grants g ON g.grant_digest=d.grant_digest AND g.round_id=p.round_id
  AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest
  AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id
  AND p.detail_pause_verified_at<=g.approved_at AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at AND g.expires_at<=p.lease_until
  AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at)'),
 (122,'view','serial_pilot_release_c_detail_ledger_spent','serial_pilot_release_c_detail_ledger_spent',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_spent AS
SELECT p.*,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at
FROM serial_pilot_release_c_detail_ledger_retained p
JOIN serial_pilot_release_c_detail_ledger_spends s ON s.operation_token=p.operation_token AND s.prepare_token=p.ledger_prepare_token
  AND s.request_digest=p.ledger_request_digest AND p.ledger_prepared_at<=s.started_at
WHERE s.started_at<p.ledger_grant_expires_at AND (p.ledger_grant_revoked_at IS NULL OR s.started_at<=p.ledger_grant_revoked_at)'),
 (122,'view','serial_pilot_release_c_detail_ledger_scope','serial_pilot_release_c_detail_ledger_scope',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_scope AS
SELECT p.*,d.prepare_token AS ledger_prepare_token,d.grant_digest AS prepared_grant_digest
FROM serial_pilot_release_c_detail_ledger_lineage p
LEFT JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token
  AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id AND d.ledger_state=''IN_FLIGHT''
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive prior WHERE prior.round_id=p.round_id
    AND prior.spreadsheet_id=p.spreadsheet_id AND prior.raw_ready_digest=p.ready_digest
    AND prior.raw_ready_status=p.raw_ready_status AND prior.raw_ready_stamp=p.raw_ready_stamp
    AND prior.raw_proof_digest=p.raw_proof_digest AND prior.c_source_revision=p.c_source_revision AND prior.c_source_digest=p.c_source_digest
    AND prior.raw_operation_token=p.raw_operation_token AND prior.raw_lease_token=p.raw_lease_token)
  )
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>COALESCE(d.ledger_journal_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>COALESCE(d.ledger_evidence_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>COALESCE(d.ledger_marker_rowid,-1)
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)
  AND (d.prepare_token IS NOT NULL OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations x
    WHERE x.operation_token=p.operation_token))'),
 (122,'view','serial_pilot_release_c_detail_ledger_authority','serial_pilot_release_c_detail_ledger_authority',
  'CREATE VIEW serial_pilot_release_c_detail_ledger_authority AS
SELECT p.*,g.grant_digest AS ledger_grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,
  g.external_fence_digest AS ledger_fence
FROM serial_pilot_release_c_detail_ledger_scope p
JOIN serial_pilot_release_c_detail_ledger_grants g ON g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest
  AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest AND g.operation_token=p.operation_token
  AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id
  AND p.detail_pause_verified_at<=g.approved_at AND g.expires_at<=p.lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (p.prepared_grant_digest IS NULL OR p.prepared_grant_digest=g.grant_digest)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_grant_guard','serial_pilot_release_c_detail_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_scope p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest
   AND p.detail_pause_digest=NEW.pause_digest AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index
   AND p.first_item_id=NEW.item_id AND p.detail_pause_verified_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until
   AND p.ledger_prepare_token IS NULL)
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger grant unverified''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_grant_update','serial_pilot_release_c_detail_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.receipt_digest<>NEW.receipt_digest
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.worker_version<>NEW.worker_version
 OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger grant retained''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_grant_no_delete','serial_pilot_release_c_detail_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_grants
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger grant retained''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_prepare_guard','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_prepare_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_preparations
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d WHERE d.rowid=NEW.rowid OR d.operation_token=NEW.operation_token
   OR d.round_id=NEW.round_id AND d.stage_index=NEW.stage_index OR d.grant_digest=NEW.grant_digest
   OR d.prepare_token=NEW.prepare_token OR d.nonce=NEW.nonce OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,ledger_grant_digest,ledger_prepare_token,spreadsheet_id,c_expense_id,c_source_digest,
       lease_token,stage_index,first_item_id,detail_sheet_id,detail_sheet_name
     FROM serial_pilot_release_c_detail_ledger_authority WHERE operation_token=NEW.operation_token
   )
   SELECT 1 FROM live p CROSS JOIN (SELECT CASE WHEN NEW.write_mode=''REPLACE'' THEN json_extract(NEW.request_body,''$.requests[0].findReplace.replacement'')
     ELSE json_extract(NEW.request_body,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'') END AS payload) body
   WHERE (p.round_id=NEW.round_id AND p.ledger_grant_digest=NEW.grant_digest AND p.ledger_prepare_token IS NULL
     AND NEW.spreadsheet_id=p.spreadsheet_id AND NEW.c_expense_id=p.c_expense_id AND NEW.c_source_digest=p.c_source_digest
     AND NEW.lease_token=p.lease_token AND NEW.stage_index=p.stage_index AND NEW.item_id=p.first_item_id
     AND NEW.detail_sheet_id=p.detail_sheet_id AND NEW.detail_sheet_name=p.detail_sheet_name)
     AND (typeof(body.payload)=''text'' AND substr(body.payload,-37)=''␟''||NEW.marker
       AND substr(body.payload,1,length(''MPL1␟DETAIL␟''||p.c_expense_id||''␟''||p.first_item_id||''␟1␟CONFIRMED␟␟␟s:''||p.first_item_id||''␟s:''||p.c_expense_id||''␟''))
         =''MPL1␟DETAIL␟''||p.c_expense_id||''␟''||p.first_item_id||''␟1␟CONFIRMED␟␟␟s:''||p.first_item_id||''␟s:''||p.c_expense_id||''␟'')
     AND ((NEW.write_mode=''REPLACE'' AND NEW.request_body=json_object(''requests'',json_array(
       json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.detail_sheet_id,''startRowIndex'',NEW.target_row-1,
         ''endRowIndex'',NEW.target_row,''startColumnIndex'',25,''endColumnIndex'',26),''find'',NEW.reservation_marker,''replacement'',body.payload,
         ''matchCase'',json(''true''),''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
       OR (NEW.write_mode=''APPEND'' AND NEW.request_body=json_set(''{"requests":[{"appendCells":{"sheetId":0,"rows":[{"values":[{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,16),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,16),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,26),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,26),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,27),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,27),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6)=\"CANCELLED\",INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,8),IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,28),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,28),3,9999),\"\")),\"\"),\"\")"}},{},{},{},{},{},{"userEnteredValue":{"stringValue":""}}]}],"fields":"userEnteredValue"}}]}'',
         ''$.requests[0].appendCells.sheetId'',p.detail_sheet_id,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'',body.payload))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger preparation unverified''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_prepare_apply','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_c_detail_ledger_preparations
BEGIN
  INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
    VALUES(NEW.spreadsheet_id,NEW.detail_sheet_id,NEW.reservation_marker,NEW.entity_id,1,NEW.operation_token,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL marker unapplied'') END;
  INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,operation_token,state,updated_at)
    VALUES(NEW.spreadsheet_id,''EXPENSE'',NEW.entity_id,''DETAIL'',NEW.detail_sheet_id,NEW.detail_sheet_name,1,
      NEW.c_source_digest,NEW.operation_token,''IN_FLIGHT'',NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL journal unapplied'') END;
  INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
    source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
    VALUES(NEW.spreadsheet_id,NEW.entity_id,''DETAIL'',''CONFIRM'',NEW.detail_sheet_id,NEW.detail_sheet_name,1,NEW.operation_token,
      NEW.marker,NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL evidence unapplied'') END;
END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_spend_guard','serial_pilot_release_c_detail_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ledger_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.prepare_token IN(NEW.prepare_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.prepare_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT operation_token,ledger_grant_digest FROM serial_pilot_release_c_detail_ledger_authority WHERE operation_token=NEW.operation_token
   )
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_ledger_prepared_rows d
     ON d.operation_token=p.operation_token AND d.grant_digest=p.ledger_grant_digest
   WHERE d.prepare_token=NEW.prepare_token AND d.request_digest=NEW.request_digest AND d.ledger_state=''IN_FLIGHT''
     AND d.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger spend unverified''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_prepare_no_update','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger retained''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_prepare_no_delete','serial_pilot_release_c_detail_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger retained''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_spend_no_update','serial_pilot_release_c_detail_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger retained''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_spend_no_delete','serial_pilot_release_c_detail_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger retained''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_marker_insert_fence','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_marker_insert_fence
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations origin
   WHERE substr(NEW.entity_id,1,length(origin.c_expense_id)+1)=origin.c_expense_id||''|'')
 )
 AND (EXISTS(SELECT 1 FROM atomic_daily_marker_reservations old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.detail_sheet_id AND NEW.marker=d.reservation_marker
     AND NEW.entity_id=d.entity_id AND NEW.source_version=1 AND NEW.operation_token=d.operation_token
     AND NEW.created_at=d.prepared_at) AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.detail_sheet_id AND NEW.marker=d.reservation_marker
     AND NEW.entity_id=d.entity_id AND NEW.source_version=1 AND NEW.operation_token=d.operation_token
     AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger marker fenced''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_projection_insert_fence','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_projection_insert_fence
BEFORE INSERT ON stable_projection_writes
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_projection_writes old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 )
 AND (EXISTS(SELECT 1 FROM stable_projection_writes old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger projection fenced''); END'),
 (122,'trigger','serial_pilot_release_c_detail_ledger_evidence_insert_fence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_evidence_insert_fence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM continuous_ledger_write_evidence old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 )
 AND (EXISTS(SELECT 1 FROM continuous_ledger_write_evidence old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger evidence fenced''); END'),
 (122,'trigger','serial_pilot_release_c_after_b_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_claim_token=NEW.operation_token
  OR (NEW.entity_type=''EXPENSE'' AND (p.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  OR EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid AND j.operation_token=p.c_claim_token))
 AND NOT (NEW.entity_type=''EXPENSE'' AND NEW.projection=''DAILY'' AND NEW.source_version=1 AND NEW.state=''IN_FLIGHT''
   AND NOT EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid OR j.operation_token=NEW.operation_token)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=a.spreadsheet_id AND m.sheet_id=a.daily_sheet_id
       AND m.marker=d.marker AND m.entity_id=a.c_expense_id AND m.operation_token=d.c_claim_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.sheet_id=a.daily_sheet_id AND NEW.sheet_name=a.daily_sheet_name
       AND NEW.entity_id=a.c_expense_id AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.c_claim_token
       AND NEW.updated_at=d.prepared_at))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider projection fenced''); END'),
 (122,'trigger','serial_pilot_release_c_after_b_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
       AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
       AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END');

CREATE VIEW serial_pilot_release_c_detail_ledger_integrity AS
SELECT verified FROM serial_pilot_release_c_detail_pause_integrity
WHERE (SELECT COUNT(*) FROM serial_pilot_release_c_detail_ledger_catalogue WHERE revision=122)=24
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_catalogue e WHERE e.revision=122 AND NOT EXISTS(
    SELECT 1 FROM sqlite_schema actual
    WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_pause_integrity;
CREATE VIEW serial_pilot_release_c_detail_pause_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_detail_pause_grants','serial_pilot_release_c_detail_pause_grants',
  'CREATE TABLE serial_pilot_release_c_detail_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_detail_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_c_detail_pause_attempts','serial_pilot_release_c_detail_pause_attempts',
  'CREATE TABLE serial_pilot_release_c_detail_pause_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_plans(operation_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_detail_pause_spends','serial_pilot_release_c_detail_pause_spends',
  'CREATE TABLE serial_pilot_release_c_detail_pause_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_pause_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_c_detail_pause_results','serial_pilot_release_c_detail_pause_results',
  'CREATE TABLE serial_pilot_release_c_detail_pause_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_pause_spends(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_pause_grants(grant_digest),
  pause_digest TEXT NOT NULL UNIQUE CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_pause_lineage','serial_pilot_release_c_detail_pause_lineage',
  'CREATE VIEW serial_pilot_release_c_detail_pause_lineage AS
SELECT p.*,tabs.notice_sheet_id,tabs.notice_sheet_name,tabs.daily_sheet_id,tabs.daily_sheet_name,
  tabs.raw_sheet_id,tabs.raw_sheet_name,tabs.detail_sheet_id,tabs.detail_sheet_name
FROM serial_pilot_release_c_detail_transition p
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=p.spreadsheet_id
JOIN serial_pilot_release_b_writer_grants tabs ON tabs.grant_digest=b.owner_grant_digest AND tabs.round_id=b.round_id
  AND tabs.spreadsheet_id=b.spreadsheet_id AND tabs.notice_sheet_id=b.notice_sheet_id AND tabs.daily_sheet_id=b.daily_sheet_id
  AND tabs.raw_sheet_id=b.raw_sheet_id AND tabs.detail_sheet_id=b.detail_sheet_id
WHERE p.stage_index=1 AND p.next_stage=''DETAIL'' AND p.item_count>0 AND p.first_item_id=json_extract(p.plan_json,''$[0]'')'),
 ('view','serial_pilot_release_c_detail_pause_hold','serial_pilot_release_c_detail_pause_hold',
  'CREATE VIEW serial_pilot_release_c_detail_pause_hold AS
SELECT p.*
FROM serial_pilot_release_c_detail_pause_lineage p
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive prior WHERE prior.round_id=p.round_id
    AND prior.spreadsheet_id=p.spreadsheet_id AND prior.raw_ready_digest=p.ready_digest
    AND prior.raw_ready_status=p.raw_ready_status AND prior.raw_ready_stamp=p.raw_ready_stamp
    AND prior.raw_proof_digest=p.raw_proof_digest AND prior.c_source_revision=p.c_source_revision AND prior.c_source_digest=p.c_source_digest
    AND prior.raw_operation_token=p.raw_operation_token AND prior.raw_lease_token=p.raw_lease_token)
  )
  AND (EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.operation_token=p.operation_token
    OR (q.sheet_id=p.detail_sheet_id AND substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_detail_pause_pending','serial_pilot_release_c_detail_pause_pending',
  'CREATE VIEW serial_pilot_release_c_detail_pause_pending AS
SELECT p.* FROM serial_pilot_release_c_detail_pause_hold p
WHERE EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
  AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
  AND c.notice_identity IS NULL AND c.created_at=p.reserved_at AND c.updated_at=p.admitted_at)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_results r WHERE r.operation_token=p.operation_token)'),
 ('view','serial_pilot_release_c_detail_pause_authority','serial_pilot_release_c_detail_pause_authority',
  'CREATE VIEW serial_pilot_release_c_detail_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_detail_pause_pending p
JOIN serial_pilot_release_c_detail_pause_grants g ON g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest
  AND g.plan_digest=p.plan_digest AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token
  AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id AND g.approved_at>=p.admitted_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR g.expires_at<=p.lease_until)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_detail_pause_spent','serial_pilot_release_c_detail_pause_spent',
  'CREATE VIEW serial_pilot_release_c_detail_pause_spent AS
SELECT g.round_id,g.receipt_digest,g.plan_digest,g.operation_token,g.lease_token,g.stage_index,g.item_id,
  a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,s.dispatch_token,s.started_at,
  g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_detail_pause_spends s
JOIN serial_pilot_release_c_detail_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
  AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_c_detail_pause_grants g ON g.grant_digest=a.grant_digest AND g.operation_token=a.operation_token
  AND g.mode=''DISPATCH'' AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at
  AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_detail_pause_positive','serial_pilot_release_c_detail_pause_positive',
  'CREATE VIEW serial_pilot_release_c_detail_pause_positive AS
SELECT p.*,r.pause_digest AS detail_pause_digest,r.verified_at AS detail_pause_verified_at,
  s.attempt_token AS detail_pause_attempt_token,s.dispatch_token AS detail_pause_dispatch_token,s.pause_stamp AS detail_pause_stamp,
  s.request_body AS detail_pause_request_body,s.request_digest AS detail_pause_request_digest,
  s.dispatch_grant_digest AS detail_pause_dispatch_grant_digest,s.dispatch_fence AS detail_pause_dispatch_fence,
  g.grant_digest AS detail_pause_observer_grant_digest,g.external_fence_digest AS detail_pause_observer_fence
FROM serial_pilot_release_c_detail_pause_results r
JOIN serial_pilot_release_c_detail_pause_spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_pause_lineage p ON p.round_id=s.round_id AND p.operation_token=s.operation_token
  AND p.receipt_digest=s.receipt_digest AND p.plan_digest=s.plan_digest AND p.lease_token=s.lease_token
  AND p.stage_index=s.stage_index AND p.first_item_id=s.item_id AND p.admitted_at<=s.prepared_at AND s.dispatch_expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_pause_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=p.operation_token
  AND g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.lease_token=p.lease_token
  AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token
  AND s.started_at<=g.approved_at AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_detail_pause_attached','serial_pilot_release_c_detail_pause_attached',
  'CREATE VIEW serial_pilot_release_c_detail_pause_attached AS
SELECT p.*
FROM serial_pilot_release_c_detail_pause_positive p
WHERE p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))'),
 ('trigger','serial_pilot_release_c_detail_pause_grant_guard','serial_pilot_release_c_detail_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_pending p WHERE p.round_id=NEW.round_id
   AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index AND p.first_item_id=NEW.item_id AND p.admitted_at<=NEW.approved_at
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until AND NOT EXISTS(
       SELECT 1 FROM serial_pilot_release_c_detail_pause_attempts a WHERE a.operation_token=p.operation_token))
     OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_spent s
       WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
         AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_grant_update','serial_pilot_release_c_detail_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.receipt_digest<>NEW.receipt_digest
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token
 OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
 OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_grant_no_delete','serial_pilot_release_c_detail_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_grants
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_attempt_guard','serial_pilot_release_c_detail_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority p WHERE p.operation_token=NEW.operation_token
   AND p.pause_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.pause_stamp>p.raw_ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',p.raw_ready_status,''replacement'',''พักแก้ไฟล์'',''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.raw_ready_stamp,''replacement'',NEW.pause_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_spend_guard','serial_pilot_release_c_detail_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority p
   JOIN serial_pilot_release_c_detail_pause_attempts a ON a.operation_token=p.operation_token AND a.grant_digest=p.pause_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE spend unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_result_guard','serial_pilot_release_c_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_result_guard
BEFORE INSERT ON serial_pilot_release_c_detail_pause_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.pause_digest=NEW.pause_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority p
   JOIN serial_pilot_release_c_detail_pause_spent s ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
     AND s.round_id=p.round_id AND s.receipt_digest=p.receipt_digest AND s.plan_digest=p.plan_digest
     AND s.lease_token=p.lease_token AND s.stage_index=p.stage_index AND s.item_id=p.first_item_id
   WHERE p.operation_token=NEW.operation_token AND p.mode=''OBSERVE'' AND p.pause_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE result unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_result_apply','serial_pilot_release_c_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_result_apply
AFTER INSERT ON serial_pilot_release_c_detail_pause_results
BEGIN
  UPDATE stable_workbook_claims SET notice_stamp=p.detail_pause_stamp,notice_identity=p.origin_notice_identity,updated_at=NEW.verified_at
    FROM serial_pilot_release_c_detail_pause_positive p WHERE p.operation_token=NEW.operation_token
      AND stable_workbook_claims.spreadsheet_id=p.spreadsheet_id AND stable_workbook_claims.operation_token=p.operation_token
      AND stable_workbook_claims.state=''HELD'' AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED''
      AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
      AND stable_workbook_claims.notice_identity IS NULL AND stable_workbook_claims.created_at=p.reserved_at
      AND stable_workbook_claims.updated_at=p.admitted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL PAUSE claim unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_detail_pause_attempt_no_update','serial_pilot_release_c_detail_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_attempt_no_delete','serial_pilot_release_c_detail_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_spend_no_update','serial_pilot_release_c_detail_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_spend_no_delete','serial_pilot_release_c_detail_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_result_no_update','serial_pilot_release_c_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_pause_results
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_pause_result_no_delete','serial_pilot_release_c_detail_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_pause_results
BEGIN SELECT RAISE(ABORT,''release C DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_detail_plans a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_positive p
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.lease_token=p.lease_token
       AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at AND j.last_error IS NULL AND j.next_attempt_at IS NULL
     JOIN stable_recovery_operations o ON o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
     WHERE p.spreadsheet_id=OLD.spreadsheet_id AND p.operation_token=OLD.operation_token AND p.stage_index=1
       AND p.reserved_at=OLD.created_at AND p.admitted_at=OLD.updated_at AND p.detail_pause_verified_at=NEW.updated_at
       AND p.detail_pause_stamp=NEW.notice_stamp AND p.origin_notice_identity=NEW.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=t.c_expense_id AND j.entity_version=1
       AND j.trace_id=t.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=t.prior_admitted_at AND o.verified_at IS NULL
     WHERE t.disposition=''DETAIL'' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.prior_operation_token=OLD.operation_token
       AND t.next_operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.prior_pause_verified_at=OLD.updated_at
       AND t.recorded_at=NEW.updated_at AND t.prior_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C DETAIL claim fenced''); END')
)
SELECT verified FROM serial_pilot_release_c_detail_admission_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_ready_integrity;
CREATE VIEW serial_pilot_release_c_detail_ready_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_detail_ready_grants','serial_pilot_release_c_detail_ready_grants',
  'CREATE TABLE serial_pilot_release_c_detail_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_proofs(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(lease_token),
  stage_index INTEGER NOT NULL CHECK(stage_index=1),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_pause_results(pause_digest),
  proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_proofs(proof_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_detail_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_c_detail_ready_attempts','serial_pilot_release_c_detail_ready_attempts',
  'CREATE TABLE serial_pilot_release_c_detail_ready_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_proofs(operation_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN (''พร้อมแก้ไข'',''พร้อมแก้ไข • มีรายการรอตรวจ'')),
  ready_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_detail_ready_spends','serial_pilot_release_c_detail_ready_spends',
  'CREATE TABLE serial_pilot_release_c_detail_ready_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_ready_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_c_detail_ready_results','serial_pilot_release_c_detail_ready_results',
  'CREATE TABLE serial_pilot_release_c_detail_ready_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_ready_spends(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ready_grants(grant_digest),
  ready_digest TEXT NOT NULL UNIQUE CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_ready_hold','serial_pilot_release_c_detail_ready_hold',
  'CREATE VIEW serial_pilot_release_c_detail_ready_hold AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.incident_fingerprint,p.posting_month,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,
  p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.detail_pause_stamp,p.operation_token,p.lease_token,p.lease_until,
  p.stage_index,p.first_item_id,p.admitted_at,p.pacing_total_admissions,p.detail_proof_digest,p.detail_preimage_digest,
  p.detail_proof_verified_at,p.raw_proof_digest,p.ledger_request_digest,p.ledger_journal_rowid,p.grid_digest,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
    THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_c_detail_proof_positive p
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  )
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_detail_ready_authority','serial_pilot_release_c_detail_ready_authority',
  'CREATE VIEW serial_pilot_release_c_detail_ready_authority AS
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_detail_ready_hold p
JOIN serial_pilot_release_c_detail_ready_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.first_item_id
  AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest
  AND g.proof_digest=p.detail_proof_digest AND p.detail_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR g.expires_at<=p.lease_until)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_results r WHERE r.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_detail_ready_spent','serial_pilot_release_c_detail_ready_spent',
  'CREATE VIEW serial_pilot_release_c_detail_ready_spent AS
SELECT t.operation_token,t.attempt_token,t.ready_status,t.ready_stamp,t.request_body,t.request_digest,t.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.worker_version AS dispatch_worker,g.reader_digest AS dispatch_reader,g.round_id,g.lease_token,g.stage_index,g.item_id,
  g.receipt_digest,g.plan_digest,g.pause_digest,g.proof_digest,g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_detail_ready_attempts t
JOIN serial_pilot_release_c_detail_ready_spends s ON s.operation_token=t.operation_token AND s.attempt_token=t.attempt_token
  AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at
JOIN serial_pilot_release_c_detail_ready_grants g ON g.grant_digest=t.grant_digest AND g.operation_token=t.operation_token
  AND g.mode=''DISPATCH'' AND g.approved_at<=t.prepared_at AND s.started_at<g.expires_at
  AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_detail_ready_positive','serial_pilot_release_c_detail_ready_positive',
  'CREATE VIEW serial_pilot_release_c_detail_ready_positive AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.detail_pause_stamp,p.detail_proof_digest,p.detail_preimage_digest,
  p.operation_token,p.lease_token,p.stage_index,p.first_item_id,p.admitted_at,p.pacing_total_admissions,p.notice_sheet_id,
  p.origin_notice_identity,p.notice_style_digest,r.ready_digest AS detail_ready_digest,r.verified_at AS detail_ready_verified_at,
  s.attempt_token AS detail_ready_attempt_token,s.dispatch_token AS detail_ready_dispatch_token,s.ready_status AS detail_ready_status,
  s.ready_stamp AS detail_ready_stamp,s.request_body AS detail_ready_request_body,s.request_digest AS detail_ready_request_digest,
  s.dispatch_grant_digest AS detail_ready_dispatch_grant_digest,s.dispatch_fence AS detail_ready_dispatch_fence,
  s.dispatch_worker AS detail_ready_dispatch_worker,s.dispatch_reader AS detail_ready_dispatch_reader,
  g.grant_digest AS detail_ready_observer_grant_digest,g.external_fence_digest AS detail_ready_observer_fence,
  g.worker_version AS detail_ready_observer_worker,g.reader_digest AS detail_ready_observer_reader
FROM serial_pilot_release_c_detail_ready_results r
JOIN serial_pilot_release_c_detail_ready_spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_proof_positive p ON p.operation_token=s.operation_token AND p.round_id=s.round_id
  AND p.lease_token=s.lease_token AND p.stage_index=s.stage_index AND p.first_item_id=s.item_id
  AND p.receipt_digest=s.receipt_digest AND p.plan_digest=s.plan_digest AND p.detail_pause_digest=s.pause_digest
  AND p.detail_proof_digest=s.proof_digest AND p.detail_proof_verified_at<=s.prepared_at AND s.dispatch_expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=s.operation_token
  AND g.round_id=s.round_id AND g.lease_token=s.lease_token AND g.stage_index=s.stage_index AND g.item_id=s.item_id
  AND g.receipt_digest=s.receipt_digest AND g.plan_digest=s.plan_digest AND g.pause_digest=s.pause_digest AND g.proof_digest=s.proof_digest
  AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token AND g.grant_digest<>s.dispatch_grant_digest
  AND s.started_at<=g.approved_at AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_detail_ready_current','serial_pilot_release_c_detail_ready_current',
  'CREATE VIEW serial_pilot_release_c_detail_ready_current AS
SELECT p.*
FROM serial_pilot_release_c_detail_ready_positive p
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_hold h WHERE h.operation_token=p.operation_token
  AND h.lease_token=p.lease_token AND h.detail_proof_digest=p.detail_proof_digest AND h.detail_pause_stamp=p.detail_pause_stamp
  AND h.next_ready_status=p.detail_ready_status AND h.admitted_at=p.admitted_at AND h.pacing_total_admissions=p.pacing_total_admissions)'),
 ('trigger','serial_pilot_release_c_detail_ready_grant_guard','serial_pilot_release_c_detail_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_ready_hold WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p WHERE p.round_id=NEW.round_id AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index
     AND p.first_item_id=NEW.item_id AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest
     AND p.detail_pause_digest=NEW.pause_digest AND p.detail_proof_digest=NEW.proof_digest AND p.detail_proof_verified_at<=NEW.approved_at
     AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_results WHERE operation_token=p.operation_token)
     AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until
         AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_attempts WHERE operation_token=p.operation_token))
       OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_spent s
         WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token
           AND s.started_at<=NEW.approved_at AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_grant_update','serial_pilot_release_c_detail_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.proof_digest<>NEW.proof_digest
 OR OLD.lease_token<>NEW.lease_token OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id
 OR OLD.receipt_digest<>NEW.receipt_digest OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_grant_no_delete','serial_pilot_release_c_detail_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ready_grants
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_attempt_guard','serial_pilot_release_c_detail_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ready_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status,detail_pause_stamp,notice_sheet_id
     FROM serial_pilot_release_c_detail_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p WHERE p.ready_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.detail_pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.detail_pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_spend_guard','serial_pilot_release_c_detail_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ready_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status
     FROM serial_pilot_release_c_detail_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_ready_attempts a ON a.operation_token=p.operation_token AND a.grant_digest=p.ready_grant_digest
     AND a.ready_status=p.next_ready_status
   WHERE p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY spend unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_result_guard','serial_pilot_release_c_detail_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_result_guard
BEFORE INSERT ON serial_pilot_release_c_detail_ready_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.ready_digest=NEW.ready_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status,observer_attempt_token,
     detail_proof_digest,detail_proof_verified_at FROM serial_pilot_release_c_detail_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_ready_spent s ON s.operation_token=p.operation_token
     AND s.attempt_token=p.observer_attempt_token AND s.proof_digest=p.detail_proof_digest AND s.ready_status=p.next_ready_status
     AND s.prepared_at>=p.detail_proof_verified_at
   WHERE p.mode=''OBSERVE'' AND p.ready_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
     AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY result unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_attempt_no_update','serial_pilot_release_c_detail_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_attempt_no_delete','serial_pilot_release_c_detail_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_spend_no_update','serial_pilot_release_c_detail_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ready_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_spend_no_delete','serial_pilot_release_c_detail_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ready_spends
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_result_no_update','serial_pilot_release_c_detail_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_ready_results
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_ready_result_no_delete','serial_pilot_release_c_detail_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_ready_results
BEGIN SELECT RAISE(ABORT,''release C DETAIL READY evidence retained''); END')
)
SELECT verified FROM serial_pilot_release_c_detail_proof_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema a
  WHERE a.type=e.kind AND a.name=e.name AND a.tbl_name=e.subject AND a.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_recurring_pause_integrity;
CREATE VIEW serial_pilot_release_c_detail_recurring_pause_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_detail_recurring_pause_grants','serial_pilot_release_c_detail_recurring_pause_grants',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  continuation_digest TEXT NOT NULL CHECK(length(continuation_digest)=64 AND continuation_digest NOT GLOB ''*[^a-f0-9]*''),
  operation_token TEXT NOT NULL CHECK(length(operation_token)=36),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_detail_recurring_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_c_detail_recurring_pause_attempts','serial_pilot_release_c_detail_recurring_pause_attempts',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_pause_attempts (
  operation_token TEXT PRIMARY KEY CHECK(length(operation_token)=36),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_detail_recurring_pause_spends','serial_pilot_release_c_detail_recurring_pause_spends',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_pause_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_pause_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_c_detail_recurring_pause_results','serial_pilot_release_c_detail_recurring_pause_results',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_pause_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_pause_spends(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_pause_grants(grant_digest),
  pause_digest TEXT NOT NULL UNIQUE CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_lineage','serial_pilot_release_c_detail_recurring_lineage',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_lineage AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.incident_fingerprint,p.posting_month,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,p.reserved_at,
  p.ready_digest,p.raw_operation_token,p.raw_lease_token,p.raw_proof_digest,p.receipt_digest,p.plan_digest,p.plan_json,p.item_count,
  p.first_item_id,p.grant_digest,p.detail_fence,p.admission_token,p.operation_token AS first_operation_token,p.lease_token AS first_lease_token,
  p.c_claim_token,n.next_operation_token AS operation_token,n.next_lease_token AS lease_token,n.next_lease_until AS lease_until,
  n.next_stage_index AS stage_index,n.next_item_id AS item_id,n.recorded_at AS admitted_at,
  n.prior_pacing_total_admissions+1 AS pacing_total_admissions,n.continuation_digest,
  n.prior_ready_digest,n.prior_proof_digest,origin_pause.pause_digest AS prior_pause_digest,n.prior_operation_token,n.prior_lease_token,n.prior_stage_index,n.prior_item_id,
  a.ready_status AS base_ready_status,a.ready_stamp AS base_ready_stamp,q.preimage_digest AS prior_detail_preimage_digest,
  d.ledger_journal_rowid,d.ledger_marker_rowid,d.ledger_evidence_rowid
FROM serial_pilot_release_c_detail_continuation_receipts n
JOIN serial_pilot_release_c_detail_pause_lineage p ON p.round_id=n.round_id AND p.spreadsheet_id=n.spreadsheet_id
  AND p.c_job_id=n.c_job_id AND p.c_epoch_id=n.c_epoch_id AND p.receipt_digest=n.receipt_digest AND p.plan_digest=n.plan_digest
  AND p.c_source_revision=n.c_source_revision AND p.c_source_digest=n.c_source_digest
  AND p.operation_token=n.prior_operation_token AND p.lease_token=n.prior_lease_token AND p.first_item_id=n.prior_item_id
JOIN serial_pilot_release_c_detail_pause_results origin_pause ON origin_pause.operation_token=p.operation_token
JOIN serial_pilot_release_c_detail_ready_results r ON r.operation_token=n.prior_operation_token AND r.ready_digest=n.prior_ready_digest
JOIN serial_pilot_release_c_detail_ready_attempts a ON a.operation_token=r.operation_token AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_c_detail_proofs q ON q.operation_token=n.prior_operation_token AND q.proof_digest=n.prior_proof_digest
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=q.operation_token AND d.prepare_token=q.prepare_token
  AND d.request_digest=q.request_digest AND d.ledger_journal_rowid=q.journal_rowid AND d.ledger_state=''VERIFIED''
  AND d.ledger_journal_updated_at=q.verified_at AND d.item_id=n.prior_item_id AND d.stage_index=n.prior_stage_index
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=''EXPENSE'' AND i.entity_id=d.entity_id
  AND i.projection=''DETAIL'' AND i.sheet_id=p.detail_sheet_id AND i.sheet_name=p.detail_sheet_name AND i.source_version=1
  AND i.source_digest=p.c_source_digest AND i.preimage_width=26 AND i.preimage_digest=q.preimage_digest AND i.created_at=q.verified_at
WHERE n.disposition=''DETAIL'' AND n.prior_stage_index=1 AND n.next_stage_index=n.prior_stage_index+1
  AND n.next_stage_index BETWEEN 2 AND p.item_count AND n.next_item_id=json_extract(p.plan_json,''$[''||(n.next_stage_index-1)||'']'')'),
 ('view','serial_pilot_release_c_detail_recurring_hold','serial_pilot_release_c_detail_recurring_hold',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_hold AS
SELECT p.*
FROM serial_pilot_release_c_detail_recurring_lineage p
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
  AND (EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=p.stage_index+2
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER)))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM''
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_detail_recurring_pause_pending','serial_pilot_release_c_detail_recurring_pause_pending',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_pause_pending AS
SELECT p.* FROM serial_pilot_release_c_detail_recurring_hold p
WHERE EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
  AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
  AND c.notice_identity IS NULL AND c.created_at=p.reserved_at AND c.updated_at=p.admitted_at)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_results r WHERE r.operation_token=p.operation_token)'),
 ('view','serial_pilot_release_c_detail_recurring_pause_authority','serial_pilot_release_c_detail_recurring_pause_authority',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_detail_recurring_pause_pending p
JOIN serial_pilot_release_c_detail_recurring_pause_grants g ON g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest
  AND g.plan_digest=p.plan_digest AND g.continuation_digest=p.continuation_digest AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token
  AND g.stage_index=p.stage_index AND g.item_id=p.item_id AND g.approved_at>=p.admitted_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR g.expires_at<=p.lease_until)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_detail_recurring_pause_spent','serial_pilot_release_c_detail_recurring_pause_spent',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_pause_spent AS
SELECT g.round_id,g.receipt_digest,g.plan_digest,g.continuation_digest,g.operation_token,g.lease_token,g.stage_index,g.item_id,
  a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,s.dispatch_token,s.started_at,
  g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_detail_recurring_pause_spends s
JOIN serial_pilot_release_c_detail_recurring_pause_attempts a ON a.operation_token=s.operation_token AND a.attempt_token=s.attempt_token
  AND a.request_digest=s.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_c_detail_recurring_pause_grants g ON g.grant_digest=a.grant_digest AND g.operation_token=a.operation_token
  AND g.mode=''DISPATCH'' AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at
  AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_detail_recurring_pause_positive','serial_pilot_release_c_detail_recurring_pause_positive',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_pause_positive AS
SELECT p.*,r.pause_digest AS detail_pause_digest,r.verified_at AS detail_pause_verified_at,
  s.attempt_token AS detail_pause_attempt_token,s.dispatch_token AS detail_pause_dispatch_token,s.pause_stamp AS detail_pause_stamp,
  s.request_body AS detail_pause_request_body,s.request_digest AS detail_pause_request_digest,
  s.dispatch_grant_digest AS detail_pause_dispatch_grant_digest,s.dispatch_fence AS detail_pause_dispatch_fence,
  g.grant_digest AS detail_pause_observer_grant_digest,g.external_fence_digest AS detail_pause_observer_fence
FROM serial_pilot_release_c_detail_recurring_pause_results r
JOIN serial_pilot_release_c_detail_recurring_pause_spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_recurring_lineage p ON p.round_id=s.round_id AND p.operation_token=s.operation_token
  AND p.receipt_digest=s.receipt_digest AND p.plan_digest=s.plan_digest AND p.continuation_digest=s.continuation_digest AND p.lease_token=s.lease_token
  AND p.stage_index=s.stage_index AND p.item_id=s.item_id AND p.admitted_at<=s.prepared_at AND s.dispatch_expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_recurring_pause_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=p.operation_token
  AND g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest
  AND g.continuation_digest=p.continuation_digest AND g.lease_token=p.lease_token
  AND g.stage_index=p.stage_index AND g.item_id=p.item_id AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token
  AND s.started_at<=g.approved_at AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_detail_recurring_pause_attached','serial_pilot_release_c_detail_recurring_pause_attached',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_pause_attached AS
SELECT p.*
FROM serial_pilot_release_c_detail_recurring_pause_positive p
WHERE p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_grant_schema_guard','serial_pilot_release_c_detail_recurring_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_grant_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_pause_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE schema unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_grant_guard','serial_pilot_release_c_detail_recurring_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))

 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_pending p WHERE p.round_id=NEW.round_id
   AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest AND p.continuation_digest=NEW.continuation_digest AND p.operation_token=NEW.operation_token
   AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index AND p.item_id=NEW.item_id AND p.admitted_at<=NEW.approved_at
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until AND NOT EXISTS(
       SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_attempts a WHERE a.operation_token=p.operation_token))
     OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_spent s
       WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
         AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_grant_update','serial_pilot_release_c_detail_recurring_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.receipt_digest<>NEW.receipt_digest
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.continuation_digest<>NEW.continuation_digest OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token
 OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
 OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_grant_no_delete','serial_pilot_release_c_detail_recurring_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_pause_grants
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_attempt_schema_guard','serial_pilot_release_c_detail_recurring_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_attempt_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_pause_attempts
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE schema unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_attempt_guard','serial_pilot_release_c_detail_recurring_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_pause_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)

 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_authority p WHERE p.operation_token=NEW.operation_token
   AND p.pause_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.pause_stamp>p.base_ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',p.base_ready_status,''replacement'',''พักแก้ไฟล์'',''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.base_ready_stamp,''replacement'',NEW.pause_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_spend_schema_guard','serial_pilot_release_c_detail_recurring_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_spend_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_pause_spends
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE schema unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_spend_guard','serial_pilot_release_c_detail_recurring_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_pause_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))

 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_authority p
   JOIN serial_pilot_release_c_detail_recurring_pause_attempts a ON a.operation_token=p.operation_token AND a.grant_digest=p.pause_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE spend unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_result_schema_guard','serial_pilot_release_c_detail_recurring_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_result_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_pause_results
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE schema unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_result_guard','serial_pilot_release_c_detail_recurring_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_result_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_pause_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.pause_digest=NEW.pause_digest)

 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_authority p
   JOIN serial_pilot_release_c_detail_recurring_pause_spent s ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token
     AND s.round_id=p.round_id AND s.receipt_digest=p.receipt_digest AND s.plan_digest=p.plan_digest AND s.continuation_digest=p.continuation_digest
     AND s.lease_token=p.lease_token AND s.stage_index=p.stage_index AND s.item_id=p.item_id
   WHERE p.operation_token=NEW.operation_token AND p.mode=''OBSERVE'' AND p.pause_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE result unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_result_apply','serial_pilot_release_c_detail_recurring_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_result_apply
AFTER INSERT ON serial_pilot_release_c_detail_recurring_pause_results
BEGIN
  UPDATE stable_workbook_claims SET notice_stamp=p.detail_pause_stamp,notice_identity=p.origin_notice_identity,updated_at=NEW.verified_at
    FROM serial_pilot_release_c_detail_recurring_pause_positive p WHERE p.operation_token=NEW.operation_token
      AND stable_workbook_claims.spreadsheet_id=p.spreadsheet_id AND stable_workbook_claims.operation_token=p.operation_token
      AND stable_workbook_claims.state=''HELD'' AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED''
      AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
      AND stable_workbook_claims.notice_identity IS NULL AND stable_workbook_claims.created_at=p.reserved_at
      AND stable_workbook_claims.updated_at=p.admitted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C recurring DETAIL PAUSE claim unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_attempt_no_update','serial_pilot_release_c_detail_recurring_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_attempt_no_delete','serial_pilot_release_c_detail_recurring_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_spend_no_update','serial_pilot_release_c_detail_recurring_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_pause_spends
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_spend_no_delete','serial_pilot_release_c_detail_recurring_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_pause_spends
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_result_no_update','serial_pilot_release_c_detail_recurring_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_pause_results
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_pause_result_no_delete','serial_pilot_release_c_detail_recurring_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_pause_results
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL PAUSE evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents n WHERE n.disposition=''DETAIL''
  AND (n.next_operation_token IN (OLD.operation_token,NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=n.next_operation_token AND c.rowid=NEW.rowid)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=t.c_expense_id AND j.entity_version=1
       AND j.trace_id=t.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=t.prior_admitted_at AND o.verified_at IS NULL
     WHERE t.disposition=''DETAIL'' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.prior_operation_token=OLD.operation_token
       AND t.next_operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.prior_pause_verified_at=OLD.updated_at
       AND t.recorded_at=NEW.updated_at AND t.prior_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents n
     JOIN serial_pilot_release_c_detail_recurring_pause_results r ON r.operation_token=n.next_operation_token
     JOIN serial_pilot_release_c_detail_recurring_pause_attempts a ON a.operation_token=r.operation_token AND a.attempt_token=r.attempt_token
     JOIN sync_jobs j ON j.job_id=n.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=n.next_stage_index+2
       AND j.updated_at=n.recorded_at AND j.lease_token=n.next_lease_token AND j.lease_until=n.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=n.c_epoch_id AND o.operation_token=n.next_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=n.recorded_at AND o.verified_at IS NULL
     WHERE n.disposition=''DETAIL'' AND OLD.spreadsheet_id=n.spreadsheet_id AND OLD.operation_token=n.next_operation_token
       AND OLD.updated_at=n.recorded_at AND OLD.created_at=n.reserved_at AND NEW.updated_at=r.verified_at
       AND NEW.notice_stamp=a.pause_stamp AND NEW.notice_identity=n.origin_notice_identity))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL claim fenced''); END')
)
SELECT verified FROM serial_pilot_release_c_detail_continuation_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema a
  WHERE a.type=e.kind AND a.name=e.name AND a.tbl_name=e.subject AND a.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_raw_catalogue;
CREATE VIEW serial_pilot_release_c_raw_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_raw_grants','serial_pilot_release_c_raw_grants',
  'CREATE TABLE serial_pilot_release_c_raw_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_ready_results(round_id),
  c_job_id TEXT NOT NULL,
  ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_ready_results(ready_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT'),
 ('table','serial_pilot_release_c_raw_admissions','serial_pilot_release_c_raw_admissions',
  'CREATE TABLE serial_pilot_release_c_raw_admissions (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_daily_ready_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_grants(grant_digest),
  operation_token TEXT NOT NULL UNIQUE CHECK(length(operation_token)=36),
  lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  pacing_limit INTEGER NOT NULL CHECK(pacing_limit BETWEEN 52 AND 60),
  pacing_total_admissions INTEGER NOT NULL CHECK(pacing_total_admissions>1),
  receipt_digest TEXT NOT NULL UNIQUE CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB ''*[^a-f0-9]*''),
  admitted_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',admitted_at) IS admitted_at),
  lease_until TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',admitted_at,''+15 minutes'') IS lease_until)
) STRICT'),
 ('view','serial_pilot_release_c_raw_pending','serial_pilot_release_c_raw_pending',
  'CREATE VIEW serial_pilot_release_c_raw_pending AS
SELECT p.*
FROM serial_pilot_release_c_daily_ready_cursor p
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.last_admission_ms=p.pacing_admitted_ms
    AND s.window_minute=p.pacing_admitted_ms/60000 AND s.reserved_units=52 AND s.total_admissions=p.pacing_total_admissions)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token<>p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid AND (q.operation_token=p.c_claim_token OR
    (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.marker_rowid AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>p.evidence_rowid AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE'' AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token=p.c_claim_token OR
    q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_authority','serial_pilot_release_c_raw_authority',
  'CREATE VIEW serial_pilot_release_c_raw_authority AS
SELECT p.*,g.grant_digest AS raw_grant_digest,g.worker_version AS raw_worker,g.reader_digest AS raw_reader,g.external_fence_digest AS raw_fence
FROM serial_pilot_release_c_raw_pending p
JOIN serial_pilot_release_c_raw_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id AND g.ready_digest=p.c_ready_digest
  AND p.c_ready_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_raw_lineage','serial_pilot_release_c_raw_lineage',
  'CREATE VIEW serial_pilot_release_c_raw_lineage AS
SELECT p.*,a.operation_token AS raw_operation_token,a.lease_token AS raw_lease_token,a.lease_until AS raw_lease_until,
  a.admitted_at AS raw_admitted_at,a.pacing_limit AS raw_pacing_limit,a.pacing_total_admissions AS raw_pacing_total_admissions,
  CAST(round(unixepoch(a.admitted_at,''subsec'')*1000) AS INTEGER) AS raw_pacing_admitted_ms,a.receipt_digest AS raw_receipt_digest,
  g.grant_digest AS raw_grant_digest,g.worker_version AS raw_worker,g.reader_digest AS raw_reader,g.external_fence_digest AS raw_fence,
  g.expires_at AS raw_grant_expires_at,g.revoked_at AS raw_grant_revoked_at
FROM serial_pilot_release_c_daily_ready_positive p
JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=p.round_id AND a.pacing_total_admissions=p.pacing_total_admissions+1
JOIN serial_pilot_release_c_raw_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id AND g.c_job_id=p.c_job_id
  AND g.ready_digest=p.c_ready_digest AND p.c_ready_verified_at<=g.approved_at AND g.approved_at<=a.admitted_at
  AND a.admitted_at<g.expires_at AND (g.revoked_at IS NULL OR a.admitted_at<=g.revoked_at)
WHERE EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.c_claim_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.adopted_at AND o.verified_at=p.c_ready_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=a.operation_token
    AND o.admitted_at=a.admitted_at AND (o.state=''ADMITTED'' OR (o.state=''VERIFIED'' AND o.verified_at>=o.admitted_at)))'),
 ('view','serial_pilot_release_c_raw_initial','serial_pilot_release_c_raw_initial',
  'CREATE VIEW serial_pilot_release_c_raw_initial AS
SELECT p.*
FROM serial_pilot_release_c_raw_lineage p
WHERE p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=p.round_id AND r.state=''OPEN'')
  AND EXISTS(SELECT 1 FROM stable_source_revision s WHERE s.singleton=1 AND s.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1 AND e.state=''ARMED'')
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=p.raw_admitted_at
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.raw_lease_token AND j.lease_until=p.raw_lease_until)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.raw_operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=p.raw_admitted_at
    AND c.notice_stamp IS NULL AND c.notice_identity IS NULL)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id
    AND s.last_admission_ms=p.raw_pacing_admitted_ms AND s.window_minute=p.raw_pacing_admitted_ms/60000
    AND s.reserved_units=52 AND s.total_admissions=p.raw_pacing_total_admissions)'),
 ('trigger','serial_pilot_release_c_raw_grant_guard','serial_pilot_release_c_raw_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pending p WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id
   AND p.c_ready_digest=NEW.ready_digest AND p.c_ready_verified_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release C RAW grant unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_grant_update','serial_pilot_release_c_raw_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.ready_digest<>NEW.ready_digest OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C RAW grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_grant_no_delete','serial_pilot_release_c_raw_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_grants
BEGIN SELECT RAISE(ABORT,''release C RAW grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_admission_guard','serial_pilot_release_c_raw_admissions',
  'CREATE TRIGGER serial_pilot_release_c_raw_admission_guard
BEFORE INSERT ON serial_pilot_release_c_raw_admissions
WHEN NEW.admitted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.receipt_digest=NEW.receipt_digest
   OR a.operation_token IN (NEW.operation_token,NEW.lease_token) OR a.lease_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token IN (NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_authority p WHERE p.round_id=NEW.round_id AND p.raw_grant_digest=NEW.grant_digest
   AND p.pacing_total_admissions+1=NEW.pacing_total_admissions AND p.lease_token NOT IN (NEW.operation_token,NEW.lease_token))
BEGIN SELECT RAISE(ABORT,''release C RAW admission unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_admission_apply','serial_pilot_release_c_raw_admissions',
  'CREATE TRIGGER serial_pilot_release_c_raw_admission_apply
AFTER INSERT ON serial_pilot_release_c_raw_admissions
BEGIN
  UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
    reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
    last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER),total_admissions=total_admissions+1
    FROM serial_pilot_release_c_after_b_adoptions a JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
    WHERE a.round_id=NEW.round_id AND stable_sheet_pacing.spreadsheet_id=b.spreadsheet_id
      AND stable_sheet_pacing.last_admission_ms=a.pacing_admitted_ms AND stable_sheet_pacing.total_admissions=NEW.pacing_total_admissions-1
      AND CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER)-stable_sheet_pacing.last_admission_ms>=75000
      AND (CASE WHEN stable_sheet_pacing.window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN stable_sheet_pacing.reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW pacing unapplied'') END;
  UPDATE sync_jobs SET status=''PROCESSING'',attempt_count=2,last_error=NULL,next_attempt_at=NULL,
    lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_after_b_adoptions a JOIN serial_pilot_release_c_daily_ready_results ready ON ready.round_id=a.round_id
    WHERE a.round_id=NEW.round_id AND sync_jobs.job_id=a.c_job_id AND sync_jobs.status=''PENDING'' AND sync_jobs.attempt_count=1
      AND sync_jobs.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND sync_jobs.updated_at=ready.verified_at
      AND sync_jobs.lease_token IS NULL AND sync_jobs.lease_until IS NULL AND sync_jobs.next_attempt_at IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW lease unapplied'') END;
  UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,notice_stamp=NULL,notice_identity=NULL,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_after_b_adoptions a JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
    WHERE a.round_id=NEW.round_id AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id
      AND stable_workbook_claims.operation_token=a.c_claim_token AND stable_workbook_claims.state=''HELD''
      AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED'' AND stable_workbook_claims.updated_at=a.adopted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW claim unapplied'') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT NEW.operation_token,a.c_epoch_id,''ADMITTED'',NEW.admitted_at FROM serial_pilot_release_c_after_b_adoptions a
    WHERE a.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_raw_admission_no_update','serial_pilot_release_c_raw_admissions',
  'CREATE TRIGGER serial_pilot_release_c_raw_admission_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_admissions
BEGIN SELECT RAISE(ABORT,''release C RAW admission immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_admission_no_delete','serial_pilot_release_c_raw_admissions',
  'CREATE TRIGGER serial_pilot_release_c_raw_admission_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_admissions
BEGIN SELECT RAISE(ABORT,''release C RAW admission immutable''); END'),
 ('view','serial_pilot_release_c_raw_transition','serial_pilot_release_c_raw_transition',
  'CREATE VIEW serial_pilot_release_c_raw_transition AS
SELECT a.*,old.c_job_id,old.c_claim_token,old.c_epoch_id,old.adopted_at,p.c_expense_id,p.reserved_at,
  original.c_trace_id,b.spreadsheet_id,b.origin_notice_identity,json_extract(origin.lineage,''$.c_pause_stamp'') AS pause_stamp,result.verified_at AS ready_at
FROM serial_pilot_release_c_raw_admissions a
JOIN serial_pilot_release_c_daily_ready_results result ON result.round_id=a.round_id AND result.next_stage=''EXPENSE_RAW''
JOIN serial_pilot_release_c_after_b_adoptions old ON old.round_id=a.round_id
JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=old.round_id AND p.c_claim_token=old.c_claim_token
JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
JOIN serial_pilot_release_c_execution_origins origin ON origin.round_id=old.round_id AND origin.c_job_id=old.c_job_id
JOIN stable_recovery_operations o ON o.epoch_id=old.c_epoch_id AND o.operation_token=old.c_claim_token
  AND o.state=''VERIFIED'' AND o.admitted_at=old.adopted_at AND o.verified_at=result.verified_at'),
 ('trigger','serial_pilot_release_c_raw_claim_insert','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_raw_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=a.operation_token
    AND (c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id)))
BEGIN SELECT RAISE(ABORT,''release C RAW claim fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_raw_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_raw_admissions a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r
     JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=r.round_id AND a.operation_token=OLD.operation_token
     JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_after_b_adoptions origin ON origin.round_id=r.round_id
     JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_claim_token=origin.c_claim_token
       AND reserved.reserved_at=OLD.created_at
     JOIN sync_jobs j ON j.job_id=origin.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
     JOIN stable_recovery_operations o ON o.epoch_id=origin.c_epoch_id AND o.operation_token=a.operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.admitted_at AND o.verified_at IS NULL
     WHERE a.admitted_at=OLD.updated_at AND r.verified_at=NEW.updated_at AND t.pause_stamp=NEW.notice_stamp
       AND b.origin_notice_identity=NEW.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=t.raw_admitted_at AND o.verified_at IS NULL
     WHERE t.next_stage=''DETAIL'' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.raw_operation_token=OLD.operation_token
       AND t.operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.raw_pause_verified_at=OLD.updated_at
       AND t.admitted_at=NEW.updated_at AND t.raw_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C RAW claim fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_raw_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions WHERE operation_token=OLD.operation_token)
 AND NOT (OLD.state=''HELD'' AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND OLD.review_reason IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     JOIN stable_recovery_epochs e ON e.epoch_id=d.c_epoch_id AND e.state=''COMPLETE'' AND e.updated_at=d.verified_at
     JOIN stable_recovery_operations o ON o.operation_token=d.operation_token AND o.epoch_id=e.epoch_id
       AND o.state=''VERIFIED'' AND o.verified_at=d.verified_at
     JOIN sync_jobs j ON j.job_id=d.c_job_id AND j.status=''COMPLETED'' AND j.updated_at=d.verified_at
       AND j.entity_type=''EXPENSE'' AND j.entity_key=d.c_expense_id AND j.entity_version=1 AND j.trace_id=d.c_trace_id
       AND j.lease_token IS NULL AND j.lease_until IS NULL
     WHERE d.operation_token=OLD.operation_token AND d.spreadsheet_id=OLD.spreadsheet_id AND d.reserved_at=OLD.created_at
       AND d.claim_updated_at=OLD.updated_at AND d.pause_stamp=OLD.notice_stamp AND d.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C RAW claim fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_operation_replace','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_raw_operation_replace
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM stable_recovery_operations o JOIN serial_pilot_release_c_raw_admissions a ON a.operation_token=o.operation_token
  WHERE o.operation_token=NEW.operation_token OR o.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,''release C RAW operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.raw_sheet_id AND NEW.marker=d.reservation_marker
       AND NEW.entity_id=d.c_expense_id AND NEW.source_version=1 AND NEW.operation_token=d.raw_operation_token
       AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_cancel','stable_expense_cancellation_writes',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_cancel
BEFORE INSERT ON stable_expense_cancellation_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_daily_evidence','continuous_daily_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_daily_evidence
BEFORE INSERT ON continuous_daily_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
       AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
       AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_notice','continuous_notice_dispatches',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_notice
BEFORE INSERT ON continuous_notice_dispatches
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_handoff','continuous_normal_notice_handoffs',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_handoff
BEFORE INSERT ON continuous_normal_notice_handoffs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_final_notice','continuous_final_notice_evidence',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_final_notice
BEFORE INSERT ON continuous_final_notice_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_job_update','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_c_after_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type=''EXPENSE'' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.last_error IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_job_id=OLD.job_id AND p.c_expense_id=OLD.entity_key AND original.c_trace_id=OLD.trace_id AND OLD.updated_at=original.c_updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=a.c_claim_token OR o.epoch_id=a.c_epoch_id)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND OLD.attempt_count=1 AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL
   AND NEW.status=''PENDING'' AND NEW.attempt_count=1 AND NEW.last_error=''ISSUE348_RELEASE_C_RAW_READY''
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id AND a.c_job_id=OLD.job_id
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest AND original.c_trace_id=OLD.trace_id
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at AND o.verified_at IS NULL
     WHERE a.lease_token=OLD.lease_token AND a.lease_until=OLD.lease_until AND a.adopted_at=OLD.updated_at
       AND r.verified_at=NEW.updated_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=1 AND OLD.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND OLD.next_attempt_at IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status=''PROCESSING'' AND NEW.attempt_count=2
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.adopted_at
     WHERE a.c_job_id=OLD.job_id AND a.c_expense_id=OLD.entity_key AND a.c_trace_id=OLD.trace_id
       AND a.ready_at=OLD.updated_at AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.raw_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.raw_pause_verified_at
       AND c.notice_stamp=t.raw_pause_stamp AND c.notice_identity=t.origin_notice_identity
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.pacing_total_admissions
       AND s.last_admission_ms=CAST(round(unixepoch(t.admitted_at,''subsec'')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.next_stage=''DETAIL'' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND t.raw_lease_token=OLD.lease_token AND t.raw_lease_until=OLD.lease_until AND t.raw_admitted_at=OLD.updated_at
       AND t.lease_token=NEW.lease_token AND t.lease_until=NEW.lease_until AND t.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.last_error IS NULL AND NEW.last_error IS NULL
   AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.prior_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=t.prior_pause_verified_at
       AND c.notice_stamp=t.prior_pause_stamp AND c.notice_identity=t.origin_notice_identity AND c.created_at=t.reserved_at
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.prior_pacing_total_admissions+1
       AND s.last_admission_ms=CAST(round(unixepoch(t.recorded_at,''subsec'')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.disposition=''DETAIL'' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND OLD.attempt_count=t.prior_stage_index+2 AND NEW.attempt_count=t.next_stage_index+2
       AND t.prior_lease_token=OLD.lease_token AND t.prior_lease_until=OLD.lease_until AND t.prior_admitted_at=OLD.updated_at
       AND t.next_lease_token=NEW.lease_token AND t.next_lease_until=NEW.lease_until AND t.recorded_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND NEW.entity_type=OLD.entity_type AND NEW.entity_key=OLD.entity_key
   AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id AND NEW.attempt_count=OLD.attempt_count
   AND OLD.status=''PROCESSING'' AND NEW.status=''COMPLETED'' AND OLD.last_error IS NULL AND NEW.last_error IS NULL
   AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     JOIN stable_recovery_epochs e ON e.epoch_id=d.c_epoch_id AND e.state=''COMPLETE'' AND e.updated_at=d.verified_at
     JOIN stable_recovery_operations o ON o.operation_token=d.operation_token AND o.epoch_id=e.epoch_id
       AND o.state=''VERIFIED'' AND o.verified_at=d.verified_at
     WHERE d.c_job_id=OLD.job_id AND OLD.entity_type=''EXPENSE'' AND OLD.entity_version=1 AND d.c_expense_id=OLD.entity_key
       AND d.c_trace_id=OLD.trace_id AND OLD.attempt_count=d.item_count+2 AND OLD.updated_at=d.admitted_at
       AND d.lease_token=OLD.lease_token AND d.lease_until=OLD.lease_until AND d.verified_at=NEW.updated_at))
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_after_b_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_after_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_after_b_reservations p ON p.c_claim_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
      OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_pause_results result ON result.c_claim_token=a.c_claim_token AND result.observation_digest=a.pause_digest
     JOIN serial_pilot_release_c_pause_attempts original ON original.c_claim_token=result.c_claim_token AND original.attempt_token=result.attempt_token
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     WHERE a.c_claim_token=OLD.operation_token AND OLD.created_at=p.reserved_at AND OLD.updated_at=p.reserved_at
       AND NEW.updated_at=a.adopted_at AND NEW.notice_stamp=original.pause_stamp AND NEW.notice_identity=b.origin_notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE a.spreadsheet_id=OLD.spreadsheet_id AND a.c_claim_token=OLD.operation_token AND a.operation_token=NEW.operation_token
       AND a.reserved_at=OLD.created_at AND a.adopted_at=OLD.updated_at AND a.admitted_at=NEW.updated_at
       AND a.pause_stamp=OLD.notice_stamp AND a.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_operation','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o
     WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.c_claim_token=NEW.operation_token AND a.adopted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
      OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=a.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.operation_token=NEW.operation_token AND a.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state=''VERIFIED'' AND o.admitted_at=t.raw_admitted_at AND o.verified_at=t.admitted_at
     WHERE t.next_stage=''DETAIL'' AND t.c_epoch_id=NEW.epoch_id AND t.operation_token=NEW.operation_token AND t.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.next_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=t.recorded_at AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state=''VERIFIED'' AND o.admitted_at=t.prior_admitted_at AND o.verified_at=t.recorded_at
     WHERE t.disposition=''DETAIL'' AND t.c_epoch_id=NEW.epoch_id AND t.next_operation_token=NEW.operation_token AND t.recorded_at=NEW.admitted_at))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_raw_ledger_catalogue;
CREATE VIEW serial_pilot_release_c_raw_ledger_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_raw_ledger_grants','serial_pilot_release_c_raw_ledger_grants',
  'CREATE TABLE serial_pilot_release_c_raw_ledger_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_pause_results(round_id),
  raw_receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(receipt_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_pause_results(pause_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 ('table','serial_pilot_release_c_raw_ledger_preparations','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TABLE serial_pilot_release_c_raw_ledger_preparations (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_pause_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ledger_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE CHECK(length(prepare_token)=36),
  spreadsheet_id TEXT NOT NULL CHECK(length(spreadsheet_id)>0),
  c_expense_id TEXT NOT NULL CHECK(length(c_expense_id)>0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  raw_sheet_id INTEGER NOT NULL CHECK(raw_sheet_id>=0),
  raw_sheet_name TEXT NOT NULL CHECK(length(raw_sheet_name)>0),
  raw_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  raw_lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  nonce TEXT NOT NULL UNIQUE CHECK(length(nonce)=32 AND nonce NOT GLOB ''*[^a-f0-9]*''),
  reservation_marker TEXT NOT NULL CHECK(length(reservation_marker) BETWEEN 43 AND 52),
  marker TEXT NOT NULL UNIQUE CHECK(marker=''LWC_''||nonce),
  target_row INTEGER NOT NULL CHECK(target_row BETWEEN 2 AND 5000),
  before_rows INTEGER NOT NULL CHECK(before_rows BETWEEN 2 AND 5000),
  write_mode TEXT NOT NULL CHECK((write_mode=''REPLACE'' AND target_row<=before_rows
      AND substr(reservation_marker,1,length(''MPL1_EMPTY_''||target_row||''_''))=''MPL1_EMPTY_''||target_row||''_''
      AND length(reservation_marker)=length(''MPL1_EMPTY_''||target_row||''_'')+32
      AND substr(reservation_marker,-32) NOT GLOB ''*[^a-f0-9]*'')
    OR (write_mode=''APPEND'' AND target_row=before_rows+1 AND reservation_marker=''MPL1_APPEND_''||nonce)),
  before_digest TEXT NOT NULL CHECK(length(before_digest)=64 AND before_digest NOT GLOB ''*[^a-f0-9]*''),
  grid_digest TEXT NOT NULL CHECK(length(grid_digest)=64 AND grid_digest NOT GLOB ''*[^a-f0-9]*''),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB ''*[^a-f0-9]*''),
  request_body TEXT NOT NULL CHECK(length(request_body)<=120000 AND json_valid(request_body) AND json_type(request_body,''$.requests'') IS ''array''
    AND json_array_length(request_body,''$.requests'')=1),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_raw_ledger_spends','serial_pilot_release_c_raw_ledger_spends',
  'CREATE TABLE serial_pilot_release_c_raw_ledger_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ledger_preparations(round_id),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>prepare_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('view','serial_pilot_release_c_raw_ledger_lineage','serial_pilot_release_c_raw_ledger_lineage',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_lineage AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_source_revision,p.c_source_digest,
  p.c_claim_token,p.c_epoch_id,p.posting_month,p.incident_fingerprint,p.origin_notice_identity,p.notice_style_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,p.marker AS daily_marker,p.journal_rowid AS daily_journal_rowid,
  p.proof_digest,p.preimage_digest,p.c_ready_digest,p.raw_receipt_digest,p.raw_pause_digest,p.raw_pause_stamp,
  p.raw_pause_attempt_token,p.raw_pause_dispatch_token,p.raw_pause_verified_at,p.raw_operation_token,p.raw_lease_token,
  p.raw_lease_until,p.raw_admitted_at,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,p.raw_pacing_limit
FROM serial_pilot_release_c_raw_pause_positive p'),
 ('view','serial_pilot_release_c_raw_ledger_retained','serial_pilot_release_c_raw_ledger_retained',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_retained AS
SELECT p.*,d.grant_digest AS ledger_grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,
  g.external_fence_digest AS ledger_fence,g.approved_at AS ledger_grant_approved_at,g.expires_at AS ledger_grant_expires_at,
  g.revoked_at AS ledger_grant_revoked_at,d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,
  d.reservation_marker AS ledger_reservation_marker,d.marker AS ledger_marker,d.target_row AS ledger_target_row,
  d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,d.before_digest AS ledger_before_digest,
  d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,d.request_digest AS ledger_request_digest,
  d.prepared_at AS ledger_prepared_at,j.state AS ledger_state,m.rowid AS ledger_marker_rowid,j.rowid AS ledger_journal_rowid,
  e.rowid AS ledger_evidence_rowid
FROM serial_pilot_release_c_raw_ledger_lineage p
JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id
  AND d.spreadsheet_id=p.spreadsheet_id AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest
  AND d.raw_sheet_id=p.raw_sheet_id AND d.raw_sheet_name=p.raw_sheet_name
  AND d.raw_operation_token=p.raw_operation_token AND d.raw_lease_token=p.raw_lease_token
JOIN serial_pilot_release_c_raw_ledger_grants g ON g.grant_digest=d.grant_digest AND g.round_id=p.round_id
  AND g.raw_receipt_digest=p.raw_receipt_digest AND g.operation_token=p.raw_operation_token
  AND g.lease_token=p.raw_lease_token AND g.pause_digest=p.raw_pause_digest
  AND g.approved_at>=p.raw_pause_verified_at AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at AND g.expires_at<=p.raw_lease_until
  AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at)
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
  AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
  AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
  AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
  AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token
  AND ((j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at) OR (j.state=''VERIFIED'' AND j.updated_at>=d.prepared_at))
JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=d.spreadsheet_id AND e.entity_id=d.c_expense_id
  AND e.projection=''EXPENSE_RAW'' AND e.operation_kind=''CONFIRM'' AND e.sheet_id=d.raw_sheet_id AND e.sheet_name=d.raw_sheet_name
  AND e.source_version=1 AND e.operation_token=d.raw_operation_token AND e.marker=d.marker AND e.target_row=d.target_row
  AND e.before_rows=d.before_rows AND e.write_mode=d.write_mode AND e.before_digest=d.before_digest
  AND e.payload_digest=d.payload_digest AND e.created_at=d.prepared_at'),
 ('view','serial_pilot_release_c_raw_ledger_spent','serial_pilot_release_c_raw_ledger_spent',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_spent AS
SELECT p.*,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at
FROM serial_pilot_release_c_raw_ledger_retained p
JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=p.round_id AND s.prepare_token=p.ledger_prepare_token
  AND s.request_digest=p.ledger_request_digest AND s.started_at>=p.ledger_prepared_at
WHERE s.started_at<p.ledger_grant_expires_at AND (p.ledger_grant_revoked_at IS NULL OR s.started_at<=p.ledger_grant_revoked_at)'),
 ('view','serial_pilot_release_c_raw_ledger_hold','serial_pilot_release_c_raw_ledger_hold',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_hold AS
SELECT reserved.round_id,b.spreadsheet_id,reserved.c_job_id,reserved.c_expense_id,origin.c_trace_id,reserved.c_source_revision,
  reserved.c_source_digest,reserved.c_claim_token,reserved.c_epoch_id,b.posting_month,b.incident_fingerprint,
  b.origin_notice_identity,b.notice_style_digest,tabs.notice_sheet_id,tabs.notice_sheet_name,tabs.daily_sheet_id,tabs.daily_sheet_name,
  tabs.raw_sheet_id,tabs.raw_sheet_name,tabs.detail_sheet_id,tabs.detail_sheet_name,day.marker,day.target_row,day.before_rows,
  day.before_digest,day.payload_digest,seal.journal_rowid,seal.proof_digest,seal.preimage_digest,ready.ready_digest AS c_ready_digest,
  raw.receipt_digest AS raw_receipt_digest,paused.pause_digest AS raw_pause_digest,notice.pause_stamp AS raw_pause_stamp,
  paused.verified_at AS raw_pause_verified_at,raw.operation_token AS raw_operation_token,raw.lease_token AS raw_lease_token,
  raw.lease_until AS raw_lease_until,raw.admitted_at AS raw_admitted_at,
  CAST(round(unixepoch(raw.admitted_at,''subsec'')*1000) AS INTEGER) AS raw_pacing_admitted_ms,
  raw.pacing_total_admissions AS raw_pacing_total_admissions,raw.pacing_limit AS raw_pacing_limit
FROM serial_pilot_release_c_after_b_reservations reserved
JOIN serial_pilot_release_c_after_b_grants origin ON origin.grant_digest=reserved.grant_digest AND origin.round_id=reserved.round_id
  AND origin.c_job_id=reserved.c_job_id AND origin.c_expense_id=reserved.c_expense_id
  AND origin.c_source_revision=reserved.c_source_revision AND origin.c_source_digest=reserved.c_source_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=reserved.round_id
JOIN serial_pilot_release_b_writer_grants tabs ON tabs.grant_digest=b.owner_grant_digest AND tabs.round_id=b.round_id
  AND tabs.spreadsheet_id=b.spreadsheet_id AND tabs.notice_sheet_id=b.notice_sheet_id AND tabs.daily_sheet_id=b.daily_sheet_id
  AND tabs.raw_sheet_id=b.raw_sheet_id AND tabs.detail_sheet_id=b.detail_sheet_id
JOIN serial_pilot_release_c_after_b_adoptions adopted ON adopted.round_id=reserved.round_id
  AND adopted.c_job_id=reserved.c_job_id AND adopted.c_claim_token=reserved.c_claim_token AND adopted.c_epoch_id=reserved.c_epoch_id
JOIN serial_pilot_release_c_daily_preparations day ON day.round_id=adopted.round_id AND day.adoption_digest=adopted.adoption_digest
  AND day.lease_token=adopted.lease_token AND day.c_claim_token=adopted.c_claim_token
  AND day.c_source_revision=reserved.c_source_revision AND day.c_source_digest=reserved.c_source_digest
JOIN serial_pilot_release_c_daily_proofs seal ON seal.round_id=day.round_id AND seal.request_digest=day.request_digest
JOIN serial_pilot_release_c_daily_ready_results ready ON ready.round_id=seal.round_id AND ready.next_stage=''EXPENSE_RAW''
  AND ready.verified_at>=seal.verified_at
JOIN serial_pilot_release_c_raw_admissions raw ON raw.round_id=ready.round_id AND raw.admitted_at>=ready.verified_at
  AND raw.pacing_total_admissions=adopted.pacing_total_admissions+1
JOIN serial_pilot_release_c_raw_grants grant ON grant.grant_digest=raw.grant_digest AND grant.round_id=raw.round_id
  AND grant.c_job_id=reserved.c_job_id AND grant.ready_digest=ready.ready_digest
JOIN serial_pilot_release_c_raw_pause_results paused ON paused.round_id=raw.round_id
  AND paused.verified_at>=raw.admitted_at AND paused.verified_at<raw.lease_until
JOIN serial_pilot_release_c_raw_pause_attempts notice ON notice.round_id=paused.round_id AND notice.attempt_token=paused.attempt_token
JOIN serial_pilot_release_c_raw_pause_spends spent ON spent.round_id=paused.round_id AND spent.attempt_token=paused.attempt_token
  AND spent.dispatch_token=paused.dispatch_token AND spent.request_digest=notice.request_digest
  AND spent.started_at>=notice.prepared_at AND spent.started_at<=paused.verified_at
WHERE b.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=reserved.round_id AND r.state=''OPEN'')
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=reserved.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_grants g WHERE g.grant_digest=paused.observation_grant_digest
    AND g.round_id=paused.round_id AND g.mode=''OBSERVE'' AND g.observer_attempt_token=notice.attempt_token
    AND g.raw_receipt_digest=raw.receipt_digest AND g.raw_operation_token=raw.operation_token AND g.raw_lease_token=raw.lease_token)
  AND EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=seal.journal_rowid AND j.spreadsheet_id=b.spreadsheet_id
    AND j.entity_type=''EXPENSE'' AND j.entity_id=reserved.c_expense_id AND j.projection=''DAILY'' AND j.source_version=1
    AND j.sheet_id=tabs.daily_sheet_id AND j.sheet_name=tabs.daily_sheet_name AND j.source_digest=reserved.c_source_digest
    AND j.operation_token=adopted.c_claim_token AND j.state=''VERIFIED'' AND j.updated_at=seal.verified_at)
  AND EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=b.spreadsheet_id AND i.entity_type=''EXPENSE''
    AND i.entity_id=reserved.c_expense_id AND i.projection=''DAILY'' AND i.sheet_id=tabs.daily_sheet_id AND i.sheet_name=tabs.daily_sheet_name
    AND i.source_version=1 AND i.source_digest=reserved.c_source_digest AND i.preimage_width=day.before_columns
    AND i.preimage_digest=seal.preimage_digest AND i.created_at=seal.verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=reserved.c_epoch_id AND e.spreadsheet_id=b.spreadsheet_id
    AND e.target_type=''EXPENSE'' AND e.target_key=reserved.c_expense_id AND e.target_version=1 AND e.state=''ARMED'')
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=reserved.c_epoch_id AND o.operation_token=adopted.c_claim_token
    AND o.state=''VERIFIED'' AND o.admitted_at=adopted.adopted_at AND o.verified_at=ready.verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=reserved.c_epoch_id AND o.operation_token=raw.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=raw.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=reserved.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=reserved.c_expense_id
    AND j.entity_version=1 AND j.trace_id=origin.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=raw.admitted_at
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=raw.lease_token AND j.lease_until=raw.lease_until)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=raw.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=paused.verified_at
    AND c.notice_stamp=notice.pause_stamp AND c.notice_identity=b.origin_notice_identity AND c.created_at=reserved.reserved_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=b.spreadsheet_id AND s.reserved_units=52
    AND s.last_admission_ms=CAST(round(unixepoch(raw.admitted_at,''subsec'')*1000) AS INTEGER)
    AND s.window_minute=CAST(unixepoch(raw.admitted_at)/60 AS INTEGER) AND s.total_admissions=raw.pacing_total_admissions)'),
 ('view','serial_pilot_release_c_raw_ledger_scope','serial_pilot_release_c_raw_ledger_scope',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_scope AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_source_revision,p.c_source_digest,
  p.c_claim_token,p.c_epoch_id,p.posting_month,p.origin_notice_identity,p.notice_style_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,p.proof_digest,p.preimage_digest,p.c_ready_digest,
  p.raw_receipt_digest,p.raw_pause_digest,p.raw_pause_stamp,p.raw_pause_verified_at,p.raw_operation_token,p.raw_lease_token,
  p.raw_lease_until,p.raw_admitted_at,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,p.raw_pacing_limit,
  d.grant_digest AS prepared_grant_digest,d.prepare_token AS ledger_prepare_token,d.request_digest AS ledger_request_digest
FROM serial_pilot_release_c_raw_ledger_hold p
LEFT JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id
WHERE p.raw_lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND NOT COALESCE(q.operation_token=d.raw_operation_token AND q.spreadsheet_id=d.spreadsheet_id
      AND q.entity_type=''EXPENSE'' AND q.entity_id=d.c_expense_id AND q.projection=''EXPENSE_RAW'' AND q.source_version=1
      AND q.sheet_id=d.raw_sheet_id AND q.sheet_name=d.raw_sheet_name AND q.source_digest=d.c_source_digest
      AND q.state=''IN_FLIGHT'' AND q.updated_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.marker=p.marker
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token)
    AND NOT COALESCE(q.spreadsheet_id=d.spreadsheet_id AND q.sheet_id=d.raw_sheet_id AND q.marker=d.reservation_marker
      AND q.entity_id=d.c_expense_id AND q.source_version=1 AND q.operation_token=d.raw_operation_token AND q.created_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token AND q.marker=p.marker
      AND q.target_row=p.target_row AND q.before_rows=p.before_rows AND q.before_digest=p.before_digest AND q.payload_digest=p.payload_digest))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND NOT COALESCE(q.spreadsheet_id=d.spreadsheet_id AND q.entity_id=d.c_expense_id AND q.sheet_id=d.raw_sheet_id
      AND q.sheet_name=d.raw_sheet_name AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.source_version=1
      AND q.operation_token=d.raw_operation_token AND q.marker=d.marker AND q.target_row=d.target_row AND q.before_rows=d.before_rows
      AND q.write_mode=d.write_mode AND q.before_digest=d.before_digest AND q.payload_digest=d.payload_digest AND q.created_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_ledger_authority','serial_pilot_release_c_raw_ledger_authority',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_authority AS
SELECT p.*,g.grant_digest AS ledger_grant_digest,g.worker_version AS ledger_worker,g.writer_digest AS ledger_writer,
  g.external_fence_digest AS ledger_fence
FROM serial_pilot_release_c_raw_ledger_scope p
JOIN serial_pilot_release_c_raw_ledger_grants g ON g.round_id=p.round_id AND g.raw_receipt_digest=p.raw_receipt_digest
  AND g.pause_digest=p.raw_pause_digest AND g.operation_token=p.raw_operation_token AND g.lease_token=p.raw_lease_token
  AND p.raw_pause_verified_at<=g.approved_at AND g.expires_at<=p.raw_lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (p.prepared_grant_digest IS NULL OR p.prepared_grant_digest=g.grant_digest)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_raw_ledger_prepared_rows','serial_pilot_release_c_raw_ledger_prepared_rows',
  'CREATE VIEW serial_pilot_release_c_raw_ledger_prepared_rows AS
SELECT d.round_id,d.grant_digest,d.prepare_token,d.request_digest,d.prepared_at
FROM serial_pilot_release_c_raw_ledger_preparations d
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
  AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
  AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes p ON p.spreadsheet_id=d.spreadsheet_id AND p.entity_type=''EXPENSE'' AND p.entity_id=d.c_expense_id
  AND p.projection=''EXPENSE_RAW'' AND p.sheet_id=d.raw_sheet_id AND p.sheet_name=d.raw_sheet_name AND p.source_version=1
  AND p.source_digest=d.c_source_digest AND p.operation_token=d.raw_operation_token AND p.state=''IN_FLIGHT'' AND p.updated_at=d.prepared_at
JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=d.spreadsheet_id AND e.entity_id=d.c_expense_id
  AND e.projection=''EXPENSE_RAW'' AND e.operation_kind=''CONFIRM'' AND e.sheet_id=d.raw_sheet_id AND e.sheet_name=d.raw_sheet_name
  AND e.source_version=1 AND e.operation_token=d.raw_operation_token AND e.marker=d.marker AND e.target_row=d.target_row
  AND e.before_rows=d.before_rows AND e.write_mode=d.write_mode AND e.before_digest=d.before_digest
  AND e.payload_digest=d.payload_digest AND e.created_at=d.prepared_at'),
 ('trigger','serial_pilot_release_c_raw_ledger_grant_guard','serial_pilot_release_c_raw_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ledger_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_scope p WHERE p.round_id=NEW.round_id
   AND p.ledger_prepare_token IS NULL AND p.raw_receipt_digest=NEW.raw_receipt_digest AND p.raw_operation_token=NEW.operation_token
   AND p.raw_lease_token=NEW.lease_token AND p.raw_pause_digest=NEW.pause_digest
   AND p.raw_pause_verified_at<=NEW.approved_at AND NEW.expires_at<=p.raw_lease_until)
BEGIN SELECT RAISE(ABORT,''release C RAW ledger grant unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_grant_update','serial_pilot_release_c_raw_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ledger_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.raw_receipt_digest<>NEW.raw_receipt_digest OR OLD.lease_token<>NEW.lease_token OR OLD.operation_token<>NEW.operation_token
 OR OLD.pause_digest<>NEW.pause_digest OR OLD.worker_version<>NEW.worker_version OR OLD.writer_digest<>NEW.writer_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C RAW ledger grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_grant_no_delete','serial_pilot_release_c_raw_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ledger_grants
BEGIN SELECT RAISE(ABORT,''release C RAW ledger grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_prepare_guard','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_prepare_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ledger_preparations
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d WHERE d.rowid=NEW.rowid OR d.round_id=NEW.round_id
   OR d.grant_digest=NEW.grant_digest OR d.prepare_token=NEW.prepare_token OR d.nonce=NEW.nonce OR d.marker=NEW.marker)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_authority p
   CROSS JOIN (SELECT CASE WHEN NEW.write_mode=''REPLACE'' THEN json_extract(NEW.request_body,''$.requests[0].findReplace.replacement'')
     ELSE json_extract(NEW.request_body,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'') END AS payload) body
   WHERE p.round_id=NEW.round_id AND p.ledger_grant_digest=NEW.grant_digest AND p.ledger_prepare_token IS NULL
     AND NEW.spreadsheet_id=p.spreadsheet_id AND NEW.c_expense_id=p.c_expense_id AND NEW.c_source_digest=p.c_source_digest
     AND NEW.raw_operation_token=p.raw_operation_token AND NEW.raw_lease_token=p.raw_lease_token
     AND NEW.raw_sheet_id=p.raw_sheet_id AND NEW.raw_sheet_name=p.raw_sheet_name
     AND typeof(body.payload)=''text'' AND substr(body.payload,-37)=''␟''||NEW.marker
     AND substr(body.payload,1,length(''MPL1␟EXPENSE_RAW␟''||p.c_expense_id||''␟␟1␟CONFIRMED␟␟␟s:''||p.c_expense_id||''␟''))
       =''MPL1␟EXPENSE_RAW␟''||p.c_expense_id||''␟␟1␟CONFIRMED␟␟␟s:''||p.c_expense_id||''␟''
     AND ((NEW.write_mode=''REPLACE'' AND NEW.request_body=json_object(''requests'',json_array(
       json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.raw_sheet_id,''startRowIndex'',NEW.target_row-1,
         ''endRowIndex'',NEW.target_row,''startColumnIndex'',25,''endColumnIndex'',26),''find'',NEW.reservation_marker,''replacement'',body.payload,
         ''matchCase'',json(''true''),''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
       OR (NEW.write_mode=''APPEND'' AND NEW.request_body=json_set(''{"requests":[{"appendCells":{"sheetId":0,"rows":[{"values":[{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,25),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,25),3,9999),\"\"),\"\"),\"\")"}},{},{},{},{},{},{},{},{},{"userEnteredValue":{"stringValue":""}}]}],"fields":"userEnteredValue"}}]}'',
         ''$.requests[0].appendCells.sheetId'',p.raw_sheet_id,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'',body.payload))))
BEGIN SELECT RAISE(ABORT,''release C RAW ledger preparation unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_prepare_apply','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_c_raw_ledger_preparations
BEGIN
  INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
    VALUES(NEW.spreadsheet_id,NEW.raw_sheet_id,NEW.reservation_marker,NEW.c_expense_id,1,NEW.raw_operation_token,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW marker unapplied'') END;
  INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,operation_token,state,updated_at)
    VALUES(NEW.spreadsheet_id,''EXPENSE'',NEW.c_expense_id,''EXPENSE_RAW'',NEW.raw_sheet_id,NEW.raw_sheet_name,1,
      NEW.c_source_digest,NEW.raw_operation_token,''IN_FLIGHT'',NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW journal unapplied'') END;
  INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
    source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
    VALUES(NEW.spreadsheet_id,NEW.c_expense_id,''EXPENSE_RAW'',''CONFIRM'',NEW.raw_sheet_id,NEW.raw_sheet_name,1,
      NEW.raw_operation_token,NEW.marker,NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW evidence unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_raw_ledger_spend_guard','serial_pilot_release_c_raw_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_spend_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ledger_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.prepare_token IN(NEW.prepare_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.prepare_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,ledger_grant_digest FROM serial_pilot_release_c_raw_ledger_authority WHERE round_id=NEW.round_id
   )
   SELECT 1 FROM live p JOIN serial_pilot_release_c_raw_ledger_prepared_rows d
     ON d.round_id=p.round_id AND d.grant_digest=p.ledger_grant_digest
   WHERE d.prepare_token=NEW.prepare_token AND d.request_digest=NEW.request_digest AND d.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C RAW ledger spend unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_journal_update','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_journal_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM stable_projection_writes j JOIN serial_pilot_release_c_raw_ledger_preparations d
  ON d.spreadsheet_id=j.spreadsheet_id AND d.c_expense_id=j.entity_id AND d.raw_operation_token=j.operation_token
  WHERE j.rowid IN(OLD.rowid,NEW.rowid) AND j.entity_type=''EXPENSE'' AND j.projection=''EXPENSE_RAW'')
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r
     JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=r.round_id AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.c_expense_id AND OLD.projection=''EXPENSE_RAW'' AND OLD.sheet_id=d.raw_sheet_id AND OLD.sheet_name=d.raw_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.raw_operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
BEGIN SELECT RAISE(ABORT,''release C RAW journal retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_prepare_no_update','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C RAW ledger evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_prepare_no_delete','serial_pilot_release_c_raw_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C RAW ledger evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_spend_no_update','serial_pilot_release_c_raw_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C RAW ledger evidence retained''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_spend_no_delete','serial_pilot_release_c_raw_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C RAW ledger evidence retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE NEW.operation_token=p.c_claim_token OR (NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=p.c_expense_id)
    OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid=NEW.rowid AND m.operation_token=p.c_claim_token))
 AND NOT (NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid=NEW.rowid OR m.operation_token=NEW.operation_token
     OR (m.spreadsheet_id=NEW.spreadsheet_id AND m.sheet_id=NEW.sheet_id AND m.marker=NEW.marker))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.sheet_id=a.daily_sheet_id AND NEW.entity_id=a.c_expense_id
       AND NEW.source_version=1 AND NEW.operation_token=d.c_claim_token AND NEW.marker=d.marker AND NEW.created_at=d.prepared_at))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.raw_sheet_id AND NEW.marker=d.reservation_marker
       AND NEW.entity_id=d.c_expense_id AND NEW.source_version=1 AND NEW.operation_token=d.raw_operation_token
       AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider marker fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_claim_token=NEW.operation_token
  OR (NEW.entity_type=''EXPENSE'' AND (p.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  OR EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid AND j.operation_token=p.c_claim_token))
 AND NOT (NEW.entity_type=''EXPENSE'' AND NEW.projection=''DAILY'' AND NEW.source_version=1 AND NEW.state=''IN_FLIGHT''
   AND NOT EXISTS(SELECT 1 FROM stable_projection_writes j WHERE j.rowid=NEW.rowid OR j.operation_token=NEW.operation_token)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_preparations d
     JOIN serial_pilot_release_c_after_b_adoption_lineage a ON a.round_id=d.round_id AND a.adoption_digest=d.adoption_digest
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=a.spreadsheet_id AND m.sheet_id=a.daily_sheet_id
       AND m.marker=d.marker AND m.entity_id=a.c_expense_id AND m.operation_token=d.c_claim_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=a.spreadsheet_id AND NEW.sheet_id=a.daily_sheet_id AND NEW.sheet_name=a.daily_sheet_name
       AND NEW.entity_id=a.c_expense_id AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.c_claim_token
       AND NEW.updated_at=d.prepared_at))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider projection fenced''); END'),
 ('trigger','serial_pilot_release_c_after_b_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_after_b_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_claim_token=NEW.operation_token OR (1 AND (p.c_expense_id=NEW.entity_id
    OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
       AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
       AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.raw_sheet_id AND NEW.marker=d.reservation_marker
       AND NEW.entity_id=d.c_expense_id AND NEW.source_version=1 AND NEW.operation_token=d.raw_operation_token
       AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
       AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
       AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id
       AND NEW.projection=''EXPENSE_RAW'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name
       AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.raw_operation_token
       AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_raw_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.operation_token=NEW.operation_token)
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
     JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
       AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
       AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
     WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
       AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1
       AND NEW.operation_token=d.raw_operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row AND NEW.before_rows=d.before_rows
       AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C RAW provider operation fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_raw_pause_catalogue;
CREATE VIEW serial_pilot_release_c_raw_pause_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_raw_pause_grants','serial_pilot_release_c_raw_pause_grants',
  'CREATE TABLE serial_pilot_release_c_raw_pause_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(round_id),
  raw_receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(receipt_digest),
  raw_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  raw_lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_raw_pause_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_c_raw_pause_attempts','serial_pilot_release_c_raw_pause_attempts',
  'CREATE TABLE serial_pilot_release_c_raw_pause_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_admissions(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  pause_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',pause_stamp) IS pause_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_raw_pause_spends','serial_pilot_release_c_raw_pause_spends',
  'CREATE TABLE serial_pilot_release_c_raw_pause_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_pause_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_c_raw_pause_results','serial_pilot_release_c_raw_pause_results',
  'CREATE TABLE serial_pilot_release_c_raw_pause_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_pause_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_pause_grants(grant_digest),
  pause_digest TEXT NOT NULL UNIQUE CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_raw_pause_pending','serial_pilot_release_c_raw_pause_pending',
  'CREATE VIEW serial_pilot_release_c_raw_pause_pending AS
SELECT p.round_id, p.grant_digest, p.c_job_id, p.c_claim_token, p.c_epoch_id, p.pause_digest, p.lease_token,
  p.adopted_at, p.lease_until, p.pacing_admitted_ms, p.pacing_total_admissions, p.adoption_digest,
  p.spreadsheet_id, p.receipt_digest, p.c_source_revision, p.c_source_digest, p.c_expense_id, p.c_trace_id,
  p.incident_fingerprint, p.b_job_id, p.close_token, p.close_digest, p.posting_month, p.c_pause_stamp,
  p.c_pause_attempt_token, p.c_pause_request_digest, p.c_pause_dispatch_token, p.origin_notice_identity,
  p.notice_style_digest, p.notice_sheet_id, p.notice_sheet_name, p.daily_sheet_id, p.daily_sheet_name,
  p.raw_sheet_id, p.raw_sheet_name, p.detail_sheet_id, p.detail_sheet_name, p.worker_version, p.writer_digest,
  p.external_fence_digest, p.prepare_token, p.marker, p.target_row, p.before_rows, p.before_columns, p.blank_tail,
  p.before_digest, p.payload_digest, p.request_body, p.request_digest, p.daily_grant_digest, p.daily_fence,
  p.journal_rowid, p.journal_state, p.dispatch_token, p.proof_grant_digest, p.proof_worker, p.proof_reader,
  p.proof_fence, p.preimage_digest, p.proof_digest, p.verified_at, p.c_ready_attempt_token,
  p.c_ready_dispatch_token, p.c_ready_status, p.c_ready_stamp, p.c_ready_request_body, p.c_ready_request_digest,
  p.c_ready_dispatch_grant_digest, p.c_ready_dispatch_fence, p.c_ready_observer_grant_digest,
  p.c_ready_observer_fence, p.c_ready_digest, p.c_ready_verified_at, p.c_ready_next_stage, p.raw_operation_token,
  p.raw_lease_token, p.raw_lease_until, p.raw_admitted_at, p.raw_pacing_limit, p.raw_pacing_total_admissions,
  p.raw_pacing_admitted_ms, p.raw_receipt_digest, p.raw_grant_digest, p.raw_worker, p.raw_reader, p.raw_fence
FROM serial_pilot_release_c_raw_initial p
WHERE p.raw_lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r WHERE r.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.marker_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>p.evidence_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token IN(p.c_claim_token,p.raw_operation_token)
    OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_pause_authority','serial_pilot_release_c_raw_pause_authority',
  'CREATE VIEW serial_pilot_release_c_raw_pause_authority AS
SELECT p.*,g.grant_digest AS pause_grant_digest,g.worker_version AS pause_worker,g.reader_digest AS pause_reader,
  g.external_fence_digest AS pause_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_raw_pause_pending p
JOIN serial_pilot_release_c_raw_pause_grants g ON g.round_id=p.round_id AND g.raw_receipt_digest=p.raw_receipt_digest
  AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND p.raw_admitted_at<=g.approved_at AND g.expires_at<=p.raw_lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_raw_pause_spent','serial_pilot_release_c_raw_pause_spent',
  'CREATE VIEW serial_pilot_release_c_raw_pause_spent AS
SELECT a.round_id,a.attempt_token,a.pause_stamp,a.request_body,a.request_digest,a.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.raw_receipt_digest,g.raw_operation_token,g.raw_lease_token,g.approved_at AS dispatch_approved_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_raw_pause_attempts a
JOIN serial_pilot_release_c_raw_pause_spends s ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token
  AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_c_raw_pause_grants g ON g.grant_digest=a.grant_digest AND g.round_id=a.round_id AND g.mode=''DISPATCH''
  AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_raw_pause_positive','serial_pilot_release_c_raw_pause_positive',
  'CREATE VIEW serial_pilot_release_c_raw_pause_positive AS
SELECT p.round_id, p.grant_digest, p.c_job_id, p.c_claim_token, p.c_epoch_id, p.pause_digest, p.lease_token,
  p.adopted_at, p.lease_until, p.pacing_admitted_ms, p.pacing_total_admissions, p.adoption_digest,
  p.spreadsheet_id, p.receipt_digest, p.c_source_revision, p.c_source_digest, p.c_expense_id, p.c_trace_id,
  p.incident_fingerprint, p.b_job_id, p.close_token, p.close_digest, p.posting_month, p.c_pause_stamp,
  p.c_pause_attempt_token, p.c_pause_request_digest, p.c_pause_dispatch_token, p.origin_notice_identity,
  p.notice_style_digest, p.notice_sheet_id, p.notice_sheet_name, p.daily_sheet_id, p.daily_sheet_name,
  p.raw_sheet_id, p.raw_sheet_name, p.detail_sheet_id, p.detail_sheet_name, p.worker_version, p.writer_digest,
  p.external_fence_digest, p.prepare_token, p.marker, p.target_row, p.before_rows, p.before_columns, p.blank_tail,
  p.before_digest, p.payload_digest, p.request_body, p.request_digest, p.daily_grant_digest, p.daily_fence,
  p.journal_rowid, p.journal_state, p.dispatch_token, p.proof_grant_digest, p.proof_worker, p.proof_reader,
  p.proof_fence, p.preimage_digest, p.proof_digest, p.verified_at, p.c_ready_attempt_token,
  p.c_ready_dispatch_token, p.c_ready_status, p.c_ready_stamp, p.c_ready_request_body, p.c_ready_request_digest,
  p.c_ready_dispatch_grant_digest, p.c_ready_dispatch_fence, p.c_ready_observer_grant_digest,
  p.c_ready_observer_fence, p.c_ready_digest, p.c_ready_verified_at, p.c_ready_next_stage, p.raw_operation_token,
  p.raw_lease_token, p.raw_lease_until, p.raw_admitted_at, p.raw_pacing_limit, p.raw_pacing_total_admissions,
  p.raw_pacing_admitted_ms, p.raw_receipt_digest, p.raw_grant_digest, p.raw_worker, p.raw_reader, p.raw_fence,
  s.attempt_token AS raw_pause_attempt_token,s.dispatch_token AS raw_pause_dispatch_token,
  s.pause_stamp AS raw_pause_stamp,s.request_body AS raw_pause_request_body,s.request_digest AS raw_pause_request_digest,
  s.dispatch_grant_digest AS raw_pause_dispatch_grant_digest,s.dispatch_fence AS raw_pause_dispatch_fence,
  g.grant_digest AS raw_pause_observer_grant_digest,g.external_fence_digest AS raw_pause_observer_fence,
  r.pause_digest AS raw_pause_digest,r.verified_at AS raw_pause_verified_at
FROM serial_pilot_release_c_raw_lineage p
JOIN serial_pilot_release_c_raw_pause_results r ON r.round_id=p.round_id
JOIN serial_pilot_release_c_raw_pause_spent s ON s.round_id=p.round_id AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.raw_receipt_digest=p.raw_receipt_digest AND s.raw_operation_token=p.raw_operation_token
  AND s.raw_lease_token=p.raw_lease_token AND p.raw_admitted_at<=s.dispatch_approved_at AND s.dispatch_expires_at<=p.raw_lease_until
JOIN serial_pilot_release_c_raw_pause_grants g ON g.grant_digest=r.observation_grant_digest AND g.round_id=p.round_id
  AND g.raw_receipt_digest=p.raw_receipt_digest AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token AND s.started_at<=g.approved_at AND g.expires_at<=p.raw_lease_until
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_raw_pause_attached','serial_pilot_release_c_raw_pause_attached',
  'CREATE VIEW serial_pilot_release_c_raw_pause_attached AS
SELECT p.* FROM serial_pilot_release_c_raw_pause_positive p
WHERE p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=p.round_id AND r.state=''OPEN'')
  AND EXISTS(SELECT 1 FROM stable_source_revision s WHERE s.singleton=1 AND s.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1 AND e.state=''ARMED'')
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=p.raw_admitted_at
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.raw_lease_token AND j.lease_until=p.raw_lease_until)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.raw_operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=p.raw_pause_verified_at
    AND c.notice_stamp=p.raw_pause_stamp AND c.notice_identity=p.origin_notice_identity)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id
    AND s.last_admission_ms=p.raw_pacing_admitted_ms AND s.window_minute=p.raw_pacing_admitted_ms/60000
    AND s.reserved_units=52 AND s.total_admissions=p.raw_pacing_total_admissions)'),
 ('trigger','serial_pilot_release_c_raw_pause_grant_guard','serial_pilot_release_c_raw_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_pending p WHERE p.round_id=NEW.round_id
   AND p.raw_receipt_digest=NEW.raw_receipt_digest AND p.raw_operation_token=NEW.raw_operation_token AND p.raw_lease_token=NEW.raw_lease_token
   AND p.raw_admitted_at<=NEW.approved_at AND NEW.expires_at<=p.raw_lease_until
   AND ((NEW.mode=''DISPATCH'' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_attempts a WHERE a.round_id=p.round_id))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_spent s
      WHERE s.round_id=p.round_id AND s.raw_receipt_digest=p.raw_receipt_digest AND s.raw_operation_token=p.raw_operation_token
        AND s.raw_lease_token=p.raw_lease_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE grant unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_grant_update','serial_pilot_release_c_raw_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.raw_receipt_digest<>NEW.raw_receipt_digest
 OR OLD.raw_operation_token<>NEW.raw_operation_token OR OLD.raw_lease_token<>NEW.raw_lease_token
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_grant_no_delete','serial_pilot_release_c_raw_pause_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_grants
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_attempt_guard','serial_pilot_release_c_raw_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_attempts t WHERE t.rowid=NEW.rowid OR t.round_id=NEW.round_id
   OR t.grant_digest=NEW.grant_digest OR t.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a WHERE a.round_id=NEW.round_id
   AND a.pause_grant_digest=NEW.grant_digest AND a.mode=''DISPATCH'' AND NEW.pause_stamp>a.c_ready_stamp
   AND unixepoch(NEW.prepared_at)-unixepoch(NEW.pause_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',a.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',a.c_ready_status,''replacement'',''พักแก้ไฟล์'',''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',a.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',a.c_ready_stamp,''replacement'',NEW.pause_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_spend_guard','serial_pilot_release_c_raw_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_spend_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a JOIN serial_pilot_release_c_raw_pause_attempts t
   ON t.round_id=a.round_id AND t.grant_digest=a.pause_grant_digest
   WHERE a.round_id=NEW.round_id AND a.mode=''DISPATCH'' AND t.attempt_token=NEW.attempt_token
     AND t.request_digest=NEW.request_digest AND t.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE spend unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_result_guard','serial_pilot_release_c_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_result_guard
BEFORE INSERT ON serial_pilot_release_c_raw_pause_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token
   OR r.observation_grant_digest=NEW.observation_grant_digest OR r.pause_digest=NEW.pause_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a JOIN serial_pilot_release_c_raw_pause_spent s
   ON s.round_id=a.round_id AND s.raw_receipt_digest=a.raw_receipt_digest AND s.raw_operation_token=a.raw_operation_token
   AND s.raw_lease_token=a.raw_lease_token
   WHERE a.round_id=NEW.round_id AND a.mode=''OBSERVE'' AND a.pause_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.attempt_token=a.observer_attempt_token
     AND s.dispatch_approved_at>=a.raw_admitted_at AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE receipt unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_result_apply','serial_pilot_release_c_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_result_apply
AFTER INSERT ON serial_pilot_release_c_raw_pause_results
BEGIN
  UPDATE stable_workbook_claims SET notice_stamp=t.pause_stamp,notice_identity=b.origin_notice_identity,updated_at=NEW.verified_at
    FROM serial_pilot_release_c_raw_admissions a
    JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id
    JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=a.round_id AND t.attempt_token=NEW.attempt_token
    WHERE a.round_id=NEW.round_id AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id
      AND stable_workbook_claims.operation_token=a.operation_token AND stable_workbook_claims.state=''HELD''
      AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED'' AND stable_workbook_claims.updated_at=a.admitted_at
      AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
      AND stable_workbook_claims.notice_identity IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW PAUSE claim unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_raw_pause_attempt_no_update','serial_pilot_release_c_raw_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_attempt_no_delete','serial_pilot_release_c_raw_pause_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_attempts
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_spend_no_update','serial_pilot_release_c_raw_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_spends
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_spend_no_delete','serial_pilot_release_c_raw_pause_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_spends
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_result_no_update','serial_pilot_release_c_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_pause_results
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_pause_result_no_delete','serial_pilot_release_c_raw_pause_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_pause_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_pause_results
BEGIN SELECT RAISE(ABORT,''release C RAW PAUSE evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_raw_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_raw_admissions a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r
     JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=r.round_id AND a.operation_token=OLD.operation_token
     JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_after_b_adoptions origin ON origin.round_id=r.round_id
     JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_claim_token=origin.c_claim_token
       AND reserved.reserved_at=OLD.created_at
     JOIN sync_jobs j ON j.job_id=origin.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=2
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
     JOIN stable_recovery_operations o ON o.epoch_id=origin.c_epoch_id AND o.operation_token=a.operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.admitted_at AND o.verified_at IS NULL
     WHERE a.admitted_at=OLD.updated_at AND r.verified_at=NEW.updated_at AND t.pause_stamp=NEW.notice_stamp
       AND b.origin_notice_identity=NEW.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=t.raw_admitted_at AND o.verified_at IS NULL
     WHERE t.next_stage=''DETAIL'' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.raw_operation_token=OLD.operation_token
       AND t.operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.raw_pause_verified_at=OLD.updated_at
       AND t.admitted_at=NEW.updated_at AND t.raw_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C RAW claim fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_raw_proof_catalogue;
CREATE VIEW serial_pilot_release_c_raw_proof_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_raw_proof_grants','serial_pilot_release_c_raw_proof_grants',
  'CREATE TABLE serial_pilot_release_c_raw_proof_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ledger_spends(round_id),
  raw_pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_pause_results(pause_digest),
  raw_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  raw_lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  prepare_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ledger_spends(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 ('table','serial_pilot_release_c_raw_proofs','serial_pilot_release_c_raw_proofs',
  'CREATE TABLE serial_pilot_release_c_raw_proofs (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ledger_spends(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_proof_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ledger_spends(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  journal_rowid INTEGER NOT NULL CHECK(journal_rowid>0),
  preimage_digest TEXT NOT NULL CHECK(length(preimage_digest)=64 AND preimage_digest NOT GLOB ''*[^a-f0-9]*''),
  proof_digest TEXT NOT NULL UNIQUE CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_raw_proof_scope','serial_pilot_release_c_raw_proof_scope',
  'CREATE VIEW serial_pilot_release_c_raw_proof_scope AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_source_revision,p.c_source_digest,p.c_epoch_id,
  p.posting_month,p.origin_notice_identity,p.notice_style_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.proof_digest,p.preimage_digest,p.c_ready_digest,p.raw_receipt_digest,
  p.raw_pause_digest,p.raw_pause_stamp,p.raw_pause_verified_at,p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,
  p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,
  d.reservation_marker AS ledger_reservation_marker,d.marker AS ledger_marker,d.target_row AS ledger_target_row,
  d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,d.before_digest AS ledger_before_digest,d.grid_digest,
  d.payload_digest AS ledger_payload_digest,d.request_body,d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at,
  s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at,j.rowid AS ledger_journal_rowid
FROM serial_pilot_release_c_raw_ledger_hold p
JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id
  AND d.spreadsheet_id=p.spreadsheet_id AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest
  AND d.raw_sheet_id=p.raw_sheet_id AND d.raw_sheet_name=p.raw_sheet_name
  AND d.raw_operation_token=p.raw_operation_token AND d.raw_lease_token=p.raw_lease_token
JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=d.round_id AND s.prepare_token=d.prepare_token
  AND s.request_digest=d.request_digest AND s.started_at>=d.prepared_at AND s.started_at<p.raw_lease_until
JOIN serial_pilot_release_c_raw_ledger_grants writer ON writer.grant_digest=d.grant_digest AND writer.round_id=p.round_id
  AND writer.raw_receipt_digest=p.raw_receipt_digest AND writer.pause_digest=p.raw_pause_digest
  AND writer.operation_token=p.raw_operation_token AND writer.lease_token=p.raw_lease_token
  AND writer.approved_at>=p.raw_pause_verified_at AND writer.approved_at<=d.prepared_at
  AND s.started_at<writer.expires_at AND writer.expires_at<=p.raw_lease_until
  AND (writer.revoked_at IS NULL OR s.started_at<=writer.revoked_at)
JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
  AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
  AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
WHERE (writer.revoked_at IS NOT NULL OR writer.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r WHERE r.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_prepared_rows d2 WHERE d2.round_id=p.round_id
    AND d2.grant_digest=d.grant_digest AND d2.prepare_token=d.prepare_token AND d2.request_digest=d.request_digest)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes q WHERE q.round_id=p.round_id AND q.spreadsheet_id=p.spreadsheet_id
    AND q.fingerprint=p.incident_fingerprint AND q.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid NOT IN(p.journal_rowid,j.rowid)
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.marker=p.marker
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token)
    AND NOT (q.spreadsheet_id=d.spreadsheet_id AND q.sheet_id=d.raw_sheet_id AND q.marker=d.reservation_marker
      AND q.entity_id=d.c_expense_id AND q.source_version=1 AND q.operation_token=d.raw_operation_token AND q.created_at=d.prepared_at))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token AND q.marker=p.marker
      AND q.target_row=p.target_row AND q.before_rows=p.before_rows AND q.before_digest=p.before_digest AND q.payload_digest=p.payload_digest))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND NOT (q.spreadsheet_id=d.spreadsheet_id AND q.entity_id=d.c_expense_id AND q.sheet_id=d.raw_sheet_id
      AND q.sheet_name=d.raw_sheet_name AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.source_version=1
      AND q.operation_token=d.raw_operation_token AND q.marker=d.marker AND q.target_row=d.target_row AND q.before_rows=d.before_rows
      AND q.write_mode=d.write_mode AND q.before_digest=d.before_digest AND q.payload_digest=d.payload_digest AND q.created_at=d.prepared_at))
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_proof_authority','serial_pilot_release_c_raw_proof_authority',
  'CREATE VIEW serial_pilot_release_c_raw_proof_authority AS
SELECT p.*,g.grant_digest AS raw_proof_grant_digest,g.worker_version AS raw_proof_worker,g.reader_digest AS raw_proof_reader,
  g.external_fence_digest AS raw_proof_fence
FROM serial_pilot_release_c_raw_proof_scope p
JOIN serial_pilot_release_c_raw_proof_grants g ON g.round_id=p.round_id AND g.raw_pause_digest=p.raw_pause_digest
  AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND g.prepare_token=p.ledger_prepare_token AND g.dispatch_token=p.ledger_dispatch_token AND g.request_digest=p.ledger_request_digest
  AND p.ledger_started_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_raw_proof_positive','serial_pilot_release_c_raw_proof_positive',
  'CREATE VIEW serial_pilot_release_c_raw_proof_positive AS
SELECT d.round_id,d.spreadsheet_id,origin.c_job_id,d.c_expense_id,origin.c_epoch_id,origin.c_source_revision,d.c_source_digest,
  b.origin_notice_identity,b.notice_style_digest,tabs.notice_sheet_id,tabs.notice_sheet_name,tabs.daily_sheet_id,tabs.daily_sheet_name,
  d.raw_sheet_id,d.raw_sheet_name,tabs.detail_sheet_id,tabs.detail_sheet_name,day.proof_digest,day.preimage_digest,
  ready.ready_digest AS c_ready_digest,a.receipt_digest AS raw_receipt_digest,pause.pause_digest AS raw_pause_digest,
  notice.pause_stamp AS raw_pause_stamp,d.raw_operation_token,d.raw_lease_token,a.lease_until AS raw_lease_until,
  CAST(round(unixepoch(a.admitted_at,''subsec'')*1000) AS INTEGER) AS raw_pacing_admitted_ms,a.pacing_total_admissions AS raw_pacing_total_admissions,
  d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,d.reservation_marker AS ledger_reservation_marker,d.marker AS ledger_marker,
  d.target_row AS ledger_target_row,d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,d.before_digest AS ledger_before_digest,
  d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,d.request_digest AS ledger_request_digest,
  d.prepared_at AS ledger_prepared_at,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at,j.rowid AS ledger_journal_rowid,
  j.state AS ledger_state,r.proof_digest AS raw_proof_digest,r.preimage_digest AS raw_preimage_digest,r.verified_at AS raw_proof_verified_at,
  g.grant_digest AS raw_proof_grant_digest,g.worker_version AS raw_proof_worker,g.reader_digest AS raw_proof_reader,
  g.external_fence_digest AS raw_proof_fence
FROM serial_pilot_release_c_raw_proofs r
JOIN serial_pilot_release_c_raw_proof_grants g ON g.grant_digest=r.grant_digest AND g.round_id=r.round_id
  AND g.prepare_token=r.prepare_token AND g.dispatch_token=r.dispatch_token AND g.request_digest=r.request_digest
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=r.round_id AND d.prepare_token=r.prepare_token
  AND d.request_digest=r.request_digest AND d.raw_operation_token=g.raw_operation_token AND d.raw_lease_token=g.raw_lease_token
JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest AND d.prepared_at<=s.started_at AND s.started_at<=g.approved_at
JOIN serial_pilot_release_c_raw_ledger_grants writer ON writer.grant_digest=d.grant_digest AND writer.round_id=d.round_id
  AND writer.operation_token=d.raw_operation_token AND writer.lease_token=d.raw_lease_token AND writer.pause_digest=g.raw_pause_digest
  AND writer.approved_at<=d.prepared_at AND s.started_at<writer.expires_at AND (writer.revoked_at IS NULL OR s.started_at<=writer.revoked_at)
JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=d.round_id AND a.receipt_digest=writer.raw_receipt_digest
  AND a.operation_token=d.raw_operation_token AND a.lease_token=d.raw_lease_token AND writer.expires_at<=a.lease_until
JOIN serial_pilot_release_c_raw_pause_results pause ON pause.round_id=a.round_id AND pause.pause_digest=g.raw_pause_digest
  AND a.admitted_at<=pause.verified_at AND pause.verified_at<=writer.approved_at
JOIN serial_pilot_release_c_raw_pause_attempts notice ON notice.round_id=pause.round_id AND notice.attempt_token=pause.attempt_token
JOIN serial_pilot_release_c_after_b_reservations origin ON origin.round_id=d.round_id
  AND origin.c_expense_id=d.c_expense_id AND origin.c_source_digest=d.c_source_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=origin.round_id AND b.spreadsheet_id=d.spreadsheet_id
JOIN serial_pilot_release_b_writer_grants tabs ON tabs.grant_digest=b.owner_grant_digest AND tabs.round_id=b.round_id
  AND tabs.spreadsheet_id=b.spreadsheet_id AND tabs.raw_sheet_id=d.raw_sheet_id AND tabs.raw_sheet_name=d.raw_sheet_name
JOIN serial_pilot_release_c_daily_proofs day ON day.round_id=d.round_id
JOIN serial_pilot_release_c_daily_ready_results ready ON ready.round_id=day.round_id AND ready.next_stage=''EXPENSE_RAW''
  AND day.verified_at<=ready.verified_at AND ready.verified_at<=a.admitted_at
JOIN stable_projection_writes j ON j.rowid=r.journal_rowid AND j.spreadsheet_id=d.spreadsheet_id
  AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id AND j.projection=''EXPENSE_RAW''
  AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1 AND j.source_digest=d.c_source_digest
  AND j.operation_token=d.raw_operation_token AND j.state=''VERIFIED'' AND j.updated_at=r.verified_at
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=d.spreadsheet_id AND i.entity_type=''EXPENSE'' AND i.entity_id=d.c_expense_id
  AND i.projection=''EXPENSE_RAW'' AND i.sheet_id=d.raw_sheet_id AND i.sheet_name=d.raw_sheet_name AND i.source_version=1
  AND i.source_digest=d.c_source_digest AND i.preimage_width=26 AND i.preimage_digest=r.preimage_digest AND i.created_at=r.verified_at
WHERE EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.raw_sheet_id
    AND m.marker=d.reservation_marker AND m.entity_id=d.c_expense_id AND m.source_version=1
    AND m.operation_token=d.raw_operation_token AND m.created_at=d.prepared_at)
  AND EXISTS(SELECT 1 FROM continuous_ledger_write_evidence e WHERE e.spreadsheet_id=d.spreadsheet_id AND e.entity_id=d.c_expense_id
    AND e.projection=''EXPENSE_RAW'' AND e.operation_kind=''CONFIRM'' AND e.sheet_id=d.raw_sheet_id AND e.sheet_name=d.raw_sheet_name
    AND e.source_version=1 AND e.operation_token=d.raw_operation_token AND e.marker=d.marker AND e.target_row=d.target_row
    AND e.before_rows=d.before_rows AND e.write_mode=d.write_mode AND e.before_digest=d.before_digest
    AND e.payload_digest=d.payload_digest AND e.created_at=d.prepared_at)'),
 ('trigger','serial_pilot_release_c_raw_proof_grant_guard','serial_pilot_release_c_raw_proof_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_proof_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_scope p WHERE p.round_id=NEW.round_id
   AND p.raw_pause_digest=NEW.raw_pause_digest AND p.raw_operation_token=NEW.raw_operation_token AND p.raw_lease_token=NEW.raw_lease_token
   AND p.ledger_prepare_token=NEW.prepare_token AND p.ledger_dispatch_token=NEW.dispatch_token
   AND p.ledger_request_digest=NEW.request_digest AND p.ledger_started_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release C RAW proof grant unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_proof_grant_update','serial_pilot_release_c_raw_proof_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_proof_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_proof_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.raw_pause_digest<>NEW.raw_pause_digest OR OLD.raw_operation_token<>NEW.raw_operation_token OR OLD.raw_lease_token<>NEW.raw_lease_token
 OR OLD.prepare_token<>NEW.prepare_token OR OLD.dispatch_token<>NEW.dispatch_token OR OLD.request_digest<>NEW.request_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C RAW proof grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_proof_grant_no_delete','serial_pilot_release_c_raw_proof_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_proof_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_proof_grants
BEGIN SELECT RAISE(ABORT,''release C RAW proof grant retained''); END'),
 ('trigger','serial_pilot_release_c_raw_proof_guard','serial_pilot_release_c_raw_proofs',
  'CREATE TRIGGER serial_pilot_release_c_raw_proof_guard
BEFORE INSERT ON serial_pilot_release_c_raw_proofs
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.grant_digest=NEW.grant_digest OR r.prepare_token=NEW.prepare_token OR r.dispatch_token=NEW.dispatch_token OR r.proof_digest=NEW.proof_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_authority p WHERE p.round_id=NEW.round_id
   AND p.raw_proof_grant_digest=NEW.grant_digest AND p.ledger_prepare_token=NEW.prepare_token
   AND p.ledger_dispatch_token=NEW.dispatch_token AND p.ledger_request_digest=NEW.request_digest AND p.ledger_journal_rowid=NEW.journal_rowid)
BEGIN SELECT RAISE(ABORT,''release C RAW proof unverified''); END'),
 ('trigger','serial_pilot_release_c_raw_proof_apply','serial_pilot_release_c_raw_proofs',
  'CREATE TRIGGER serial_pilot_release_c_raw_proof_apply
AFTER INSERT ON serial_pilot_release_c_raw_proofs
BEGIN
  UPDATE stable_projection_writes SET state=''VERIFIED'',updated_at=NEW.verified_at
    FROM serial_pilot_release_c_raw_ledger_preparations d WHERE d.round_id=NEW.round_id AND d.prepare_token=NEW.prepare_token
      AND stable_projection_writes.rowid=NEW.journal_rowid AND stable_projection_writes.spreadsheet_id=d.spreadsheet_id
      AND stable_projection_writes.entity_type=''EXPENSE'' AND stable_projection_writes.entity_id=d.c_expense_id
      AND stable_projection_writes.projection=''EXPENSE_RAW'' AND stable_projection_writes.sheet_id=d.raw_sheet_id
      AND stable_projection_writes.sheet_name=d.raw_sheet_name AND stable_projection_writes.source_version=1
      AND stable_projection_writes.source_digest=d.c_source_digest AND stable_projection_writes.operation_token=d.raw_operation_token
      AND stable_projection_writes.state=''IN_FLIGHT'' AND stable_projection_writes.updated_at=d.prepared_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW journal proof unapplied'') END;
  INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,preimage_width,preimage_digest,created_at)
    SELECT d.spreadsheet_id,''EXPENSE'',d.c_expense_id,''EXPENSE_RAW'',d.raw_sheet_id,d.raw_sheet_name,1,d.c_source_digest,26,
      NEW.preimage_digest,NEW.verified_at FROM serial_pilot_release_c_raw_ledger_preparations d WHERE d.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C RAW preimage proof unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_raw_proof_no_update','serial_pilot_release_c_raw_proofs',
  'CREATE TRIGGER serial_pilot_release_c_raw_proof_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_proofs
BEGIN SELECT RAISE(ABORT,''release C RAW proof immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_proof_no_delete','serial_pilot_release_c_raw_proofs',
  'CREATE TRIGGER serial_pilot_release_c_raw_proof_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_proofs
BEGIN SELECT RAISE(ABORT,''release C RAW proof immutable''); END'),
 ('trigger','serial_pilot_release_c_raw_proof_preimage_fence','stable_expense_projection_preimages',
  'CREATE TRIGGER serial_pilot_release_c_raw_proof_preimage_fence
BEFORE INSERT ON stable_expense_projection_preimages
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_preparations d
  WHERE (NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW'')
    OR EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.rowid=NEW.rowid AND i.spreadsheet_id=d.spreadsheet_id
      AND i.entity_type=''EXPENSE'' AND i.entity_id=d.c_expense_id AND i.projection=''EXPENSE_RAW''))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r
   JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=r.round_id AND d.prepare_token=r.prepare_token
   JOIN stable_projection_writes j ON j.rowid=r.journal_rowid AND j.state=''VERIFIED'' AND j.updated_at=r.verified_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.c_expense_id AND NEW.projection=''EXPENSE_RAW''
     AND NEW.sheet_id=d.raw_sheet_id AND NEW.sheet_name=d.raw_sheet_name AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest
     AND NEW.preimage_width=26 AND NEW.preimage_digest=r.preimage_digest AND NEW.created_at=r.verified_at)
BEGIN SELECT RAISE(ABORT,''release C RAW preimage fenced''); END'),
 ('trigger','serial_pilot_release_c_raw_ledger_journal_update','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_raw_ledger_journal_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM stable_projection_writes j JOIN serial_pilot_release_c_raw_ledger_preparations d
  ON d.spreadsheet_id=j.spreadsheet_id AND d.c_expense_id=j.entity_id AND d.raw_operation_token=j.operation_token
  WHERE j.rowid IN(OLD.rowid,NEW.rowid) AND j.entity_type=''EXPENSE'' AND j.projection=''EXPENSE_RAW'')
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r
     JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=r.round_id AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.c_expense_id AND OLD.projection=''EXPENSE_RAW'' AND OLD.sheet_id=d.raw_sheet_id AND OLD.sheet_name=d.raw_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.raw_operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
BEGIN SELECT RAISE(ABORT,''release C RAW journal retained''); END'),
 ('trigger','serial_pilot_release_c_daily_projection_update','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_daily_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations a
  WHERE a.c_claim_token IN (OLD.operation_token,NEW.operation_token)
    OR (OLD.entity_type=''EXPENSE'' AND (OLD.entity_id=a.c_expense_id OR substr(OLD.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))
    OR (NEW.entity_type=''EXPENSE'' AND (NEW.entity_id=a.c_expense_id OR substr(NEW.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')))
 AND NOT (NEW.rowid=OLD.rowid AND OLD.entity_type=''EXPENSE'' AND OLD.projection=''DAILY'' AND OLD.source_version=1
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proofs q
     JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=q.round_id AND s.dispatch_token=q.dispatch_token AND s.request_digest=q.request_digest
     JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=s.round_id AND d.prepare_token=s.prepare_token
       AND d.request_digest=s.request_digest AND d.prepared_at=OLD.updated_at AND d.c_source_digest=OLD.source_digest
     JOIN serial_pilot_release_c_after_b_reservations a ON a.round_id=d.round_id AND a.c_claim_token=d.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
       AND b.daily_sheet_id=OLD.sheet_id
     WHERE q.journal_rowid=OLD.rowid AND q.verified_at=NEW.updated_at
       AND a.c_expense_id=OLD.entity_id AND a.c_claim_token=OLD.operation_token
       AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=OLD.spreadsheet_id
         AND i.entity_type=OLD.entity_type AND i.entity_id=OLD.entity_id AND i.projection=OLD.projection)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r
     JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=r.round_id AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.c_expense_id AND OLD.projection=''EXPENSE_RAW'' AND OLD.sheet_id=d.raw_sheet_id AND OLD.sheet_name=d.raw_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.raw_operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_proofs r
     JOIN serial_pilot_release_c_detail_ledger_preparations d ON d.operation_token=r.operation_token AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_detail_ledger_spends s ON s.operation_token=d.operation_token AND s.prepare_token=d.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.entity_id AND OLD.projection=''DETAIL'' AND OLD.sheet_id=d.detail_sheet_id AND OLD.sheet_name=d.detail_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_proofs r
     JOIN serial_pilot_release_c_detail_recurring_ledger_preparations d ON d.operation_token=r.operation_token AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_detail_recurring_ledger_spends s ON s.operation_token=d.operation_token AND s.prepare_token=d.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.entity_id AND OLD.projection=''DETAIL'' AND OLD.sheet_id=d.detail_sheet_id AND OLD.sheet_name=d.detail_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
BEGIN SELECT RAISE(ABORT,''release C projection journal fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_raw_ready_integrity;
INSERT INTO serial_pilot_release_c_detail_ledger_catalogue(revision,kind,name,subject,ddl) VALUES
 (1221,'table','serial_pilot_release_c_raw_ready_grants','serial_pilot_release_c_raw_ready_grants',
  'CREATE TABLE serial_pilot_release_c_raw_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_proofs(round_id),
  proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_proofs(proof_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_raw_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 (1221,'table','serial_pilot_release_c_raw_ready_attempts','serial_pilot_release_c_raw_ready_attempts',
  'CREATE TABLE serial_pilot_release_c_raw_ready_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_proofs(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN (''พร้อมแก้ไข'',''พร้อมแก้ไข • มีรายการรอตรวจ'')),
  ready_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 (1221,'table','serial_pilot_release_c_raw_ready_spends','serial_pilot_release_c_raw_ready_spends',
  'CREATE TABLE serial_pilot_release_c_raw_ready_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ready_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 (1221,'table','serial_pilot_release_c_raw_ready_results','serial_pilot_release_c_raw_ready_results',
  'CREATE TABLE serial_pilot_release_c_raw_ready_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ready_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_raw_ready_grants(grant_digest),
  ready_digest TEXT NOT NULL UNIQUE CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB ''*[^a-f0-9]*''),
  next_stage TEXT NOT NULL CHECK(next_stage=''DETAIL''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 (1221,'view','serial_pilot_release_c_raw_ready_hold','serial_pilot_release_c_raw_ready_hold',
  'CREATE VIEW serial_pilot_release_c_raw_ready_hold AS
SELECT h.round_id,h.spreadsheet_id,h.c_job_id,h.c_expense_id,h.c_trace_id,h.c_epoch_id,h.c_source_revision,h.c_source_digest,
  h.incident_fingerprint,h.posting_month,h.notice_sheet_id,h.notice_sheet_name,h.daily_sheet_id,h.daily_sheet_name,
  h.raw_sheet_id,h.raw_sheet_name,h.detail_sheet_id,h.detail_sheet_name,h.origin_notice_identity,h.notice_style_digest,
  h.raw_receipt_digest,h.raw_pause_digest,h.raw_pause_stamp,h.raw_operation_token,h.raw_lease_token,h.raw_lease_until,
  h.raw_pacing_admitted_ms,h.raw_pacing_total_admissions,p.raw_proof_digest,p.raw_preimage_digest,p.raw_proof_verified_at,
  p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,p.ledger_journal_rowid,p.preimage_digest,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
    THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_c_raw_ledger_hold h
JOIN serial_pilot_release_c_raw_proof_positive p ON p.round_id=h.round_id AND p.spreadsheet_id=h.spreadsheet_id
  AND p.c_job_id=h.c_job_id AND p.c_epoch_id=h.c_epoch_id AND p.c_expense_id=h.c_expense_id AND p.c_source_revision=h.c_source_revision
  AND p.c_source_digest=h.c_source_digest AND p.proof_digest=h.proof_digest AND p.preimage_digest=h.preimage_digest
  AND p.raw_receipt_digest=h.raw_receipt_digest AND p.raw_pause_digest=h.raw_pause_digest AND p.raw_pause_stamp=h.raw_pause_stamp
  AND p.raw_operation_token=h.raw_operation_token AND p.raw_lease_token=h.raw_lease_token AND p.raw_lease_until=h.raw_lease_until
  AND p.raw_pacing_admitted_ms=h.raw_pacing_admitted_ms AND p.raw_pacing_total_admissions=h.raw_pacing_total_admissions
  AND p.origin_notice_identity=h.origin_notice_identity AND p.notice_style_digest=h.notice_style_digest
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes q WHERE q.round_id=h.round_id AND q.spreadsheet_id=h.spreadsheet_id
    AND q.fingerprint=h.incident_fingerprint AND q.source_revision=h.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=h.round_id AND m.ordinal=1 AND m.job_id=h.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=h.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=h.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=h.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=h.notice_sheet_id AND w.legacy_sheet_name=h.notice_sheet_name
    AND w.continuous_sheet_id=h.daily_sheet_id AND w.continuous_sheet_name=h.daily_sheet_name
    AND w.raw_sheet_id=h.raw_sheet_id AND w.raw_sheet_name=h.raw_sheet_name
    AND w.detail_sheet_id=h.detail_sheet_id AND w.detail_sheet_name=h.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=h.c_expense_id AND q.spreadsheet_id=h.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=h.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=h.c_epoch_id
    AND o.operation_token NOT IN(h.c_claim_token,h.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>h.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=h.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||h.c_expense_id||'':1'',''EXPENSE:''||h.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid NOT IN(h.journal_rowid,p.ledger_journal_rowid)
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=h.c_expense_id OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR q.entity_id=h.c_expense_id
      OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=h.c_expense_id OR substr(q.entity_key,1,length(h.c_expense_id)+1)=h.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=h.c_expense_id OR q.epoch_id=h.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=h.c_expense_id
    OR (q.spreadsheet_id=h.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=h.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3'),
 (1221,'view','serial_pilot_release_c_raw_ready_authority','serial_pilot_release_c_raw_ready_authority',
  'CREATE VIEW serial_pilot_release_c_raw_ready_authority AS
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_raw_ready_hold p
JOIN serial_pilot_release_c_raw_ready_grants g ON g.round_id=p.round_id AND g.proof_digest=p.raw_proof_digest
  AND g.operation_token=p.raw_operation_token AND g.lease_token=p.raw_lease_token AND p.raw_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR g.expires_at<=p.raw_lease_until)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results r WHERE r.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 (1221,'view','serial_pilot_release_c_raw_ready_spent','serial_pilot_release_c_raw_ready_spent',
  'CREATE VIEW serial_pilot_release_c_raw_ready_spent AS
SELECT t.round_id,t.attempt_token,t.ready_status,t.ready_stamp,t.request_body,t.request_digest,t.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.proof_digest,g.operation_token,g.lease_token,g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_raw_ready_attempts t
JOIN serial_pilot_release_c_raw_ready_spends s ON s.round_id=t.round_id AND s.attempt_token=t.attempt_token
  AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at
JOIN serial_pilot_release_c_raw_ready_grants g ON g.grant_digest=t.grant_digest AND g.round_id=t.round_id AND g.mode=''DISPATCH''
  AND g.approved_at<=t.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 (1221,'view','serial_pilot_release_c_raw_ready_positive','serial_pilot_release_c_raw_ready_positive',
  'CREATE VIEW serial_pilot_release_c_raw_ready_positive AS
SELECT p.*,r.ready_digest AS raw_ready_digest,r.verified_at AS raw_ready_verified_at,r.next_stage AS raw_ready_next_stage,
  s.attempt_token AS raw_ready_attempt_token,s.dispatch_token AS raw_ready_dispatch_token,s.ready_status AS raw_ready_status,
  s.ready_stamp AS raw_ready_stamp,s.request_body AS raw_ready_request_body,s.request_digest AS raw_ready_request_digest,
  s.dispatch_grant_digest AS raw_ready_dispatch_grant_digest,s.dispatch_fence AS raw_ready_dispatch_fence,
  g.grant_digest AS raw_ready_observer_grant_digest,g.external_fence_digest AS raw_ready_observer_fence,
  origin.incident_fingerprint
FROM serial_pilot_release_c_raw_ready_results r
JOIN serial_pilot_release_c_raw_ready_spent s ON s.round_id=r.round_id AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_raw_proof_positive p ON p.round_id=r.round_id AND p.raw_proof_digest=s.proof_digest
  AND p.raw_operation_token=s.operation_token AND p.raw_lease_token=s.lease_token
  AND p.raw_proof_verified_at<=s.prepared_at AND s.dispatch_expires_at<=p.raw_lease_until
JOIN serial_pilot_release_b_reservations origin ON origin.round_id=p.round_id AND origin.spreadsheet_id=p.spreadsheet_id
JOIN serial_pilot_release_c_raw_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.round_id=r.round_id AND g.mode=''OBSERVE''
  AND g.observer_attempt_token=s.attempt_token AND g.grant_digest<>s.dispatch_grant_digest AND g.proof_digest=s.proof_digest
  AND g.operation_token=s.operation_token AND g.lease_token=s.lease_token AND s.started_at<=g.approved_at
  AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 (1221,'view','serial_pilot_release_c_raw_ready_cursor','serial_pilot_release_c_raw_ready_cursor',
  'CREATE VIEW serial_pilot_release_c_raw_ready_cursor AS
SELECT p.*
FROM serial_pilot_release_c_raw_ready_positive p
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_hold h WHERE h.round_id=p.round_id AND h.spreadsheet_id=p.spreadsheet_id
  AND h.raw_proof_digest=p.raw_proof_digest AND h.raw_operation_token=p.raw_operation_token AND h.raw_lease_token=p.raw_lease_token
  AND h.raw_pause_stamp=p.raw_pause_stamp AND h.raw_pacing_admitted_ms=p.raw_pacing_admitted_ms
  AND h.raw_pacing_total_admissions=p.raw_pacing_total_admissions)'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_grant_guard','serial_pilot_release_c_raw_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_hold p WHERE p.round_id=NEW.round_id AND p.raw_proof_digest=NEW.proof_digest
   AND p.raw_operation_token=NEW.operation_token AND p.raw_lease_token=NEW.lease_token AND p.raw_proof_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results WHERE round_id=p.round_id)
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.raw_lease_until
       AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_attempts WHERE round_id=p.round_id))
     OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_spent s
       WHERE s.round_id=p.round_id AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
         AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release C RAW READY grant unverified''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_grant_update','serial_pilot_release_c_raw_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.proof_digest<>NEW.proof_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C RAW READY grant retained''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_grant_no_delete','serial_pilot_release_c_raw_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_grants
BEGIN SELECT RAISE(ABORT,''release C RAW READY grant retained''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_attempt_guard','serial_pilot_release_c_raw_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_attempts a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority p WHERE p.round_id=NEW.round_id
   AND p.ready_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.raw_pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.raw_pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C RAW READY attempt unverified''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_spend_guard','serial_pilot_release_c_raw_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority p
   JOIN serial_pilot_release_c_raw_ready_attempts a ON a.round_id=p.round_id AND a.grant_digest=p.ready_grant_digest
     AND a.ready_status=p.next_ready_status
   WHERE p.round_id=NEW.round_id AND p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C RAW READY spend unverified''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_result_guard','serial_pilot_release_c_raw_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_result_guard
BEFORE INSERT ON serial_pilot_release_c_raw_ready_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.ready_digest=NEW.ready_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority p
   JOIN serial_pilot_release_c_raw_ready_spent s ON s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token
     AND s.proof_digest=p.raw_proof_digest AND s.operation_token=p.raw_operation_token AND s.lease_token=p.raw_lease_token
     AND s.ready_status=p.next_ready_status AND s.prepared_at>=p.raw_proof_verified_at
   WHERE p.round_id=NEW.round_id AND p.mode=''OBSERVE'' AND p.ready_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C RAW READY result unverified''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_attempt_no_update','serial_pilot_release_c_raw_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_attempt_no_delete','serial_pilot_release_c_raw_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_spend_no_update','serial_pilot_release_c_raw_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_spends
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_spend_no_delete','serial_pilot_release_c_raw_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_spends
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_result_no_update','serial_pilot_release_c_raw_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_raw_ready_results
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END'),
 (1221,'trigger','serial_pilot_release_c_raw_ready_result_no_delete','serial_pilot_release_c_raw_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_raw_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_raw_ready_results
BEGIN SELECT RAISE(ABORT,''release C RAW READY evidence retained''); END');

CREATE VIEW serial_pilot_release_c_raw_ready_integrity AS
SELECT verified FROM serial_pilot_release_c_raw_proof_integrity
WHERE (SELECT COUNT(*) FROM serial_pilot_release_c_detail_ledger_catalogue WHERE revision=1221)=21
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_catalogue e WHERE e.revision=1221 AND NOT EXISTS(
    SELECT 1 FROM sqlite_schema actual
    WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_integration_schema_1 AS
WITH expected(type,name,tbl_name,sql) AS (VALUES
 ('trigger','serial_pilot_release_c_park_bridge_apply','serial_pilot_release_c_park_bridges','CREATE TRIGGER serial_pilot_release_c_park_bridge_apply
AFTER INSERT ON serial_pilot_release_c_park_bridges
BEGIN
  INSERT INTO serial_pilot_release_c_after_b_grants
    (grant_digest,round_id,b_close_token,b_close_digest,park_bridge_digest,c_job_id,c_expense_id,c_trace_id,c_updated_at,
      c_source_revision,c_source_digest,worker_version,reader_digest,external_fence_digest,approved_at,expires_at)
  SELECT p.grant_digest,p.round_id,NULL,NULL,p.receipt_digest,p.c_job_id,p.c_expense_id,p.c_trace_id,p.adopted_at,
    p.c_source_revision,p.c_source_digest,p.worker_version,p.reader_digest,p.external_fence_digest,g.approved_at,g.expires_at
  FROM serial_pilot_release_c_park_bridge_receipts p JOIN serial_pilot_release_c_park_bridge_grants g ON g.grant_digest=p.grant_digest
  WHERE p.round_id=NEW.round_id AND p.receipt_token=NEW.receipt_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C parked origin grant unapplied'') END;

  INSERT INTO serial_pilot_release_c_after_b_reservations
    (round_id,grant_digest,b_close_token,b_close_digest,park_bridge_digest,c_job_id,c_expense_id,c_claim_token,c_epoch_id,
      c_source_revision,c_source_digest,provider_digest,receipt_digest,reserved_at)
  SELECT p.round_id,p.grant_digest,NULL,NULL,p.receipt_digest,p.c_job_id,p.c_expense_id,p.c_claim_token,p.c_epoch_id,
    p.c_source_revision,p.c_source_digest,p.park_proof_digest,p.receipt_digest,p.parked_at
  FROM serial_pilot_release_c_park_bridge_receipts p WHERE p.round_id=NEW.round_id AND p.receipt_token=NEW.receipt_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C parked origin reservation unapplied'') END;

  INSERT INTO serial_pilot_release_c_after_b_adoption_grants
    (grant_digest,round_id,c_job_id,c_claim_token,c_epoch_id,reservation_digest,pause_digest,park_bridge_digest,c_source_revision,
      c_source_digest,worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
  SELECT p.grant_digest,p.round_id,p.c_job_id,p.c_claim_token,p.c_epoch_id,p.receipt_digest,NULL,p.receipt_digest,p.c_source_revision,
    p.c_source_digest,p.worker_version,native.writer_digest,p.external_fence_digest,g.approved_at,g.expires_at
  FROM serial_pilot_release_c_park_bridge_receipts p JOIN serial_pilot_release_c_park_bridge_grants g ON g.grant_digest=p.grant_digest
  JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
  WHERE p.round_id=NEW.round_id AND p.receipt_token=NEW.receipt_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C parked origin adoption grant unapplied'') END;

  INSERT INTO serial_pilot_release_c_after_b_adoptions
    (round_id,grant_digest,c_job_id,c_claim_token,c_epoch_id,pause_digest,park_bridge_digest,lease_token,adopted_at,lease_until,
      pacing_admitted_ms,pacing_total_admissions,adoption_digest)
  SELECT p.round_id,p.grant_digest,p.c_job_id,p.c_claim_token,p.c_epoch_id,NULL,p.receipt_digest,p.lease_token,p.adopted_at,p.lease_until,
    p.pacing_admitted_ms,p.pacing_total_admissions,p.receipt_digest
  FROM serial_pilot_release_c_park_bridge_receipts p WHERE p.round_id=NEW.round_id AND p.receipt_token=NEW.receipt_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C parked origin adoption unapplied'') END;
END'),
 ('view','serial_pilot_release_c_execution_origin_seed','serial_pilot_release_c_execution_origin_seed','CREATE VIEW serial_pilot_release_c_execution_origin_seed AS
SELECT a.*,p.spreadsheet_id,p.receipt_digest,p.c_source_revision,p.c_source_digest,p.c_expense_id,p.c_trace_id,
  p.incident_fingerprint,p.job_id AS b_job_id,p.close_token,p.close_digest,p.posting_month,
  p.c_pause_stamp,p.c_pause_attempt_token,p.c_pause_request_digest,p.c_pause_dispatch_token,p.origin_notice_identity,p.notice_style_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,g.worker_version,g.writer_digest,g.external_fence_digest,g.expires_at,g.revoked_at
FROM serial_pilot_release_c_pause_positive p
JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=p.round_id AND a.c_job_id=p.c_job_id
  AND a.c_claim_token=p.c_claim_token AND a.c_epoch_id=p.c_epoch_id AND a.pause_digest=p.c_pause_digest
JOIN serial_pilot_release_c_after_b_adoption_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id AND g.c_job_id=p.c_job_id
  AND g.c_claim_token=p.c_claim_token AND g.c_epoch_id=p.c_epoch_id AND g.reservation_digest=p.receipt_digest
  AND g.pause_digest=p.c_pause_digest AND g.c_source_revision=p.c_source_revision AND g.c_source_digest=p.c_source_digest
  AND p.c_pause_verified_at<=g.approved_at AND g.approved_at<=a.adopted_at AND a.adopted_at<g.expires_at
  AND (g.revoked_at IS NULL OR a.adopted_at<=g.revoked_at)
UNION ALL
SELECT a.round_id,a.grant_digest,a.c_job_id,a.c_claim_token,a.c_epoch_id,a.park_bridge_digest AS pause_digest,
  a.park_bridge_digest,a.lease_token,a.adopted_at,a.lease_until,a.pacing_admitted_ms,a.pacing_total_admissions,a.adoption_digest,
  p.spreadsheet_id,p.receipt_digest,p.c_source_revision,p.c_source_digest,p.c_expense_id,p.c_trace_id,p.incident_fingerprint,p.b_job_id,
  NULL AS close_token,NULL AS close_digest,p.posting_month,p.origin_notice_stamp AS c_pause_stamp,
  NULL AS c_pause_attempt_token,NULL AS c_pause_request_digest,NULL AS c_pause_dispatch_token,p.origin_notice_identity,
  p.pause_style_digest AS notice_style_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,g.worker_version,g.writer_digest,g.external_fence_digest,
  g.expires_at,g.revoked_at
FROM serial_pilot_release_c_park_bridge_receipts p
JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=p.round_id AND r.park_bridge_digest=p.receipt_digest
  AND r.grant_digest=p.grant_digest AND r.c_job_id=p.c_job_id AND r.c_expense_id=p.c_expense_id
  AND r.c_claim_token=p.c_claim_token AND r.c_epoch_id=p.c_epoch_id AND r.c_source_revision=p.c_source_revision
  AND r.c_source_digest=p.c_source_digest AND r.receipt_digest=p.receipt_digest AND r.reserved_at=p.parked_at
JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=p.round_id AND a.park_bridge_digest=p.receipt_digest
  AND a.grant_digest=p.grant_digest AND a.c_job_id=p.c_job_id AND a.c_claim_token=p.c_claim_token AND a.c_epoch_id=p.c_epoch_id
  AND a.lease_token=p.lease_token AND a.adopted_at=p.adopted_at AND a.lease_until=p.lease_until AND a.adoption_digest=p.receipt_digest
  AND a.pacing_admitted_ms=p.pacing_admitted_ms AND a.pacing_total_admissions=p.pacing_total_admissions
JOIN serial_pilot_release_c_after_b_adoption_grants g ON g.grant_digest=a.grant_digest AND g.round_id=a.round_id
  AND g.park_bridge_digest=a.park_bridge_digest AND g.reservation_digest=r.receipt_digest AND g.c_job_id=a.c_job_id
  AND g.c_claim_token=a.c_claim_token AND g.c_epoch_id=a.c_epoch_id AND g.c_source_revision=r.c_source_revision AND g.c_source_digest=r.c_source_digest
  AND g.worker_version=p.worker_version AND g.external_fence_digest=p.external_fence_digest'),
 ('table','serial_pilot_release_c_execution_origins','serial_pilot_release_c_execution_origins','CREATE TABLE serial_pilot_release_c_execution_origins (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_after_b_adoptions(round_id),
  c_job_id TEXT NOT NULL UNIQUE,
  lineage TEXT NOT NULL CHECK(json_valid(lineage) AND json_type(lineage)=''object'' AND length(lineage)<=12000),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT'),
 ('view','serial_pilot_release_c_execution_origin_snapshot','serial_pilot_release_c_execution_origin_snapshot','CREATE VIEW serial_pilot_release_c_execution_origin_snapshot AS
SELECT record.round_id,record.c_job_id,json_object(
  ''round_id'',record.round_id,
  ''grant_digest'',record.grant_digest,
  ''c_job_id'',record.c_job_id,
  ''c_claim_token'',record.c_claim_token,
  ''c_epoch_id'',record.c_epoch_id,
  ''pause_digest'',record.pause_digest,
  ''park_bridge_digest'',record.park_bridge_digest,
  ''lease_token'',record.lease_token,
  ''adopted_at'',record.adopted_at,
  ''lease_until'',record.lease_until,
  ''pacing_admitted_ms'',record.pacing_admitted_ms,
  ''pacing_total_admissions'',record.pacing_total_admissions,
  ''adoption_digest'',record.adoption_digest,
  ''spreadsheet_id'',record.spreadsheet_id,
  ''receipt_digest'',record.receipt_digest,
  ''c_source_revision'',record.c_source_revision,
  ''c_source_digest'',record.c_source_digest,
  ''c_expense_id'',record.c_expense_id,
  ''c_trace_id'',record.c_trace_id,
  ''incident_fingerprint'',record.incident_fingerprint,
  ''b_job_id'',record.b_job_id,
  ''close_token'',record.close_token,
  ''close_digest'',record.close_digest,
  ''posting_month'',record.posting_month,
  ''c_pause_stamp'',record.c_pause_stamp,
  ''c_pause_attempt_token'',record.c_pause_attempt_token,
  ''c_pause_request_digest'',record.c_pause_request_digest,
  ''c_pause_dispatch_token'',record.c_pause_dispatch_token,
  ''origin_notice_identity'',record.origin_notice_identity,
  ''notice_style_digest'',record.notice_style_digest,
  ''notice_sheet_id'',record.notice_sheet_id,
  ''notice_sheet_name'',record.notice_sheet_name,
  ''daily_sheet_id'',record.daily_sheet_id,
  ''daily_sheet_name'',record.daily_sheet_name,
  ''raw_sheet_id'',record.raw_sheet_id,
  ''raw_sheet_name'',record.raw_sheet_name,
  ''detail_sheet_id'',record.detail_sheet_id,
  ''detail_sheet_name'',record.detail_sheet_name,
  ''worker_version'',record.worker_version,
  ''writer_digest'',record.writer_digest,
  ''external_fence_digest'',record.external_fence_digest,
  ''expires_at'',record.expires_at,
  ''revoked_at'',record.revoked_at
) AS lineage
FROM serial_pilot_release_c_execution_origin_seed record'),
 ('trigger','serial_pilot_release_c_execution_origin_capture','serial_pilot_release_c_after_b_adoptions','CREATE TRIGGER serial_pilot_release_c_execution_origin_capture
AFTER INSERT ON serial_pilot_release_c_after_b_adoptions
BEGIN
 INSERT INTO serial_pilot_release_c_execution_origins(round_id,c_job_id,lineage)
 SELECT round_id,c_job_id,lineage FROM serial_pilot_release_c_execution_origin_snapshot WHERE round_id=NEW.round_id AND c_job_id=NEW.c_job_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C execution origin unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_execution_origin_insert','serial_pilot_release_c_execution_origins','CREATE TRIGGER serial_pilot_release_c_execution_origin_insert
BEFORE INSERT ON serial_pilot_release_c_execution_origins
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origins p WHERE p.rowid=NEW.rowid OR p.round_id=NEW.round_id OR p.c_job_id=NEW.c_job_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origin_snapshot canonical WHERE canonical.round_id=NEW.round_id
   AND canonical.c_job_id=NEW.c_job_id AND canonical.lineage=NEW.lineage)
BEGIN SELECT RAISE(ABORT,''release C execution origin unverified''); END'),
 ('trigger','serial_pilot_release_c_execution_origin_no_update','serial_pilot_release_c_execution_origins','CREATE TRIGGER serial_pilot_release_c_execution_origin_no_update
BEFORE UPDATE ON serial_pilot_release_c_execution_origins
BEGIN SELECT RAISE(ABORT,''release C execution origin immutable''); END'),
 ('trigger','serial_pilot_release_c_execution_origin_no_delete','serial_pilot_release_c_execution_origins','CREATE TRIGGER serial_pilot_release_c_execution_origin_no_delete
BEFORE DELETE ON serial_pilot_release_c_execution_origins
BEGIN SELECT RAISE(ABORT,''release C execution origin retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_apply','serial_pilot_release_c_after_b_reservations','CREATE TRIGGER serial_pilot_release_c_after_b_apply
AFTER INSERT ON serial_pilot_release_c_after_b_reservations
WHEN NEW.park_bridge_digest IS NULL
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
    THEN RAISE(ABORT,''release C completed-B schema unverified'') END;
  INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,created_at,updated_at)
    SELECT spreadsheet_id,NEW.c_claim_token,''HELD'',''SERIAL_PILOT_ADOPTED'',NEW.reserved_at,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C completed-B claim unapplied'') END;
  INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,''ARMED'',''EXPENSE'',NEW.c_expense_id,1,NEW.reserved_at,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C completed-B epoch unapplied'') END;
  INSERT INTO continuous_normal_recovery_admissions(epoch_id,spreadsheet_id,expense_id,source_version,created_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,NEW.c_expense_id,1,NEW.reserved_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C completed-B admission unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_apply','serial_pilot_release_c_after_b_adoptions','CREATE TRIGGER serial_pilot_release_c_after_b_adoption_apply
AFTER INSERT ON serial_pilot_release_c_after_b_adoptions
WHEN NEW.park_bridge_digest IS NULL
BEGIN
  UPDATE sync_jobs SET status=''PROCESSING'',attempt_count=1,last_error=NULL,updated_at=NEW.adopted_at,
    next_attempt_at=NULL,lease_token=NEW.lease_token,lease_until=NEW.lease_until
    WHERE job_id=NEW.c_job_id AND status=''PENDING'' AND attempt_count=0 AND lease_token IS NULL AND lease_until IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release completed-B C adoption lease unapplied'') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    VALUES(NEW.c_claim_token,NEW.c_epoch_id,''ADMITTED'',NEW.adopted_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release completed-B C adoption operation unapplied'') END;
  UPDATE stable_workbook_claims SET notice_stamp=original.pause_stamp,notice_identity=b.origin_notice_identity,updated_at=NEW.adopted_at
    FROM serial_pilot_release_c_pause_results result JOIN serial_pilot_release_c_pause_attempts original
      ON original.c_claim_token=result.c_claim_token AND original.attempt_token=result.attempt_token
    JOIN serial_pilot_release_b_reservations b ON b.round_id=result.round_id
    WHERE result.c_claim_token=NEW.c_claim_token AND result.observation_digest=NEW.pause_digest
      AND stable_workbook_claims.spreadsheet_id=b.spreadsheet_id AND stable_workbook_claims.operation_token=NEW.c_claim_token
      AND stable_workbook_claims.state=''HELD'' AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED''
      AND stable_workbook_claims.notice_stamp IS NULL AND stable_workbook_claims.notice_identity IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release completed-B C adoption notice unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_after_b_grant_guard','serial_pilot_release_c_after_b_grants','CREATE TRIGGER serial_pilot_release_c_after_b_grant_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_grants
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR ((g.round_id=NEW.round_id OR g.c_job_id=NEW.c_job_id) AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_scope p WHERE p.round_id=NEW.round_id AND p.close_token=NEW.b_close_token
   AND p.close_digest=NEW.b_close_digest AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id
   AND p.c_trace_id=NEW.c_trace_id AND p.c_updated_at=NEW.c_updated_at AND p.source_revision=NEW.c_source_revision AND p.closed_at<=NEW.approved_at)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.grant_digest=NEW.grant_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id AND p.c_trace_id=NEW.c_trace_id AND p.adopted_at=NEW.c_updated_at
  AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
  AND p.worker_version=NEW.worker_version AND p.reader_digest=NEW.reader_digest AND p.external_fence_digest=NEW.external_fence_digest
  AND source.approved_at=NEW.approved_at AND source.expires_at=NEW.expires_at AND NEW.revoked_at IS NULL
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,''release C completed-B grant unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_guard','serial_pilot_release_c_after_b_reservations','CREATE TRIGGER serial_pilot_release_c_after_b_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_reservations
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.reserved_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id OR r.grant_digest=NEW.grant_digest
   OR r.b_close_token=NEW.b_close_token OR r.b_close_digest=NEW.b_close_digest OR r.c_job_id=NEW.c_job_id OR r.c_expense_id=NEW.c_expense_id
   OR r.c_claim_token=NEW.c_claim_token OR r.c_epoch_id=NEW.c_epoch_id OR r.receipt_digest=NEW.receipt_digest)
 OR EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=NEW.c_epoch_id)
 OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=NEW.c_claim_token)
 OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=NEW.c_claim_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_authority p WHERE p.round_id=NEW.round_id AND p.close_token=NEW.b_close_token
   AND p.close_digest=NEW.b_close_digest AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id
   AND p.successor_grant_digest=NEW.grant_digest AND p.source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
   AND p.provider_digest=NEW.provider_digest AND NEW.c_claim_token NOT IN (p.operation_token,p.admission_token,p.lease_token,p.close_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs p JOIN serial_pilot_release_b_final_closes c ON c.operation_token=p.operation_token
   JOIN serial_pilot_release_b_final_proof_manifests m ON m.round_id=p.round_id AND m.operation_token=p.operation_token
     AND m.projection_manifest=p.projection_manifest
   WHERE c.round_id=NEW.round_id AND c.close_token=NEW.b_close_token AND c.close_digest=NEW.b_close_digest)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.receipt_digest=NEW.receipt_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id
  AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
  AND p.park_proof_digest=NEW.provider_digest AND p.receipt_digest=NEW.receipt_digest AND p.parked_at=NEW.reserved_at
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,''release C completed-B reservation unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_grant_guard','serial_pilot_release_c_after_b_adoption_grants','CREATE TRIGGER serial_pilot_release_c_after_b_adoption_grant_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_adoption_grants
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.round_id=NEW.round_id OR g.c_claim_token=NEW.c_claim_token) AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_scope p WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id
   AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.receipt_digest=NEW.reservation_digest
   AND p.c_pause_digest=NEW.pause_digest AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
   AND p.c_pause_verified_at<=NEW.approved_at)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_grants q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.grant_digest=NEW.grant_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND p.c_job_id=NEW.c_job_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.receipt_digest=NEW.reservation_digest
  AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest AND p.worker_version=NEW.worker_version
  AND p.external_fence_digest=NEW.external_fence_digest AND native.writer_digest=NEW.writer_digest
  AND source.approved_at=NEW.approved_at AND source.expires_at=NEW.expires_at AND NEW.revoked_at IS NULL
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption grant unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_guard','serial_pilot_release_c_after_b_adoptions','CREATE TRIGGER serial_pilot_release_c_after_b_adoption_guard
BEFORE INSERT ON serial_pilot_release_c_after_b_adoptions
WHEN (NEW.park_bridge_digest IS NULL AND (NEW.adopted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR abs(unixepoch(NEW.adopted_at,''subsec'')*1000-NEW.pacing_admitted_ms)>5000
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.c_job_id=NEW.c_job_id OR a.c_claim_token=NEW.c_claim_token OR a.c_epoch_id=NEW.c_epoch_id
   OR a.pause_digest=NEW.pause_digest OR a.lease_token=NEW.lease_token OR a.adoption_digest=NEW.adoption_digest)
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token=NEW.lease_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_authority p
   JOIN stable_sheet_pacing s ON s.spreadsheet_id=p.spreadsheet_id AND s.last_admission_ms=NEW.pacing_admitted_ms
     AND s.window_minute=NEW.pacing_admitted_ms/60000 AND s.reserved_units=52 AND s.total_admissions=NEW.pacing_total_admissions
   WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id
     AND p.adoption_grant_digest=NEW.grant_digest AND p.c_pause_digest=NEW.pause_digest)
)) OR (NEW.park_bridge_digest IS NOT NULL AND (
    EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions q
      WHERE q.rowid=NEW.rowid OR q.round_id=NEW.round_id OR q.grant_digest=NEW.grant_digest OR q.adoption_digest=NEW.adoption_digest)
    OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_receipts p
      JOIN serial_pilot_release_c_park_bridge_grants source ON source.grant_digest=p.grant_digest
      LEFT JOIN serial_pilot_release_c_adoption_grants native ON native.grant_digest=p.adoption_grant_digest
      WHERE p.round_id=NEW.round_id AND p.grant_digest=NEW.grant_digest AND p.receipt_digest=NEW.park_bridge_digest
        AND p.recorded_at=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND p.c_job_id=NEW.c_job_id AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.lease_token=NEW.lease_token
  AND p.adopted_at=NEW.adopted_at AND p.lease_until=NEW.lease_until AND p.pacing_admitted_ms=NEW.pacing_admitted_ms
  AND p.pacing_total_admissions=NEW.pacing_total_admissions AND p.receipt_digest=NEW.adoption_digest
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_integrity))
    ))
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_grant_update','serial_pilot_release_c_after_b_grants','CREATE TRIGGER serial_pilot_release_c_after_b_grant_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.park_bridge_digest IS NOT NEW.park_bridge_digest OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.b_close_token IS NOT NEW.b_close_token OR OLD.b_close_digest IS NOT NEW.b_close_digest OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.c_expense_id<>NEW.c_expense_id OR OLD.c_trace_id<>NEW.c_trace_id OR OLD.c_updated_at<>NEW.c_updated_at
 OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C completed-B grant retained''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_grant_update','serial_pilot_release_c_after_b_adoption_grants','CREATE TRIGGER serial_pilot_release_c_after_b_adoption_grant_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_adoption_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.park_bridge_digest IS NOT NEW.park_bridge_digest OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.c_job_id<>NEW.c_job_id OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_epoch_id<>NEW.c_epoch_id
 OR OLD.reservation_digest<>NEW.reservation_digest OR OLD.pause_digest IS NOT NEW.pause_digest
 OR OLD.c_source_revision<>NEW.c_source_revision OR OLD.c_source_digest<>NEW.c_source_digest
 OR OLD.worker_version<>NEW.worker_version OR OLD.writer_digest<>NEW.writer_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption grant retained''); END'),
 ('view','serial_pilot_release_c_after_b_adoption_lineage','serial_pilot_release_c_after_b_adoption_lineage','CREATE VIEW serial_pilot_release_c_after_b_adoption_lineage AS
SELECT json_extract(origin.lineage,''$.round_id'') AS round_id,
  json_extract(origin.lineage,''$.grant_digest'') AS grant_digest,
  json_extract(origin.lineage,''$.c_job_id'') AS c_job_id,
  json_extract(origin.lineage,''$.c_claim_token'') AS c_claim_token,
  json_extract(origin.lineage,''$.c_epoch_id'') AS c_epoch_id,
  json_extract(origin.lineage,''$.pause_digest'') AS pause_digest,
  json_extract(origin.lineage,''$.lease_token'') AS lease_token,
  json_extract(origin.lineage,''$.adopted_at'') AS adopted_at,
  json_extract(origin.lineage,''$.lease_until'') AS lease_until,
  json_extract(origin.lineage,''$.pacing_admitted_ms'') AS pacing_admitted_ms,
  json_extract(origin.lineage,''$.pacing_total_admissions'') AS pacing_total_admissions,
  json_extract(origin.lineage,''$.adoption_digest'') AS adoption_digest,
  json_extract(origin.lineage,''$.spreadsheet_id'') AS spreadsheet_id,
  json_extract(origin.lineage,''$.receipt_digest'') AS receipt_digest,
  json_extract(origin.lineage,''$.c_source_revision'') AS c_source_revision,
  json_extract(origin.lineage,''$.c_source_digest'') AS c_source_digest,
  json_extract(origin.lineage,''$.c_expense_id'') AS c_expense_id,
  json_extract(origin.lineage,''$.c_trace_id'') AS c_trace_id,
  json_extract(origin.lineage,''$.incident_fingerprint'') AS incident_fingerprint,
  json_extract(origin.lineage,''$.b_job_id'') AS b_job_id,
  json_extract(origin.lineage,''$.close_token'') AS close_token,
  json_extract(origin.lineage,''$.close_digest'') AS close_digest,
  json_extract(origin.lineage,''$.posting_month'') AS posting_month,
  json_extract(origin.lineage,''$.c_pause_stamp'') AS c_pause_stamp,
  json_extract(origin.lineage,''$.c_pause_attempt_token'') AS c_pause_attempt_token,
  json_extract(origin.lineage,''$.c_pause_request_digest'') AS c_pause_request_digest,
  json_extract(origin.lineage,''$.c_pause_dispatch_token'') AS c_pause_dispatch_token,
  json_extract(origin.lineage,''$.origin_notice_identity'') AS origin_notice_identity,
  json_extract(origin.lineage,''$.notice_style_digest'') AS notice_style_digest,
  json_extract(origin.lineage,''$.notice_sheet_id'') AS notice_sheet_id,
  json_extract(origin.lineage,''$.notice_sheet_name'') AS notice_sheet_name,
  json_extract(origin.lineage,''$.daily_sheet_id'') AS daily_sheet_id,
  json_extract(origin.lineage,''$.daily_sheet_name'') AS daily_sheet_name,
  json_extract(origin.lineage,''$.raw_sheet_id'') AS raw_sheet_id,
  json_extract(origin.lineage,''$.raw_sheet_name'') AS raw_sheet_name,
  json_extract(origin.lineage,''$.detail_sheet_id'') AS detail_sheet_id,
  json_extract(origin.lineage,''$.detail_sheet_name'') AS detail_sheet_name,
  json_extract(origin.lineage,''$.worker_version'') AS worker_version,
  json_extract(origin.lineage,''$.writer_digest'') AS writer_digest,
  json_extract(origin.lineage,''$.external_fence_digest'') AS external_fence_digest,
  json_extract(origin.lineage,''$.expires_at'') AS expires_at,
  grant.revoked_at
FROM serial_pilot_release_c_execution_origins origin JOIN serial_pilot_release_c_after_b_adoption_grants grant
  ON grant.grant_digest=json_extract(origin.lineage,''$.grant_digest'') AND grant.round_id=origin.round_id')
)
SELECT 1 AS verified WHERE NOT EXISTS(
  SELECT 1 FROM expected e WHERE NOT EXISTS(
    SELECT 1 FROM sqlite_schema a WHERE a.type=e.type AND a.name=e.name AND a.tbl_name=e.tbl_name AND a.sql=e.sql
  )
);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_integration_schema_2 AS
WITH expected(type,name,tbl_name,sql) AS (VALUES
 ('trigger','serial_pilot_release_c_adoption_no_operation_update','stable_recovery_operations','CREATE TRIGGER serial_pilot_release_c_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_epoch_id IN (OLD.epoch_id,NEW.epoch_id) OR p.c_claim_token IN (OLD.operation_token,NEW.operation_token)
     OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
        AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_epoch_id=OLD.epoch_id AND NEW.epoch_id=OLD.epoch_id))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_claim_update','stable_workbook_claims','CREATE TRIGGER serial_pilot_release_c_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN (EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_park_reservations p ON p.c_claim_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
      OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_adoptions a ON a.round_id=p.round_id AND a.adopted_at=NEW.updated_at
     JOIN stable_recovery_operations o ON o.epoch_id=p.c_epoch_id AND o.operation_token=p.c_claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     WHERE p.c_claim_token=OLD.operation_token AND OLD.updated_at=p.parked_at
       AND NEW.notice_stamp=b.origin_notice_stamp AND NEW.notice_identity=b.origin_notice_identity)))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id AND NEW.spreadsheet_id=OLD.spreadsheet_id))
BEGIN SELECT RAISE(ABORT,''release C claim fenced''); END'),
 ('trigger','serial_pilot_release_c_epoch_update','stable_recovery_epochs','CREATE TRIGGER serial_pilot_release_c_epoch_update
BEFORE UPDATE ON stable_recovery_epochs
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p JOIN stable_recovery_epochs e ON e.epoch_id=p.c_epoch_id
  WHERE e.rowid IN (OLD.rowid,NEW.rowid) OR e.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN (''ARMED'',''REVIEW'') AND NEW.state IN (''ARMED'',''REVIEW''))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_epoch_id=OLD.epoch_id AND NEW.epoch_id=OLD.epoch_id))
BEGIN SELECT RAISE(ABORT,''release C epoch fenced''); END'),
 ('trigger','serial_pilot_release_c_job_update','sync_jobs','CREATE TRIGGER serial_pilot_release_c_job_update
BEFORE UPDATE ON sync_jobs
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type=''EXPENSE'' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.last_error IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status=''PROCESSING'' AND NEW.attempt_count=1
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_c_adoptions a ON a.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.operation_token=p.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
     WHERE p.c_job_id=OLD.job_id AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=p.c_claim_token OR o.epoch_id=p.c_epoch_id))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_job_id=OLD.job_id AND NEW.job_id=OLD.job_id))
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
 ('trigger','serial_pilot_release_c_no_marker','atomic_daily_marker_reservations','CREATE TRIGGER serial_pilot_release_c_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE NEW.operation_token=p.c_claim_token OR (NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=p.c_expense_id)))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (b.spreadsheet_id=NEW.spreadsheet_id AND (r.c_claim_token=NEW.operation_token OR r.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(r.c_expense_id)+1)=r.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider marker fenced''); END'),
 ('trigger','serial_pilot_release_c_no_operation','stable_recovery_operations','CREATE TRIGGER serial_pilot_release_c_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
     OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
        AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token)))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_c_adoptions a ON a.round_id=p.round_id AND a.adopted_at=NEW.admitted_at
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.operation_token=p.c_claim_token AND c.state=''HELD''
       AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
     WHERE p.c_epoch_id=NEW.epoch_id AND p.c_claim_token=NEW.operation_token)))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (r.c_epoch_id=NEW.epoch_id))
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END'),
 ('trigger','serial_pilot_release_c_no_projection','stable_projection_writes','CREATE TRIGGER serial_pilot_release_c_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p WHERE p.c_claim_token=NEW.operation_token
  OR (NEW.entity_type=''EXPENSE'' AND (p.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
    JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=a.round_id AND r.park_bridge_digest=a.park_bridge_digest
    JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
    JOIN serial_pilot_release_c_execution_origins registered ON registered.round_id=r.round_id AND registered.c_job_id=r.c_job_id
    JOIN serial_pilot_release_c_park_bridge_receipts p ON p.round_id=r.round_id AND p.receipt_digest=r.park_bridge_digest AND p.c_claim_token=r.c_claim_token
    WHERE p.c_epoch_id=r.c_epoch_id AND p.c_job_id=r.c_job_id AND p.c_expense_id=r.c_expense_id AND (b.spreadsheet_id=NEW.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND (r.c_claim_token=NEW.operation_token OR r.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(r.c_expense_id)+1)=r.c_expense_id||''|'')))
BEGIN SELECT RAISE(ABORT,''release C provider projection fenced''); END'),
 ('view','serial_pilot_release_c_detail_continuation_hold','serial_pilot_release_c_detail_continuation_hold','CREATE VIEW serial_pilot_release_c_detail_continuation_hold AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.incident_fingerprint,p.posting_month,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,
  p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.detail_pause_stamp,p.operation_token,p.lease_token,p.lease_until,
  p.stage_index,p.first_item_id,p.admitted_at,p.pacing_total_admissions,q.proof_digest AS detail_proof_digest,
  q.preimage_digest AS detail_preimage_digest,q.verified_at AS detail_proof_verified_at,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
    THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_c_detail_ledger_lineage p
JOIN serial_pilot_release_c_detail_proofs q ON q.operation_token=p.operation_token
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=q.operation_token AND d.prepare_token=q.prepare_token
  AND d.request_digest=q.request_digest AND d.ledger_journal_rowid=q.journal_rowid AND d.ledger_state=''VERIFIED''
  AND d.ledger_journal_updated_at=q.verified_at AND d.round_id=p.round_id AND d.c_expense_id=p.c_expense_id
  AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id AND d.detail_sheet_id=p.detail_sheet_id
  AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id
JOIN serial_pilot_release_c_detail_ledger_spends sent ON sent.operation_token=d.operation_token AND sent.prepare_token=d.prepare_token
  AND sent.dispatch_token=q.dispatch_token AND sent.request_digest=q.request_digest AND d.prepared_at<=sent.started_at
JOIN serial_pilot_release_c_detail_ledger_grants writer ON writer.grant_digest=d.grant_digest AND writer.operation_token=d.operation_token
  AND writer.round_id=p.round_id AND writer.lease_token=p.lease_token AND writer.stage_index=p.stage_index AND writer.item_id=p.first_item_id
  AND writer.receipt_digest=p.receipt_digest AND writer.plan_digest=p.plan_digest AND writer.pause_digest=p.detail_pause_digest
  AND p.detail_pause_verified_at<=writer.approved_at AND writer.approved_at<=d.prepared_at AND sent.started_at<writer.expires_at
  AND (writer.revoked_at IS NULL OR sent.started_at<=writer.revoked_at) AND writer.expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_proof_grants reader ON reader.grant_digest=q.grant_digest AND reader.operation_token=p.operation_token
  AND reader.round_id=p.round_id AND reader.lease_token=p.lease_token AND reader.stage_index=p.stage_index AND reader.item_id=p.first_item_id
  AND reader.receipt_digest=p.receipt_digest AND reader.plan_digest=p.plan_digest AND reader.pause_digest=p.detail_pause_digest
  AND reader.prepare_token=q.prepare_token AND reader.dispatch_token=q.dispatch_token AND reader.request_digest=q.request_digest
  AND sent.started_at<=reader.approved_at AND (writer.revoked_at<=reader.approved_at OR writer.expires_at<=reader.approved_at)
  AND reader.approved_at<=q.verified_at AND q.verified_at<reader.expires_at AND (reader.revoked_at IS NULL OR q.verified_at<=reader.revoked_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=''EXPENSE''
  AND i.entity_id=d.entity_id AND i.projection=''DETAIL'' AND i.sheet_id=p.detail_sheet_id AND i.sheet_name=p.detail_sheet_name
  AND i.source_version=1 AND i.source_digest=p.c_source_digest AND i.preimage_width=26 AND i.preimage_digest=q.preimage_digest AND i.created_at=q.verified_at
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  )
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>d.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>d.ledger_evidence_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>d.ledger_marker_rowid
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)')
)
SELECT 1 AS verified WHERE NOT EXISTS(
  SELECT 1 FROM expected e WHERE NOT EXISTS(
    SELECT 1 FROM sqlite_schema a WHERE a.type=e.type AND a.name=e.name AND a.tbl_name=e.tbl_name AND a.sql=e.sql
  )
);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_integration_schema_3 AS
WITH expected(type,name,tbl_name,sql) AS (VALUES
 ('view','serial_pilot_release_c_detail_ledger_scope','serial_pilot_release_c_detail_ledger_scope','CREATE VIEW serial_pilot_release_c_detail_ledger_scope AS
SELECT p.*,d.prepare_token AS ledger_prepare_token,d.grant_digest AS prepared_grant_digest
FROM serial_pilot_release_c_detail_ledger_lineage p
LEFT JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token
  AND d.stage_index=p.stage_index AND d.item_id=p.first_item_id AND d.ledger_state=''IN_FLIGHT''
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive prior WHERE prior.round_id=p.round_id
    AND prior.spreadsheet_id=p.spreadsheet_id AND prior.raw_ready_digest=p.ready_digest
    AND prior.raw_ready_status=p.raw_ready_status AND prior.raw_ready_stamp=p.raw_ready_stamp
    AND prior.raw_proof_digest=p.raw_proof_digest AND prior.c_source_revision=p.c_source_revision AND prior.c_source_digest=p.c_source_digest
    AND prior.raw_operation_token=p.raw_operation_token AND prior.raw_lease_token=p.raw_lease_token)
  )
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>COALESCE(d.ledger_journal_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>COALESCE(d.ledger_evidence_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>COALESCE(d.ledger_marker_rowid,-1)
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)
  AND (d.prepare_token IS NOT NULL OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations x
    WHERE x.operation_token=p.operation_token))'),
 ('view','serial_pilot_release_c_detail_pause_hold','serial_pilot_release_c_detail_pause_hold','CREATE VIEW serial_pilot_release_c_detail_pause_hold AS
SELECT p.*
FROM serial_pilot_release_c_detail_pause_lineage p
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive prior WHERE prior.round_id=p.round_id
    AND prior.spreadsheet_id=p.spreadsheet_id AND prior.raw_ready_digest=p.ready_digest
    AND prior.raw_ready_status=p.raw_ready_status AND prior.raw_ready_stamp=p.raw_ready_stamp
    AND prior.raw_proof_digest=p.raw_proof_digest AND prior.c_source_revision=p.c_source_revision AND prior.c_source_digest=p.c_source_digest
    AND prior.raw_operation_token=p.raw_operation_token AND prior.raw_lease_token=p.raw_lease_token)
  )
  AND (EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.operation_token=p.operation_token
    OR (q.sheet_id=p.detail_sheet_id AND substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_detail_ready_hold','serial_pilot_release_c_detail_ready_hold','CREATE VIEW serial_pilot_release_c_detail_ready_hold AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.incident_fingerprint,p.posting_month,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,
  p.receipt_digest,p.plan_digest,p.detail_pause_digest,p.detail_pause_stamp,p.operation_token,p.lease_token,p.lease_until,
  p.stage_index,p.first_item_id,p.admitted_at,p.pacing_total_admissions,p.detail_proof_digest,p.detail_preimage_digest,
  p.detail_proof_verified_at,p.raw_proof_digest,p.ledger_request_digest,p.ledger_journal_rowid,p.grid_digest,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
    THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_c_detail_proof_positive p
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
  )
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  )
  AND (EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN (p.c_claim_token,p.raw_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  )
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  )
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR
      (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id AND q.operation_token=p.raw_operation_token
      AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid
    AND (q.operation_token=p.operation_token OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  )
  AND (NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)')
)
SELECT 1 AS verified WHERE NOT EXISTS(
  SELECT 1 FROM expected e WHERE NOT EXISTS(
    SELECT 1 FROM sqlite_schema a WHERE a.type=e.type AND a.name=e.name AND a.tbl_name=e.tbl_name AND a.sql=e.sql
  )
);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_integration_schema_4 AS
WITH expected(type,name,tbl_name,sql) AS (VALUES
 ('view','serial_pilot_release_c_detail_recurring_hold','serial_pilot_release_c_detail_recurring_hold','CREATE VIEW serial_pilot_release_c_detail_recurring_hold AS
SELECT p.*
FROM serial_pilot_release_c_detail_recurring_lineage p
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
  AND (EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=p.stage_index+2
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER)))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM''
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_raw_ledger_scope','serial_pilot_release_c_raw_ledger_scope','CREATE VIEW serial_pilot_release_c_raw_ledger_scope AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_source_revision,p.c_source_digest,
  p.c_claim_token,p.c_epoch_id,p.posting_month,p.origin_notice_identity,p.notice_style_digest,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,p.proof_digest,p.preimage_digest,p.c_ready_digest,
  p.raw_receipt_digest,p.raw_pause_digest,p.raw_pause_stamp,p.raw_pause_verified_at,p.raw_operation_token,p.raw_lease_token,
  p.raw_lease_until,p.raw_admitted_at,p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,p.raw_pacing_limit,
  d.grant_digest AS prepared_grant_digest,d.prepare_token AS ledger_prepare_token,d.request_digest AS ledger_request_digest
FROM serial_pilot_release_c_raw_ledger_hold p
LEFT JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id
WHERE p.raw_lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND NOT COALESCE(q.operation_token=d.raw_operation_token AND q.spreadsheet_id=d.spreadsheet_id
      AND q.entity_type=''EXPENSE'' AND q.entity_id=d.c_expense_id AND q.projection=''EXPENSE_RAW'' AND q.source_version=1
      AND q.sheet_id=d.raw_sheet_id AND q.sheet_name=d.raw_sheet_name AND q.source_digest=d.c_source_digest
      AND q.state=''IN_FLIGHT'' AND q.updated_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.marker=p.marker
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token)
    AND NOT COALESCE(q.spreadsheet_id=d.spreadsheet_id AND q.sheet_id=d.raw_sheet_id AND q.marker=d.reservation_marker
      AND q.entity_id=d.c_expense_id AND q.source_version=1 AND q.operation_token=d.raw_operation_token AND q.created_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token AND q.marker=p.marker
      AND q.target_row=p.target_row AND q.before_rows=p.before_rows AND q.before_digest=p.before_digest AND q.payload_digest=p.payload_digest))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND NOT COALESCE(q.spreadsheet_id=d.spreadsheet_id AND q.entity_id=d.c_expense_id AND q.sheet_id=d.raw_sheet_id
      AND q.sheet_name=d.raw_sheet_name AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.source_version=1
      AND q.operation_token=d.raw_operation_token AND q.marker=d.marker AND q.target_row=d.target_row AND q.before_rows=d.before_rows
      AND q.write_mode=d.write_mode AND q.before_digest=d.before_digest AND q.payload_digest=d.payload_digest AND q.created_at=d.prepared_at,0))
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_pause_pending','serial_pilot_release_c_raw_pause_pending','CREATE VIEW serial_pilot_release_c_raw_pause_pending AS
SELECT p.round_id, p.grant_digest, p.c_job_id, p.c_claim_token, p.c_epoch_id, p.pause_digest, p.lease_token,
  p.adopted_at, p.lease_until, p.pacing_admitted_ms, p.pacing_total_admissions, p.adoption_digest,
  p.spreadsheet_id, p.receipt_digest, p.c_source_revision, p.c_source_digest, p.c_expense_id, p.c_trace_id,
  p.incident_fingerprint, p.b_job_id, p.close_token, p.close_digest, p.posting_month, p.c_pause_stamp,
  p.c_pause_attempt_token, p.c_pause_request_digest, p.c_pause_dispatch_token, p.origin_notice_identity,
  p.notice_style_digest, p.notice_sheet_id, p.notice_sheet_name, p.daily_sheet_id, p.daily_sheet_name,
  p.raw_sheet_id, p.raw_sheet_name, p.detail_sheet_id, p.detail_sheet_name, p.worker_version, p.writer_digest,
  p.external_fence_digest, p.prepare_token, p.marker, p.target_row, p.before_rows, p.before_columns, p.blank_tail,
  p.before_digest, p.payload_digest, p.request_body, p.request_digest, p.daily_grant_digest, p.daily_fence,
  p.journal_rowid, p.journal_state, p.dispatch_token, p.proof_grant_digest, p.proof_worker, p.proof_reader,
  p.proof_fence, p.preimage_digest, p.proof_digest, p.verified_at, p.c_ready_attempt_token,
  p.c_ready_dispatch_token, p.c_ready_status, p.c_ready_stamp, p.c_ready_request_body, p.c_ready_request_digest,
  p.c_ready_dispatch_grant_digest, p.c_ready_dispatch_fence, p.c_ready_observer_grant_digest,
  p.c_ready_observer_fence, p.c_ready_digest, p.c_ready_verified_at, p.c_ready_next_stage, p.raw_operation_token,
  p.raw_lease_token, p.raw_lease_until, p.raw_admitted_at, p.raw_pacing_limit, p.raw_pacing_total_admissions,
  p.raw_pacing_admitted_ms, p.raw_receipt_digest, p.raw_grant_digest, p.raw_worker, p.raw_reader, p.raw_fence
FROM serial_pilot_release_c_raw_initial p
WHERE p.raw_lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r WHERE r.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.marker_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>p.evidence_rowid
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token IN(p.c_claim_token,p.raw_operation_token)
    OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_pending','serial_pilot_release_c_raw_pending','CREATE VIEW serial_pilot_release_c_raw_pending AS
SELECT p.*
FROM serial_pilot_release_c_daily_ready_cursor p
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_admissions a WHERE a.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s WHERE s.round_id=p.round_id AND s.spreadsheet_id=p.spreadsheet_id
    AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.last_admission_ms=p.pacing_admitted_ms
    AND s.window_minute=p.pacing_admitted_ms/60000 AND s.reserved_units=52 AND s.total_admissions=p.pacing_total_admissions)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token<>p.c_claim_token)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>p.journal_rowid AND (q.operation_token=p.c_claim_token OR
    (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.marker_rowid AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>p.evidence_rowid AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE'' AND
    (q.operation_token=p.c_claim_token OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token=p.c_claim_token OR
    q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3')
)
SELECT 1 AS verified WHERE NOT EXISTS(
  SELECT 1 FROM expected e WHERE NOT EXISTS(
    SELECT 1 FROM sqlite_schema a WHERE a.type=e.type AND a.name=e.name AND a.tbl_name=e.tbl_name AND a.sql=e.sql
  )
);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_integration_schema_5 AS
WITH expected(type,name,tbl_name,sql) AS (VALUES
 ('view','serial_pilot_release_c_raw_proof_scope','serial_pilot_release_c_raw_proof_scope','CREATE VIEW serial_pilot_release_c_raw_proof_scope AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_source_revision,p.c_source_digest,p.c_epoch_id,
  p.posting_month,p.origin_notice_identity,p.notice_style_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.proof_digest,p.preimage_digest,p.c_ready_digest,p.raw_receipt_digest,
  p.raw_pause_digest,p.raw_pause_stamp,p.raw_pause_verified_at,p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,
  p.raw_pacing_admitted_ms,p.raw_pacing_total_admissions,d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,
  d.reservation_marker AS ledger_reservation_marker,d.marker AS ledger_marker,d.target_row AS ledger_target_row,
  d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,d.before_digest AS ledger_before_digest,d.grid_digest,
  d.payload_digest AS ledger_payload_digest,d.request_body,d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at,
  s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at,j.rowid AS ledger_journal_rowid
FROM serial_pilot_release_c_raw_ledger_hold p
JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id
  AND d.spreadsheet_id=p.spreadsheet_id AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest
  AND d.raw_sheet_id=p.raw_sheet_id AND d.raw_sheet_name=p.raw_sheet_name
  AND d.raw_operation_token=p.raw_operation_token AND d.raw_lease_token=p.raw_lease_token
JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=d.round_id AND s.prepare_token=d.prepare_token
  AND s.request_digest=d.request_digest AND s.started_at>=d.prepared_at AND s.started_at<p.raw_lease_until
JOIN serial_pilot_release_c_raw_ledger_grants writer ON writer.grant_digest=d.grant_digest AND writer.round_id=p.round_id
  AND writer.raw_receipt_digest=p.raw_receipt_digest AND writer.pause_digest=p.raw_pause_digest
  AND writer.operation_token=p.raw_operation_token AND writer.lease_token=p.raw_lease_token
  AND writer.approved_at>=p.raw_pause_verified_at AND writer.approved_at<=d.prepared_at
  AND s.started_at<writer.expires_at AND writer.expires_at<=p.raw_lease_until
  AND (writer.revoked_at IS NULL OR s.started_at<=writer.revoked_at)
JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.c_expense_id
  AND j.projection=''EXPENSE_RAW'' AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name AND j.source_version=1
  AND j.source_digest=d.c_source_digest AND j.operation_token=d.raw_operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
WHERE (writer.revoked_at IS NOT NULL OR writer.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r WHERE r.round_id=p.round_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_prepared_rows d2 WHERE d2.round_id=p.round_id
    AND d2.grant_digest=d.grant_digest AND d2.prepare_token=d.prepare_token AND d2.request_digest=d.request_digest)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes q WHERE q.round_id=p.round_id AND q.spreadsheet_id=p.spreadsheet_id
    AND q.fingerprint=p.incident_fingerprint AND q.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=p.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=p.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid NOT IN(p.journal_rowid,j.rowid)
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.marker=p.marker
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token)
    AND NOT (q.spreadsheet_id=d.spreadsheet_id AND q.sheet_id=d.raw_sheet_id AND q.marker=d.reservation_marker
      AND q.entity_id=d.c_expense_id AND q.source_version=1 AND q.operation_token=d.raw_operation_token AND q.created_at=d.prepared_at))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id)
    AND NOT (q.spreadsheet_id=p.spreadsheet_id AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name
      AND q.entity_id=p.c_expense_id AND q.source_version=1 AND q.operation_token=p.c_claim_token AND q.marker=p.marker
      AND q.target_row=p.target_row AND q.before_rows=p.before_rows AND q.before_digest=p.before_digest AND q.payload_digest=p.payload_digest))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages q WHERE q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE''
    AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'') AND q.projection<>''DAILY'')
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q
    WHERE (q.operation_token IN(p.c_claim_token,p.raw_operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND NOT (q.spreadsheet_id=d.spreadsheet_id AND q.entity_id=d.c_expense_id AND q.sheet_id=d.raw_sheet_id
      AND q.sheet_name=d.raw_sheet_name AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM'' AND q.source_version=1
      AND q.operation_token=d.raw_operation_token AND q.marker=d.marker AND q.target_row=d.target_row AND q.before_rows=d.before_rows
      AND q.write_mode=d.write_mode AND q.before_digest=d.before_digest AND q.payload_digest=d.payload_digest AND q.created_at=d.prepared_at))
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_ready_hold','serial_pilot_release_c_raw_ready_hold','CREATE VIEW serial_pilot_release_c_raw_ready_hold AS
SELECT h.round_id,h.spreadsheet_id,h.c_job_id,h.c_expense_id,h.c_trace_id,h.c_epoch_id,h.c_source_revision,h.c_source_digest,
  h.incident_fingerprint,h.posting_month,h.notice_sheet_id,h.notice_sheet_name,h.daily_sheet_id,h.daily_sheet_name,
  h.raw_sheet_id,h.raw_sheet_name,h.detail_sheet_id,h.detail_sheet_name,h.origin_notice_identity,h.notice_style_digest,
  h.raw_receipt_digest,h.raw_pause_digest,h.raw_pause_stamp,h.raw_operation_token,h.raw_lease_token,h.raw_lease_until,
  h.raw_pacing_admitted_ms,h.raw_pacing_total_admissions,p.raw_proof_digest,p.raw_preimage_digest,p.raw_proof_verified_at,
  p.ledger_prepare_token,p.ledger_dispatch_token,p.ledger_request_digest,p.ledger_journal_rowid,p.preimage_digest,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
    THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_c_raw_ledger_hold h
JOIN serial_pilot_release_c_raw_proof_positive p ON p.round_id=h.round_id AND p.spreadsheet_id=h.spreadsheet_id
  AND p.c_job_id=h.c_job_id AND p.c_epoch_id=h.c_epoch_id AND p.c_expense_id=h.c_expense_id AND p.c_source_revision=h.c_source_revision
  AND p.c_source_digest=h.c_source_digest AND p.proof_digest=h.proof_digest AND p.preimage_digest=h.preimage_digest
  AND p.raw_receipt_digest=h.raw_receipt_digest AND p.raw_pause_digest=h.raw_pause_digest AND p.raw_pause_stamp=h.raw_pause_stamp
  AND p.raw_operation_token=h.raw_operation_token AND p.raw_lease_token=h.raw_lease_token AND p.raw_lease_until=h.raw_lease_until
  AND p.raw_pacing_admitted_ms=h.raw_pacing_admitted_ms AND p.raw_pacing_total_admissions=h.raw_pacing_total_admissions
  AND p.origin_notice_identity=h.origin_notice_identity AND p.notice_style_digest=h.notice_style_digest
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes q WHERE q.round_id=h.round_id AND q.spreadsheet_id=h.spreadsheet_id
    AND q.fingerprint=h.incident_fingerprint AND q.source_revision=h.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=h.round_id AND m.ordinal=1 AND m.job_id=h.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events x WHERE x.expense_id=h.c_expense_id AND x.version=1 AND x.status=''CONFIRMED''
    AND date(x.transaction_date,''+0 days'')=x.transaction_date AND substr(x.transaction_date,1,7)=h.posting_month)
  AND EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=h.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=h.notice_sheet_id AND w.legacy_sheet_name=h.notice_sheet_name
    AND w.continuous_sheet_id=h.daily_sheet_id AND w.continuous_sheet_name=h.daily_sheet_name
    AND w.raw_sheet_id=h.raw_sheet_id AND w.raw_sheet_name=h.raw_sheet_name
    AND w.detail_sheet_id=h.detail_sheet_id AND w.detail_sheet_name=h.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=h.c_expense_id AND q.spreadsheet_id=h.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=h.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=h.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=h.c_epoch_id
    AND o.operation_token NOT IN(h.c_claim_token,h.raw_operation_token))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>h.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=h.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||h.c_expense_id||'':1'',''EXPENSE:''||h.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid NOT IN(h.journal_rowid,p.ledger_journal_rowid)
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR (q.entity_type=''EXPENSE'' AND
      (q.entity_id=h.c_expense_id OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(h.c_claim_token,h.raw_operation_token) OR q.entity_id=h.c_expense_id
      OR substr(q.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=h.c_expense_id OR substr(q.entity_key,1,length(h.c_expense_id)+1)=h.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=h.c_expense_id OR q.epoch_id=h.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=h.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=h.c_expense_id
    OR (q.spreadsheet_id=h.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=h.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_raw_transition','serial_pilot_release_c_raw_transition','CREATE VIEW serial_pilot_release_c_raw_transition AS
SELECT a.*,old.c_job_id,old.c_claim_token,old.c_epoch_id,old.adopted_at,p.c_expense_id,p.reserved_at,
  original.c_trace_id,b.spreadsheet_id,b.origin_notice_identity,json_extract(origin.lineage,''$.c_pause_stamp'') AS pause_stamp,result.verified_at AS ready_at
FROM serial_pilot_release_c_raw_admissions a
JOIN serial_pilot_release_c_daily_ready_results result ON result.round_id=a.round_id AND result.next_stage=''EXPENSE_RAW''
JOIN serial_pilot_release_c_after_b_adoptions old ON old.round_id=a.round_id
JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=old.round_id AND p.c_claim_token=old.c_claim_token
JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
JOIN serial_pilot_release_c_execution_origins origin ON origin.round_id=old.round_id AND origin.c_job_id=old.c_job_id
JOIN stable_recovery_operations o ON o.epoch_id=old.c_epoch_id AND o.operation_token=old.c_claim_token
  AND o.state=''VERIFIED'' AND o.admitted_at=old.adopted_at AND o.verified_at=result.verified_at')
)
SELECT 1 AS verified WHERE NOT EXISTS(
  SELECT 1 FROM expected e WHERE NOT EXISTS(
    SELECT 1 FROM sqlite_schema a WHERE a.type=e.type AND a.name=e.name AND a.tbl_name=e.tbl_name AND a.sql=e.sql
  )
);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_bridge_integration_integrity AS SELECT 1 AS verified WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_schema_1) AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_schema_2) AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_schema_3) AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_schema_4) AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_bridge_integration_schema_5);

INSERT INTO serial_pilot_release_c_execution_origins(round_id,c_job_id,lineage)
SELECT source.round_id,source.c_job_id,source.lineage FROM serial_pilot_release_c_execution_origin_snapshot source
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origins stored WHERE stored.round_id=source.round_id);
