-- The ordered plan has one immutable first-stage admission, or an explicit empty FINAL cursor.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_admission_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_raw_ready_results(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  ready_digest TEXT NOT NULL CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_admissions (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_raw_ready_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_admission_grants(grant_digest),
  ready_digest TEXT NOT NULL CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB '*[^a-f0-9]*'),
  admission_token TEXT NOT NULL UNIQUE CHECK(length(admission_token)=36),
  plan_json TEXT NOT NULL CHECK(json_valid(plan_json) AND json_type(plan_json)='array' AND length(plan_json)<=68001),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  item_count INTEGER GENERATED ALWAYS AS (json_array_length(plan_json)) STORED,
  first_item_id TEXT GENERATED ALWAYS AS (json_extract(plan_json,'$[0]')) STORED,
  stage_index INTEGER GENERATED ALWAYS AS (CASE WHEN item_count>0 THEN 1 END) STORED,
  next_stage TEXT GENERATED ALWAYS AS (CASE WHEN item_count>0 THEN 'DETAIL' ELSE 'FINAL' END) STORED,
  operation_token TEXT UNIQUE,
  lease_token TEXT UNIQUE,
  pacing_limit INTEGER,
  admitted_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',admitted_at) IS admitted_at),
  lease_until TEXT,
  CHECK((item_count=0 AND first_item_id IS NULL AND operation_token IS NULL AND lease_token IS NULL
      AND pacing_limit IS NULL AND lease_until IS NULL)
    OR (item_count BETWEEN 1 AND 500 AND json_type(plan_json,'$[0]')='text'
      AND operation_token IS NOT NULL AND length(operation_token)=36
      AND lease_token IS NOT NULL AND length(lease_token)=36 AND lease_token<>operation_token
      AND pacing_limit IS NOT NULL AND pacing_limit BETWEEN 52 AND 60
      AND lease_until IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',admitted_at,'+15 minutes') IS lease_until))
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ready_lineage AS
SELECT p.round_id,p.spreadsheet_id,p.incident_fingerprint,p.job_id,p.expense_id,p.trace_id,p.source_version,p.source_revision,p.source_digest,p.posting_month,
  p.owner_grant_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,p.notice_style_digest,p.origin_notice_identity,p.origin_claim_token,p.lease_token,p.epoch_id,
  p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,p.raw_admitted_at,p.pacing_limit,p.raw_proof_digest,p.raw_proof_verified_at,
  p.ledger_before_rows,p.ledger_write_mode,r.observation_digest AS detail_ready_digest,r.verified_at AS detail_ready_verified_at,
  a.ready_status AS detail_ready_status,a.ready_stamp AS detail_ready_stamp
FROM serial_pilot_release_b_raw_ready_lineage p
JOIN serial_pilot_release_b_raw_ready_results r ON r.round_id=p.round_id AND r.next_stage='DETAIL'
  AND r.verified_at>=p.raw_proof_verified_at
JOIN serial_pilot_release_b_raw_ready_attempts a ON a.round_id=r.round_id AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_raw_ready_spends s ON s.round_id=r.round_id AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_raw_ready_grants original ON original.grant_digest=a.grant_digest AND original.round_id=p.round_id
  AND original.mode='DISPATCH' AND original.owner_grant_digest=p.owner_grant_digest AND original.proof_digest=p.raw_proof_digest
  AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
  AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
JOIN serial_pilot_release_b_raw_ready_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.round_id=p.round_id
  AND observer.mode='OBSERVE' AND observer.observer_attempt_token=a.attempt_token
  AND observer.owner_grant_digest=p.owner_grant_digest AND observer.proof_digest=p.raw_proof_digest
  AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_admission_scope AS
SELECT d.* FROM serial_pilot_release_b_detail_ready_lineage d
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_scope raw WHERE raw.round_id=d.round_id
  AND raw.raw_lease_token=d.raw_lease_token AND raw.raw_operation_token=d.raw_operation_token AND raw.raw_proof_digest=d.raw_proof_digest
  AND raw.raw_proof_verified_at=d.raw_proof_verified_at)
 AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=d.epoch_id AND o.state='ADMITTED'
   AND o.operation_token<>d.raw_operation_token)
 AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.status='PROCESSING' AND j.job_id<>d.job_id)
 AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING');

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_admission_authority AS
SELECT p.*,g.grant_digest AS detail_grant_digest,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,
  g.external_fence_digest AS detail_fence
FROM serial_pilot_release_b_detail_admission_scope p
JOIN serial_pilot_release_b_detail_admission_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.ready_digest=p.detail_ready_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_admission_intents AS
SELECT p.*,a.grant_digest AS detail_admission_grant_digest,a.admission_token AS detail_admission_token,a.plan_json,a.plan_digest,a.item_count,a.first_item_id,a.stage_index,a.next_stage,
  a.operation_token AS detail_operation_token,a.lease_token AS detail_lease_token,a.lease_until AS detail_lease_until,a.pacing_limit AS detail_pacing_limit,
  a.admitted_at AS detail_admitted_at,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,g.external_fence_digest AS detail_fence
FROM serial_pilot_release_b_detail_ready_lineage p
JOIN serial_pilot_release_b_detail_admissions a ON a.round_id=p.round_id AND a.ready_digest=p.detail_ready_digest
JOIN serial_pilot_release_b_detail_admission_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.ready_digest=p.detail_ready_digest
  AND g.approved_at<=a.admitted_at AND a.admitted_at<g.expires_at
  AND (g.revoked_at IS NULL OR a.admitted_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_empty_detail_final_cursors AS
SELECT round_id,detail_admission_grant_digest,detail_ready_digest,source_revision,source_digest,plan_digest,job_id,
  raw_operation_token,raw_lease_token,detail_admitted_at,next_stage
FROM serial_pilot_release_b_detail_admission_intents WHERE item_count=0 AND next_stage='FINAL';

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_admission_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_admission_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.detail_ready_digest=NEW.ready_digest
   AND p.detail_ready_verified_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,'release B DETAIL admission grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_admission_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_admission_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.ready_digest<>NEW.ready_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at
 OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B DETAIL admission grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_admission_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_admission_grants
BEGIN SELECT RAISE(ABORT,'release B DETAIL admission grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_admission_guard
BEFORE INSERT ON serial_pilot_release_b_detail_admissions
WHEN NEW.admitted_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.admission_token=NEW.admission_token OR a.operation_token IN (NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token IN (NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_authority p WHERE p.round_id=NEW.round_id
   AND p.detail_grant_digest=NEW.grant_digest AND p.detail_ready_digest=NEW.ready_digest
   AND (NEW.item_count=0 OR (p.raw_lease_token NOT IN (NEW.operation_token,NEW.lease_token)
     AND p.lease_token NOT IN (NEW.operation_token,NEW.lease_token) AND p.origin_claim_token NOT IN (NEW.operation_token,NEW.lease_token)))
   AND NEW.plan_json=(SELECT json_group_array(item_id) FROM
     (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
   AND (NEW.item_count=0 OR ((SELECT count(*) FROM expense_document_links link WHERE link.expense_id=p.expense_id
        AND link.relation_type='PRIMARY_PURCHASE_DOCUMENT')=1
     AND NOT EXISTS(SELECT 1 FROM expense_document_items item WHERE item.expense_id=p.expense_id
       AND (length(item.item_id) NOT BETWEEN 6 AND 133 OR substr(item.item_id,1,5)<>'item_'
         OR substr(item.item_id,6) GLOB '*[^a-zA-Z0-9_-]*' OR length(trim(item.description))=0
         OR NOT EXISTS(SELECT 1 FROM expense_document_links link WHERE link.expense_id=p.expense_id
           AND link.relation_type='PRIMARY_PURCHASE_DOCUMENT' AND link.document_id=item.document_id))))))
BEGIN SELECT RAISE(ABORT,'release B DETAIL admission unverified'); END;

-- First DETAIL reserves the same canonical 75-second gap and 52 units as RAW.
-- The empty FINAL cursor spends neither a new lease nor a pacing slot.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_admission_apply
AFTER INSERT ON serial_pilot_release_b_detail_admissions
WHEN NEW.item_count>0
BEGIN
 UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
   reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
   last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,'subsec')*1000) AS INTEGER),total_admissions=total_admissions+1
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i WHERE i.round_id=NEW.round_id
   AND i.spreadsheet_id=stable_sheet_pacing.spreadsheet_id
   AND stable_sheet_pacing.last_admission_ms=CAST(round(unixepoch(i.raw_admitted_at,'subsec')*1000) AS INTEGER)
   AND stable_sheet_pacing.window_minute=CAST(unixepoch(i.raw_admitted_at)/60 AS INTEGER)
   AND stable_sheet_pacing.reserved_units BETWEEN 52 AND i.pacing_limit)
   AND CAST(round(unixepoch(NEW.admitted_at,'subsec')*1000) AS INTEGER)-last_admission_ms>=75000
   AND (CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL pacing unapplied') END;
 UPDATE sync_jobs SET attempt_count=3,lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i WHERE i.round_id=NEW.round_id
    AND i.job_id=sync_jobs.job_id AND sync_jobs.status='PROCESSING' AND sync_jobs.attempt_count=2
    AND sync_jobs.last_error IS NULL AND sync_jobs.next_attempt_at IS NULL
    AND sync_jobs.lease_token=i.raw_lease_token AND sync_jobs.lease_until=i.raw_lease_until
    AND sync_jobs.updated_at=i.raw_admitted_at);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL job unapplied') END;
 UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i WHERE i.round_id=NEW.round_id
    AND i.spreadsheet_id=stable_workbook_claims.spreadsheet_id AND i.raw_operation_token=stable_workbook_claims.operation_token
    AND stable_workbook_claims.state='HELD' AND stable_workbook_claims.phase='SERIAL_PILOT_ADOPTED'
    AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
    AND stable_workbook_claims.notice_identity IS NULL AND stable_workbook_claims.updated_at=i.raw_admitted_at);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL claim unapplied') END;
 UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=NEW.admitted_at
 WHERE state='ADMITTED' AND verified_at IS NULL AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i
   WHERE i.round_id=NEW.round_id AND i.epoch_id=stable_recovery_operations.epoch_id
   AND i.raw_operation_token=stable_recovery_operations.operation_token AND i.raw_admitted_at=stable_recovery_operations.admitted_at);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL predecessor unapplied') END;
 INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
   SELECT NEW.operation_token,epoch_id,'ADMITTED',NEW.admitted_at
   FROM serial_pilot_release_b_detail_admission_intents WHERE round_id=NEW.round_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B DETAIL operation unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_admission_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_admissions
BEGIN SELECT RAISE(ABORT,'release B DETAIL admission immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_admission_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_admissions
BEGIN SELECT RAISE(ABORT,'release B DETAIL admission retained'); END;

-- No ordinary D1 path may hand off, write or release the DETAIL lease.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,'release B DETAIL claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a
  WHERE a.operation_token IS NOT NULL AND (a.operation_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid AND c.operation_token=a.operation_token)))
BEGIN SELECT RAISE(ABORT,'release B DETAIL claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release B DETAIL provider journal fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release B DETAIL provider marker fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release B DETAIL provider evidence fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,'release B DETAIL publication fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_job_update;
CREATE TRIGGER serial_pilot_release_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN sync_jobs s ON s.job_id=b.job_id
  WHERE s.rowid IN (OLD.rowid,NEW.rowid) OR b.job_id IN (OLD.job_id,NEW.job_id)
  OR (OLD.entity_type='EXPENSE' AND b.expense_id=OLD.entity_key AND b.source_version=OLD.entity_version)
  OR (NEW.entity_type='EXPENSE' AND b.expense_id=NEW.entity_key AND b.source_version=NEW.entity_version))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=0 AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status='PROCESSING' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases l WHERE l.job_id=OLD.job_id
     AND l.stage='DAILY' AND l.lease_token=NEW.lease_token AND l.lease_until=NEW.lease_until AND l.issued_at=NEW.updated_at))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=0 AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND OLD.last_error IS NULL AND NEW.status='REVIEW' AND NEW.attempt_count=0 AND NEW.lease_token IS NULL
   AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL AND NEW.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.job_id=OLD.job_id
     JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.state='ARMED'
     JOIN stable_workbook_claims c ON c.operation_token=b.claim_token AND c.spreadsheet_id=b.spreadsheet_id
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     WHERE p.parked_at=NEW.updated_at AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE epoch_id=p.c_epoch_id)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PROCESSING' AND OLD.attempt_count=1 AND NEW.attempt_count=1
   AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.status='PENDING'
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND NEW.last_error='ISSUE348_RELEASE_B_RAW_READY'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_scope b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id
     WHERE b.job_id=OLD.job_id AND b.lease_token=OLD.lease_token AND b.lease_until=OLD.lease_until
       AND r.verified_at=NEW.updated_at AND r.next_stage='EXPENSE_RAW'))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=1 AND OLD.last_error='ISSUE348_RELEASE_B_RAW_READY'
   AND OLD.next_attempt_at IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status='PROCESSING' AND NEW.attempt_count=2 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id AND r.verified_at=OLD.updated_at
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=r.round_id AND a.admitted_at=NEW.updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL
       AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
     WHERE b.job_id=OLD.job_id
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=a.operation_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status='PROCESSING' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_workbook_claims c
     ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.raw_operation_token AND c.state='HELD'
     AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     AND c.updated_at=i.raw_admitted_at WHERE i.job_id=OLD.job_id AND i.next_stage='DETAIL'
     AND i.raw_lease_token=OLD.lease_token AND i.raw_lease_until=OLD.lease_until AND i.raw_admitted_at=OLD.updated_at
     AND i.detail_lease_token=NEW.lease_token AND i.detail_lease_until=NEW.lease_until AND i.detail_admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN
  SELECT CASE WHEN NEW.status='PROCESSING' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,'release B job mutation fenced') END;
END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_claim_update;
CREATE TRIGGER serial_pilot_release_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_workbook_claims c ON c.operation_token=b.claim_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=c.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=b.round_id AND a.operation_token=c.operation_token)
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND NEW.created_at=OLD.created_at AND NEW.review_reason IS OLD.review_reason
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=NEW.updated_at
     JOIN stable_recovery_operations o ON o.epoch_id=b.epoch_id AND o.operation_token=b.claim_token
       AND o.state='ADMITTED' AND o.admitted_at=a.adopted_at
     WHERE b.claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id
        AND NEW.notice_stamp=b.origin_notice_stamp AND NEW.notice_identity=b.origin_notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_adoptions adopted ON adopted.round_id=b.round_id AND adopted.adopted_at=OLD.updated_at
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=b.round_id AND a.operation_token=NEW.operation_token
       AND a.admitted_at=NEW.updated_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='PROCESSING' AND j.attempt_count=2 AND j.updated_at=a.admitted_at
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE b.claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id
       AND OLD.notice_stamp=b.origin_notice_stamp AND OLD.notice_identity=b.origin_notice_identity
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=a.operation_token)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND OLD.notice_stamp IS NULL AND NEW.notice_stamp IS NULL
   AND OLD.notice_identity IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN sync_jobs j ON j.job_id=i.job_id
     AND j.status='PROCESSING' AND j.attempt_count=3 AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until
     AND j.updated_at=i.detail_admitted_at WHERE i.spreadsheet_id=OLD.spreadsheet_id AND i.next_stage='DETAIL'
     AND i.raw_operation_token=OLD.operation_token AND i.raw_admitted_at=OLD.updated_at
     AND i.detail_operation_token=NEW.operation_token AND i.detail_admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN SELECT RAISE(ABORT,'release B workbook claim retained'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_adoption_no_operation_update;
CREATE TRIGGER serial_pilot_release_b_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.claim_token IN (OLD.operation_token,NEW.operation_token) OR b.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state='ADMITTED' AND NEW.state='VERIFIED' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id AND r.verified_at=NEW.verified_at
     JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=OLD.admitted_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='PENDING' AND j.attempt_count=1
       AND j.last_error='ISSUE348_RELEASE_B_RAW_READY' AND j.updated_at=r.verified_at
       AND j.lease_token IS NULL AND j.lease_until IS NULL
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=a.adopted_at
       AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
     WHERE b.epoch_id=OLD.epoch_id AND b.claim_token=OLD.operation_token))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state='ADMITTED' AND OLD.verified_at IS NULL AND NEW.state='VERIFIED' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_workbook_claims c
     ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.detail_operation_token AND c.state='HELD'
     AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=i.detail_admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status='PROCESSING' AND j.attempt_count=3
       AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until AND j.updated_at=i.detail_admitted_at
     WHERE i.next_stage='DETAIL' AND i.epoch_id=OLD.epoch_id AND i.raw_operation_token=OLD.operation_token
       AND i.raw_admitted_at=OLD.admitted_at AND i.detail_admitted_at=NEW.verified_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_provider_fence;
CREATE TRIGGER serial_pilot_release_b_provider_fence
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.epoch_id=NEW.epoch_id OR b.claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
   JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=NEW.admitted_at
   JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=a.lease_token
   JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
     AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
   WHERE b.epoch_id=NEW.epoch_id AND b.claim_token=NEW.operation_token))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state='ADMITTED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=b.round_id AND a.operation_token=NEW.operation_token
       AND a.admitted_at=NEW.admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
       AND c.review_reason IS NULL AND c.updated_at=a.admitted_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='PROCESSING' AND j.attempt_count=2 AND j.updated_at=a.admitted_at
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE b.epoch_id=NEW.epoch_id))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state='ADMITTED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_recovery_operations prior
     ON prior.epoch_id=i.epoch_id AND prior.operation_token=i.raw_operation_token AND prior.admitted_at=i.raw_admitted_at
     AND prior.state='VERIFIED' AND prior.verified_at=i.detail_admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.detail_operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
       AND c.notice_identity IS NULL AND c.updated_at=i.detail_admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.updated_at=i.detail_admitted_at
       AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until
     WHERE i.next_stage='DETAIL' AND i.epoch_id=NEW.epoch_id
       AND i.detail_operation_token=NEW.operation_token AND i.detail_admitted_at=NEW.admitted_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

-- Check the complete applied guards while accepting Wrangler's layout changes.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_admission_integrity AS
WITH expected(type,name,tbl_name,definition) AS (VALUES
 ('view','serial_pilot_release_b_detail_ready_lineage','serial_pilot_release_b_detail_ready_lineage',
  'CREATE VIEW serial_pilot_release_b_detail_ready_lineage AS
SELECT p.round_id,p.spreadsheet_id,p.incident_fingerprint,p.job_id,p.expense_id,p.trace_id,p.source_version,p.source_revision,p.source_digest,p.posting_month,
  p.owner_grant_digest,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,p.raw_sheet_name,
  p.detail_sheet_id,p.detail_sheet_name,p.notice_style_digest,p.origin_notice_identity,p.origin_claim_token,p.lease_token,p.epoch_id,
  p.raw_operation_token,p.raw_lease_token,p.raw_lease_until,p.raw_admitted_at,p.pacing_limit,p.raw_proof_digest,p.raw_proof_verified_at,
  p.ledger_before_rows,p.ledger_write_mode,r.observation_digest AS detail_ready_digest,r.verified_at AS detail_ready_verified_at,
  a.ready_status AS detail_ready_status,a.ready_stamp AS detail_ready_stamp
FROM serial_pilot_release_b_raw_ready_lineage p
JOIN serial_pilot_release_b_raw_ready_results r ON r.round_id=p.round_id AND r.next_stage=''DETAIL''
  AND r.verified_at>=p.raw_proof_verified_at
JOIN serial_pilot_release_b_raw_ready_attempts a ON a.round_id=r.round_id AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_b_raw_ready_spends s ON s.round_id=r.round_id AND s.attempt_token=a.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_raw_ready_grants original ON original.grant_digest=a.grant_digest AND original.round_id=p.round_id
  AND original.mode=''DISPATCH'' AND original.owner_grant_digest=p.owner_grant_digest AND original.proof_digest=p.raw_proof_digest
  AND original.approved_at<=a.prepared_at AND s.started_at<original.expires_at
  AND (original.revoked_at IS NULL OR s.started_at<=original.revoked_at)
JOIN serial_pilot_release_b_raw_ready_grants observer ON observer.grant_digest=r.observation_grant_digest AND observer.round_id=p.round_id
  AND observer.mode=''OBSERVE'' AND observer.observer_attempt_token=a.attempt_token
  AND observer.owner_grant_digest=p.owner_grant_digest AND observer.proof_digest=p.raw_proof_digest
  AND s.started_at<=observer.approved_at AND observer.approved_at<=r.verified_at AND r.verified_at<observer.expires_at
  AND (observer.revoked_at IS NULL OR r.verified_at<=observer.revoked_at)'),
 ('view','serial_pilot_release_b_detail_admission_scope','serial_pilot_release_b_detail_admission_scope',
  'CREATE VIEW serial_pilot_release_b_detail_admission_scope AS
SELECT d.* FROM serial_pilot_release_b_detail_ready_lineage d
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_scope raw WHERE raw.round_id=d.round_id
  AND raw.raw_lease_token=d.raw_lease_token AND raw.raw_operation_token=d.raw_operation_token AND raw.raw_proof_digest=d.raw_proof_digest
  AND raw.raw_proof_verified_at=d.raw_proof_verified_at)
 AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=d.epoch_id AND o.state=''ADMITTED''
   AND o.operation_token<>d.raw_operation_token)
 AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.status=''PROCESSING'' AND j.job_id<>d.job_id)
 AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status=''PROCESSING'')'),
 ('view','serial_pilot_release_b_detail_admission_authority','serial_pilot_release_b_detail_admission_authority',
  'CREATE VIEW serial_pilot_release_b_detail_admission_authority AS
SELECT p.*,g.grant_digest AS detail_grant_digest,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,
  g.external_fence_digest AS detail_fence
FROM serial_pilot_release_b_detail_admission_scope p
JOIN serial_pilot_release_b_detail_admission_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.ready_digest=p.detail_ready_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_b_detail_admission_intents','serial_pilot_release_b_detail_admission_intents',
  'CREATE VIEW serial_pilot_release_b_detail_admission_intents AS
SELECT p.*,a.grant_digest AS detail_admission_grant_digest,a.admission_token AS detail_admission_token,a.plan_json,a.plan_digest,a.item_count,a.first_item_id,a.stage_index,a.next_stage,
  a.operation_token AS detail_operation_token,a.lease_token AS detail_lease_token,a.lease_until AS detail_lease_until,a.pacing_limit AS detail_pacing_limit,
  a.admitted_at AS detail_admitted_at,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,g.external_fence_digest AS detail_fence
FROM serial_pilot_release_b_detail_ready_lineage p
JOIN serial_pilot_release_b_detail_admissions a ON a.round_id=p.round_id AND a.ready_digest=p.detail_ready_digest
JOIN serial_pilot_release_b_detail_admission_grants g ON g.grant_digest=a.grant_digest AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.ready_digest=p.detail_ready_digest
  AND g.approved_at<=a.admitted_at AND a.admitted_at<g.expires_at
  AND (g.revoked_at IS NULL OR a.admitted_at<=g.revoked_at)'),
 ('view','serial_pilot_release_b_empty_detail_final_cursors','serial_pilot_release_b_empty_detail_final_cursors',
  'CREATE VIEW serial_pilot_release_b_empty_detail_final_cursors AS
SELECT round_id,detail_admission_grant_digest,detail_ready_digest,source_revision,source_digest,plan_digest,job_id,
  raw_operation_token,raw_lease_token,detail_admitted_at,next_stage
FROM serial_pilot_release_b_detail_admission_intents WHERE item_count=0 AND next_stage=''FINAL'''),
 ('trigger','serial_pilot_release_b_detail_admission_grant_guard','serial_pilot_release_b_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_admission_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.detail_ready_digest=NEW.ready_digest
   AND p.detail_ready_verified_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission grant unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_grant_update','serial_pilot_release_b_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_admission_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.ready_digest<>NEW.ready_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.approved_at<>NEW.approved_at
 OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_grant_no_delete','serial_pilot_release_b_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_admission_grants
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_guard','serial_pilot_release_b_detail_admissions',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_guard
BEFORE INSERT ON serial_pilot_release_b_detail_admissions
WHEN NEW.admitted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.admission_token=NEW.admission_token OR a.operation_token IN (NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token IN (NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token IN (NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_authority p WHERE p.round_id=NEW.round_id
   AND p.detail_grant_digest=NEW.grant_digest AND p.detail_ready_digest=NEW.ready_digest
   AND (NEW.item_count=0 OR (p.raw_lease_token NOT IN (NEW.operation_token,NEW.lease_token)
     AND p.lease_token NOT IN (NEW.operation_token,NEW.lease_token) AND p.origin_claim_token NOT IN (NEW.operation_token,NEW.lease_token)))
   AND NEW.plan_json=(SELECT json_group_array(item_id) FROM
     (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
   AND (NEW.item_count=0 OR ((SELECT count(*) FROM expense_document_links link WHERE link.expense_id=p.expense_id
        AND link.relation_type=''PRIMARY_PURCHASE_DOCUMENT'')=1
     AND NOT EXISTS(SELECT 1 FROM expense_document_items item WHERE item.expense_id=p.expense_id
       AND (length(item.item_id) NOT BETWEEN 6 AND 133 OR substr(item.item_id,1,5)<>''item_''
         OR substr(item.item_id,6) GLOB ''*[^a-zA-Z0-9_-]*'' OR length(trim(item.description))=0
         OR NOT EXISTS(SELECT 1 FROM expense_document_links link WHERE link.expense_id=p.expense_id
           AND link.relation_type=''PRIMARY_PURCHASE_DOCUMENT'' AND link.document_id=item.document_id))))))
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_apply','serial_pilot_release_b_detail_admissions',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_apply
AFTER INSERT ON serial_pilot_release_b_detail_admissions
WHEN NEW.item_count>0
BEGIN
 UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
   reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
   last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER),total_admissions=total_admissions+1
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i WHERE i.round_id=NEW.round_id
   AND i.spreadsheet_id=stable_sheet_pacing.spreadsheet_id
   AND stable_sheet_pacing.last_admission_ms=CAST(round(unixepoch(i.raw_admitted_at,''subsec'')*1000) AS INTEGER)
   AND stable_sheet_pacing.window_minute=CAST(unixepoch(i.raw_admitted_at)/60 AS INTEGER)
   AND stable_sheet_pacing.reserved_units BETWEEN 52 AND i.pacing_limit)
   AND CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER)-last_admission_ms>=75000
   AND (CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL pacing unapplied'') END;
 UPDATE sync_jobs SET attempt_count=3,lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i WHERE i.round_id=NEW.round_id
    AND i.job_id=sync_jobs.job_id AND sync_jobs.status=''PROCESSING'' AND sync_jobs.attempt_count=2
    AND sync_jobs.last_error IS NULL AND sync_jobs.next_attempt_at IS NULL
    AND sync_jobs.lease_token=i.raw_lease_token AND sync_jobs.lease_until=i.raw_lease_until
    AND sync_jobs.updated_at=i.raw_admitted_at);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL job unapplied'') END;
 UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,updated_at=NEW.admitted_at
 WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i WHERE i.round_id=NEW.round_id
    AND i.spreadsheet_id=stable_workbook_claims.spreadsheet_id AND i.raw_operation_token=stable_workbook_claims.operation_token
    AND stable_workbook_claims.state=''HELD'' AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED''
    AND stable_workbook_claims.review_reason IS NULL AND stable_workbook_claims.notice_stamp IS NULL
    AND stable_workbook_claims.notice_identity IS NULL AND stable_workbook_claims.updated_at=i.raw_admitted_at);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL claim unapplied'') END;
 UPDATE stable_recovery_operations SET state=''VERIFIED'',verified_at=NEW.admitted_at
 WHERE state=''ADMITTED'' AND verified_at IS NULL AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i
   WHERE i.round_id=NEW.round_id AND i.epoch_id=stable_recovery_operations.epoch_id
   AND i.raw_operation_token=stable_recovery_operations.operation_token AND i.raw_admitted_at=stable_recovery_operations.admitted_at);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL predecessor unapplied'') END;
 INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
   SELECT NEW.operation_token,epoch_id,''ADMITTED'',NEW.admitted_at
   FROM serial_pilot_release_b_detail_admission_intents WHERE round_id=NEW.round_id;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release B DETAIL operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_b_detail_admission_no_update','serial_pilot_release_b_detail_admissions',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_admissions
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission immutable''); END'),
 ('trigger','serial_pilot_release_b_detail_admission_no_delete','serial_pilot_release_b_detail_admissions',
  'CREATE TRIGGER serial_pilot_release_b_detail_admission_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_admissions
BEGIN SELECT RAISE(ABORT,''release B DETAIL admission retained''); END'),
 ('trigger','serial_pilot_release_b_detail_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_detail_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,''release B DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_claim_replace','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_detail_claim_replace
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a
  WHERE a.operation_token IS NOT NULL AND (a.operation_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid AND c.operation_token=a.operation_token)))
BEGIN SELECT RAISE(ABORT,''release B DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release B DETAIL provider journal fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release B DETAIL provider marker fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release B DETAIL provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_b_detail_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_b_detail_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions WHERE operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,''release B DETAIL publication fenced''); END'),
 ('trigger','serial_pilot_release_b_job_update','sync_jobs',
  'CREATE TRIGGER serial_pilot_release_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN sync_jobs s ON s.job_id=b.job_id
  WHERE s.rowid IN (OLD.rowid,NEW.rowid) OR b.job_id IN (OLD.job_id,NEW.job_id)
  OR (OLD.entity_type=''EXPENSE'' AND b.expense_id=OLD.entity_key AND b.source_version=OLD.entity_version)
  OR (NEW.entity_type=''EXPENSE'' AND b.expense_id=NEW.entity_key AND b.source_version=NEW.entity_version))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases l WHERE l.job_id=OLD.job_id
     AND l.stage=''DAILY'' AND l.lease_token=NEW.lease_token AND l.lease_until=NEW.lease_until AND l.issued_at=NEW.updated_at))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=0 AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND OLD.last_error IS NULL AND NEW.status=''REVIEW'' AND NEW.attempt_count=0 AND NEW.lease_token IS NULL
   AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL AND NEW.last_error=''ISSUE348_RELEASE_B_PARKED_UNADOPTED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.job_id=OLD.job_id
     JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.state=''ARMED''
     JOIN stable_workbook_claims c ON c.operation_token=b.claim_token AND c.spreadsheet_id=b.spreadsheet_id
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     WHERE p.parked_at=NEW.updated_at AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE epoch_id=p.c_epoch_id)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PROCESSING'' AND OLD.attempt_count=1 AND NEW.attempt_count=1
   AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.status=''PENDING''
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND NEW.last_error=''ISSUE348_RELEASE_B_RAW_READY''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_scope b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id
     WHERE b.job_id=OLD.job_id AND b.lease_token=OLD.lease_token AND b.lease_until=OLD.lease_until
       AND r.verified_at=NEW.updated_at AND r.next_stage=''EXPENSE_RAW''))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PENDING'' AND OLD.attempt_count=1 AND OLD.last_error=''ISSUE348_RELEASE_B_RAW_READY''
   AND OLD.next_attempt_at IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status=''PROCESSING'' AND NEW.attempt_count=2 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id AND r.verified_at=OLD.updated_at
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=r.round_id AND a.admitted_at=NEW.updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL
       AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
     WHERE b.job_id=OLD.job_id
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=a.operation_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.job_id=NEW.job_id AND OLD.entity_type=NEW.entity_type
   AND OLD.entity_key=NEW.entity_key AND OLD.entity_version=NEW.entity_version AND OLD.trace_id=NEW.trace_id
   AND OLD.status=''PROCESSING'' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_workbook_claims c
     ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.raw_operation_token AND c.state=''HELD''
     AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     AND c.updated_at=i.raw_admitted_at WHERE i.job_id=OLD.job_id AND i.next_stage=''DETAIL''
     AND i.raw_lease_token=OLD.lease_token AND i.raw_lease_until=OLD.lease_until AND i.raw_admitted_at=OLD.updated_at
     AND i.detail_lease_token=NEW.lease_token AND i.detail_lease_until=NEW.lease_until AND i.detail_admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN
  SELECT CASE WHEN NEW.status=''PROCESSING'' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,''release B job mutation fenced'') END;
END'),
 ('trigger','serial_pilot_release_b_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_b_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_workbook_claims c ON c.operation_token=b.claim_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=c.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=b.round_id AND a.operation_token=c.operation_token)
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND NEW.created_at=OLD.created_at AND NEW.review_reason IS OLD.review_reason
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=NEW.updated_at
     JOIN stable_recovery_operations o ON o.epoch_id=b.epoch_id AND o.operation_token=b.claim_token
       AND o.state=''ADMITTED'' AND o.admitted_at=a.adopted_at
     WHERE b.claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id
        AND NEW.notice_stamp=b.origin_notice_stamp AND NEW.notice_identity=b.origin_notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_adoptions adopted ON adopted.round_id=b.round_id AND adopted.adopted_at=OLD.updated_at
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=b.round_id AND a.operation_token=NEW.operation_token
       AND a.admitted_at=NEW.updated_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=a.admitted_at
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE b.claim_token=OLD.operation_token AND b.spreadsheet_id=OLD.spreadsheet_id
       AND OLD.notice_stamp=b.origin_notice_stamp AND OLD.notice_identity=b.origin_notice_identity
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=a.operation_token)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.created_at=OLD.created_at
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND OLD.notice_stamp IS NULL AND NEW.notice_stamp IS NULL
   AND OLD.notice_identity IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN sync_jobs j ON j.job_id=i.job_id
     AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until
     AND j.updated_at=i.detail_admitted_at WHERE i.spreadsheet_id=OLD.spreadsheet_id AND i.next_stage=''DETAIL''
     AND i.raw_operation_token=OLD.operation_token AND i.raw_admitted_at=OLD.updated_at
     AND i.detail_operation_token=NEW.operation_token AND i.detail_admitted_at=NEW.updated_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN SELECT RAISE(ABORT,''release B workbook claim retained''); END'),
 ('trigger','serial_pilot_release_b_adoption_no_operation_update','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_b_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.claim_token IN (OLD.operation_token,NEW.operation_token) OR b.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state=''ADMITTED'' AND NEW.state=''VERIFIED'' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_daily_ready_results r ON r.round_id=b.round_id AND r.verified_at=NEW.verified_at
     JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=OLD.admitted_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status=''PENDING'' AND j.attempt_count=1
       AND j.last_error=''ISSUE348_RELEASE_B_RAW_READY'' AND j.updated_at=r.verified_at
       AND j.lease_token IS NULL AND j.lease_until IS NULL
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=a.adopted_at
       AND c.notice_stamp=b.origin_notice_stamp AND c.notice_identity=b.origin_notice_identity
     WHERE b.epoch_id=OLD.epoch_id AND b.claim_token=OLD.operation_token))
 AND NOT (OLD.rowid=NEW.rowid AND OLD.operation_token=NEW.operation_token AND OLD.epoch_id=NEW.epoch_id
   AND OLD.state=''ADMITTED'' AND OLD.verified_at IS NULL AND NEW.state=''VERIFIED'' AND OLD.admitted_at=NEW.admitted_at
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_workbook_claims c
     ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.detail_operation_token AND c.state=''HELD''
     AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.updated_at=i.detail_admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=3
       AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until AND j.updated_at=i.detail_admitted_at
     WHERE i.next_stage=''DETAIL'' AND i.epoch_id=OLD.epoch_id AND i.raw_operation_token=OLD.operation_token
       AND i.raw_admitted_at=OLD.admitted_at AND i.detail_admitted_at=NEW.verified_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN SELECT RAISE(ABORT,''release B provider operation fenced''); END'),
 ('trigger','serial_pilot_release_b_provider_fence','stable_recovery_operations',
  'CREATE TRIGGER serial_pilot_release_b_provider_fence
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
  WHERE b.epoch_id=NEW.epoch_id OR b.claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admissions a WHERE a.round_id=b.round_id AND a.operation_token=NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=b.epoch_id OR o.operation_token=b.claim_token)))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
   JOIN serial_pilot_release_b_adoptions a ON a.round_id=b.round_id AND a.adopted_at=NEW.admitted_at
   JOIN serial_pilot_release_b_first_leases l ON l.round_id=b.round_id AND l.lease_token=a.lease_token
   JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=b.claim_token
     AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
   WHERE b.epoch_id=NEW.epoch_id AND b.claim_token=NEW.operation_token))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
     JOIN serial_pilot_release_b_raw_admissions a ON a.round_id=b.round_id AND a.operation_token=NEW.operation_token
       AND a.admitted_at=NEW.admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
       AND c.review_reason IS NULL AND c.updated_at=a.admitted_at
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status=''PROCESSING'' AND j.attempt_count=2 AND j.updated_at=a.admitted_at
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     WHERE b.epoch_id=NEW.epoch_id))
 AND NOT (NEW.state=''ADMITTED'' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state=''ADMITTED''))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_intents i JOIN stable_recovery_operations prior
     ON prior.epoch_id=i.epoch_id AND prior.operation_token=i.raw_operation_token AND prior.admitted_at=i.raw_admitted_at
     AND prior.state=''VERIFIED'' AND prior.verified_at=i.detail_admitted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.detail_operation_token
       AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
       AND c.notice_identity IS NULL AND c.updated_at=i.detail_admitted_at
     JOIN sync_jobs j ON j.job_id=i.job_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.updated_at=i.detail_admitted_at
       AND j.lease_token=i.detail_lease_token AND j.lease_until=i.detail_lease_until
     WHERE i.next_stage=''DETAIL'' AND i.epoch_id=NEW.epoch_id
       AND i.detail_operation_token=NEW.operation_token AND i.detail_admitted_at=NEW.admitted_at)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity))
BEGIN SELECT RAISE(ABORT,''release B provider operation fenced''); END')
), programs AS (
  SELECT 1 AS expected,type,name,tbl_name,definition FROM expected
  UNION ALL SELECT 0,type,name,tbl_name,sql FROM sqlite_schema WHERE name IN (SELECT name FROM expected)
), normalized AS (
  SELECT expected,type,name,tbl_name,
    trim(replace(replace(replace(replace(replace(replace(definition,char(13),' '),char(10),' '),char(9),' '),'  ',' '),'  ',' '),'  ',' ')) AS definition
  FROM programs
)
SELECT verified FROM serial_pilot_release_b_raw_ready_integrity
WHERE NOT EXISTS(SELECT 1 FROM normalized e WHERE e.expected=1 AND NOT EXISTS(
  SELECT 1 FROM normalized s WHERE s.expected=0 AND s.type=e.type AND s.name=e.name AND s.tbl_name=e.tbl_name
    AND s.definition=e.definition));
