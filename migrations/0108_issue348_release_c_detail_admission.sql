-- Seal C's original order. Spend pacing and change ownership only for ordinal one.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_admission_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ready_results(round_id),
  c_job_id TEXT NOT NULL,
  ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ready_results(ready_digest),
  raw_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  raw_lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_plans (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ready_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_admission_grants(grant_digest),
  ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ready_results(ready_digest),
  admission_token TEXT NOT NULL UNIQUE CHECK(length(admission_token)=36),
  plan_json TEXT NOT NULL CHECK(json_valid(plan_json) AND json_type(plan_json)='array' AND length(plan_json)<=68001),
  plan_digest TEXT NOT NULL UNIQUE CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  receipt_digest TEXT NOT NULL UNIQUE CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB '*[^a-f0-9]*'),
  item_count INTEGER GENERATED ALWAYS AS (json_array_length(plan_json)) STORED,
  first_item_id TEXT GENERATED ALWAYS AS (json_extract(plan_json,'$[0]')) STORED,
  stage_index INTEGER GENERATED ALWAYS AS (CASE WHEN item_count>0 THEN 1 END) STORED,
  next_stage TEXT GENERATED ALWAYS AS (CASE WHEN item_count>0 THEN 'DETAIL' ELSE 'FINAL' END) STORED,
  operation_token TEXT UNIQUE,
  lease_token TEXT UNIQUE,
  pacing_limit INTEGER,
  pacing_total_admissions INTEGER,
  admitted_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',admitted_at) IS admitted_at),
  lease_until TEXT,
  CHECK((item_count=0 AND first_item_id IS NULL AND operation_token IS NULL AND lease_token IS NULL
      AND pacing_limit IS NULL AND pacing_total_admissions IS NULL AND lease_until IS NULL)
    OR (item_count BETWEEN 1 AND 500 AND json_type(plan_json,'$[0]')='text'
      AND operation_token IS NOT NULL AND length(operation_token)=36 AND operation_token<>admission_token
      AND lease_token IS NOT NULL AND length(lease_token)=36 AND lease_token NOT IN (operation_token,admission_token)
      AND pacing_limit IS NOT NULL AND pacing_limit BETWEEN 52 AND 60 AND pacing_total_admissions IS NOT NULL
      AND pacing_total_admissions>2
      AND lease_until IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',admitted_at,'+15 minutes') IS lease_until))
) STRICT;

-- Keep the large immutable Ready view correlated to the already checked live hold.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_admission_scope AS
SELECT h.*,r.ready_digest AS raw_ready_digest,r.verified_at AS raw_ready_verified_at,
  t.ready_status AS raw_ready_status,t.ready_stamp AS raw_ready_stamp
FROM serial_pilot_release_c_raw_ready_hold h
JOIN serial_pilot_release_c_raw_ready_results r ON r.round_id=h.round_id AND r.next_stage='DETAIL'
JOIN serial_pilot_release_c_raw_ready_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive p WHERE p.round_id=h.round_id
  AND p.spreadsheet_id=h.spreadsheet_id AND p.raw_ready_digest=r.ready_digest AND p.raw_proof_digest=h.raw_proof_digest
  AND p.raw_operation_token=h.raw_operation_token AND p.raw_lease_token=h.raw_lease_token AND p.raw_ready_dispatch_token=r.dispatch_token);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_admission_authority AS
SELECT p.*,g.grant_digest AS detail_grant_digest,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,
  g.external_fence_digest AS detail_fence
FROM serial_pilot_release_c_detail_admission_scope p
JOIN serial_pilot_release_c_detail_admission_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id
  AND g.ready_digest=p.raw_ready_digest AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND g.approved_at>=p.raw_ready_verified_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans r WHERE r.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Shallow lineage for all four checked mutations; this does not depend on the
-- old live job or workbook claim after the atomic handoff starts.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_transition AS
SELECT plan.*,b.spreadsheet_id,b.incident_fingerprint,b.posting_month,b.origin_notice_identity,b.notice_style_digest,
  reserved.c_job_id,reserved.c_expense_id,reserved.c_epoch_id,reserved.c_claim_token,reserved.c_source_revision,
  reserved.c_source_digest,reserved.reserved_at,origin.c_trace_id,
  raw.operation_token AS raw_operation_token,raw.lease_token AS raw_lease_token,raw.lease_until AS raw_lease_until,
  raw.admitted_at AS raw_admitted_at,raw.receipt_digest AS raw_receipt_digest,raw.pacing_total_admissions AS raw_pacing_total_admissions,
  CAST(round(unixepoch(raw.admitted_at,'subsec')*1000) AS INTEGER) AS raw_pacing_admitted_ms,
  paused.verified_at AS raw_pause_verified_at,t.pause_stamp AS raw_pause_stamp,paused.pause_digest AS raw_pause_digest,
  r.verified_at AS raw_ready_verified_at,ready.ready_status AS raw_ready_status,ready.ready_stamp AS raw_ready_stamp,
  q.proof_digest AS raw_proof_digest,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,g.external_fence_digest AS detail_fence
FROM serial_pilot_release_c_detail_plans plan
JOIN serial_pilot_release_c_detail_admission_grants g ON g.grant_digest=plan.grant_digest AND g.round_id=plan.round_id
  AND g.ready_digest=plan.ready_digest AND g.approved_at<=plan.admitted_at AND plan.admitted_at<g.expires_at
  AND (g.revoked_at IS NULL OR plan.admitted_at<=g.revoked_at)
JOIN serial_pilot_release_c_raw_ready_results r ON r.round_id=plan.round_id AND r.ready_digest=plan.ready_digest
  AND r.next_stage='DETAIL' AND r.verified_at<=g.approved_at
JOIN serial_pilot_release_c_raw_ready_attempts ready ON ready.round_id=r.round_id AND ready.attempt_token=r.attempt_token
JOIN serial_pilot_release_c_raw_proofs q ON q.round_id=r.round_id AND q.verified_at<=ready.prepared_at
JOIN serial_pilot_release_c_raw_admissions raw ON raw.round_id=r.round_id
  AND raw.operation_token=g.raw_operation_token AND raw.lease_token=g.raw_lease_token
JOIN serial_pilot_release_c_raw_pause_results paused ON paused.round_id=raw.round_id AND raw.admitted_at<=paused.verified_at
  AND paused.verified_at<=q.verified_at
JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=paused.round_id AND t.attempt_token=paused.attempt_token
JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_job_id=g.c_job_id
JOIN serial_pilot_release_c_after_b_grants origin ON origin.grant_digest=reserved.grant_digest AND origin.round_id=reserved.round_id
  AND origin.c_job_id=reserved.c_job_id AND origin.c_expense_id=reserved.c_expense_id
JOIN serial_pilot_release_b_reservations b ON b.round_id=reserved.round_id;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_order AS
SELECT p.round_id,p.ready_digest,p.plan_digest,p.receipt_digest,CAST(i.key AS INTEGER)+1 AS stage_index,i.value AS item_id
FROM serial_pilot_release_c_detail_transition p JOIN json_each(p.plan_json) i
WHERE i.type='text';

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_initial AS
SELECT p.*
FROM serial_pilot_release_c_detail_transition p
WHERE p.next_stage='DETAIL'
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id AND s.fingerprint=p.incident_fingerprint
      AND s.source_revision=p.c_source_revision)
  AND p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state='VERIFIED' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
    AND c.notice_identity IS NULL AND c.created_at=p.reserved_at AND c.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_empty_detail_final_cursors AS
SELECT t.*
FROM serial_pilot_release_c_detail_transition t
WHERE t.next_stage='FINAL'
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_scope p WHERE p.round_id=t.round_id
    AND p.raw_ready_digest=t.ready_digest AND p.raw_operation_token=t.raw_operation_token AND p.raw_lease_token=t.raw_lease_token);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_admission_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_admission_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_scope p WHERE p.round_id=NEW.round_id
   AND p.c_job_id=NEW.c_job_id AND p.raw_ready_digest=NEW.ready_digest AND p.raw_ready_verified_at<=NEW.approved_at
   AND p.raw_operation_token=NEW.raw_operation_token AND p.raw_lease_token=NEW.raw_lease_token
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans r WHERE r.round_id=p.round_id))
BEGIN SELECT RAISE(ABORT,'release C DETAIL grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_admission_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_admission_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.ready_digest<>NEW.ready_digest OR OLD.raw_operation_token<>NEW.raw_operation_token OR OLD.raw_lease_token<>NEW.raw_lease_token
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
 OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C DETAIL grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_admission_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_admission_grants
BEGIN SELECT RAISE(ABORT,'release C DETAIL grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_admission_guard
BEFORE INSERT ON serial_pilot_release_c_detail_plans
WHEN NEW.admitted_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.plan_digest=NEW.plan_digest OR a.receipt_digest=NEW.receipt_digest)
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_authority p WHERE p.round_id=NEW.round_id
   AND p.detail_grant_digest=NEW.grant_digest AND p.raw_ready_digest=NEW.ready_digest
   AND (NEW.item_count=0 OR NEW.pacing_total_admissions=p.raw_pacing_total_admissions+1)
   AND NEW.plan_json=(SELECT json_group_array(item_id) FROM
     (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
   AND (NEW.item_count=0 OR ((SELECT count(*) FROM expense_document_links link WHERE link.expense_id=p.c_expense_id
        AND link.relation_type='PRIMARY_PURCHASE_DOCUMENT')=1
     AND NOT EXISTS(SELECT 1 FROM expense_document_items item WHERE item.expense_id=p.c_expense_id
       AND (length(item.item_id) NOT BETWEEN 6 AND 133 OR substr(item.item_id,1,5)<>'item_'
         OR substr(item.item_id,6) GLOB '*[^a-zA-Z0-9_-]*' OR length(trim(item.description))=0
         OR NOT EXISTS(SELECT 1 FROM expense_document_links link WHERE link.expense_id=p.c_expense_id
           AND link.relation_type='PRIMARY_PURCHASE_DOCUMENT' AND link.document_id=item.document_id))))))
BEGIN SELECT RAISE(ABORT,'release C DETAIL admission unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_admission_apply
AFTER INSERT ON serial_pilot_release_c_detail_plans
WHEN NEW.item_count>0
BEGIN
  UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
    reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
    last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,'subsec')*1000) AS INTEGER),total_admissions=total_admissions+1
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id
      AND stable_sheet_pacing.spreadsheet_id=t.spreadsheet_id AND stable_sheet_pacing.last_admission_ms=t.raw_pacing_admitted_ms
      AND stable_sheet_pacing.window_minute=CAST(unixepoch(t.raw_admitted_at)/60 AS INTEGER)
      AND stable_sheet_pacing.total_admissions=t.raw_pacing_total_admissions AND stable_sheet_pacing.reserved_units=52
      AND CAST(round(unixepoch(NEW.admitted_at,'subsec')*1000) AS INTEGER)-stable_sheet_pacing.last_admission_ms>=75000
      AND (CASE WHEN stable_sheet_pacing.window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER)
        THEN stable_sheet_pacing.reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL pacing unapplied') END;
  UPDATE sync_jobs SET attempt_count=3,lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id AND sync_jobs.job_id=t.c_job_id
      AND sync_jobs.status='PROCESSING' AND sync_jobs.attempt_count=2 AND sync_jobs.last_error IS NULL AND sync_jobs.next_attempt_at IS NULL
      AND sync_jobs.lease_token=t.raw_lease_token AND sync_jobs.lease_until=t.raw_lease_until AND sync_jobs.updated_at=t.raw_admitted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL lease unapplied') END;
  UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,notice_stamp=NULL,notice_identity=NULL,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id AND stable_workbook_claims.spreadsheet_id=t.spreadsheet_id
      AND stable_workbook_claims.operation_token=t.raw_operation_token AND stable_workbook_claims.state='HELD'
      AND stable_workbook_claims.phase='SERIAL_PILOT_ADOPTED' AND stable_workbook_claims.review_reason IS NULL
      AND stable_workbook_claims.notice_stamp=t.raw_pause_stamp AND stable_workbook_claims.notice_identity=t.origin_notice_identity
      AND stable_workbook_claims.created_at=t.reserved_at AND stable_workbook_claims.updated_at=t.raw_pause_verified_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL claim unapplied') END;
  UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=NEW.admitted_at
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id AND stable_recovery_operations.epoch_id=t.c_epoch_id
      AND stable_recovery_operations.operation_token=t.raw_operation_token AND stable_recovery_operations.state='ADMITTED'
      AND stable_recovery_operations.admitted_at=t.raw_admitted_at AND stable_recovery_operations.verified_at IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL predecessor unapplied') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT NEW.operation_token,t.c_epoch_id,'ADMITTED',NEW.admitted_at FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL operation unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_admission_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_plans
BEGIN SELECT RAISE(ABORT,'release C DETAIL plan immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_admission_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_plans
BEGIN SELECT RAISE(ABORT,'release C DETAIL plan immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans a WHERE a.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=a.operation_token
    AND (c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id)))
BEGIN SELECT RAISE(ABORT,'release C DETAIL claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_detail_plans a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
BEGIN SELECT RAISE(ABORT,'release C DETAIL claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,'release C DETAIL claim fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_job_update;
CREATE TRIGGER serial_pilot_release_c_after_b_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type='EXPENSE' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type='EXPENSE' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=0 AND OLD.last_error IS NULL AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL
   AND NEW.status='PROCESSING' AND NEW.attempt_count=1 AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state='HELD'
       AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_job_id=OLD.job_id AND p.c_expense_id=OLD.entity_key AND original.c_trace_id=OLD.trace_id AND OLD.updated_at=original.c_updated_at
       AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.adopted_at=NEW.updated_at
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.operation_token=a.c_claim_token OR o.epoch_id=a.c_epoch_id)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type='EXPENSE' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status='PROCESSING' AND OLD.attempt_count=1 AND OLD.last_error IS NULL AND OLD.next_attempt_at IS NULL
   AND NEW.status='PENDING' AND NEW.attempt_count=1 AND NEW.last_error='ISSUE348_RELEASE_C_RAW_READY'
   AND NEW.lease_token IS NULL AND NEW.lease_until IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id AND a.c_job_id=OLD.job_id
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest AND original.c_trace_id=OLD.trace_id
     JOIN stable_recovery_operations o ON o.epoch_id=a.c_epoch_id AND o.operation_token=a.c_claim_token
       AND o.state='ADMITTED' AND o.admitted_at=a.adopted_at AND o.verified_at IS NULL
     WHERE a.lease_token=OLD.lease_token AND a.lease_until=OLD.lease_until AND a.adopted_at=OLD.updated_at
       AND r.verified_at=NEW.updated_at AND r.next_stage='EXPENSE_RAW'))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type='EXPENSE' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status='PENDING' AND OLD.attempt_count=1 AND OLD.last_error='ISSUE348_RELEASE_C_RAW_READY' AND OLD.next_attempt_at IS NULL
   AND OLD.lease_token IS NULL AND OLD.lease_until IS NULL AND NEW.status='PROCESSING' AND NEW.attempt_count=2
   AND NEW.last_error IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=a.adopted_at
     WHERE a.c_job_id=OLD.job_id AND a.c_expense_id=OLD.entity_key AND a.c_trace_id=OLD.trace_id
       AND a.ready_at=OLD.updated_at AND a.lease_token=NEW.lease_token AND a.lease_until=NEW.lease_until AND a.admitted_at=NEW.updated_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type='EXPENSE' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status='PROCESSING' AND NEW.status=OLD.status AND OLD.attempt_count=2 AND NEW.attempt_count=3
   AND OLD.last_error IS NULL AND NEW.last_error IS NULL AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.raw_operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=t.raw_pause_verified_at
       AND c.notice_stamp=t.raw_pause_stamp AND c.notice_identity=t.origin_notice_identity
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.pacing_total_admissions
       AND s.last_admission_ms=CAST(round(unixepoch(t.admitted_at,'subsec')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.next_stage='DETAIL' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND t.raw_lease_token=OLD.lease_token AND t.raw_lease_until=OLD.lease_until AND t.raw_admitted_at=OLD.updated_at
       AND t.lease_token=NEW.lease_token AND t.lease_until=NEW.lease_until AND t.admitted_at=NEW.updated_at))
BEGIN SELECT RAISE(ABORT,'RELEASE_B_QUEUE_FENCED'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_raw_claim_update;
CREATE TRIGGER serial_pilot_release_c_raw_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_raw_admissions a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_results r
     JOIN serial_pilot_release_c_raw_admissions a ON a.round_id=r.round_id AND a.operation_token=OLD.operation_token
     JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN serial_pilot_release_c_after_b_adoptions origin ON origin.round_id=r.round_id
     JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_claim_token=origin.c_claim_token
       AND reserved.reserved_at=OLD.created_at
     JOIN sync_jobs j ON j.job_id=origin.c_job_id AND j.status='PROCESSING' AND j.attempt_count=2
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.admitted_at
     JOIN stable_recovery_operations o ON o.epoch_id=origin.c_epoch_id AND o.operation_token=a.operation_token
       AND o.state='ADMITTED' AND o.admitted_at=a.admitted_at AND o.verified_at IS NULL
     WHERE a.admitted_at=OLD.updated_at AND r.verified_at=NEW.updated_at AND t.pause_stamp=NEW.notice_stamp
       AND b.origin_notice_identity=NEW.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state='HELD' AND NEW.state=OLD.state
   AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status='PROCESSING' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state='ADMITTED' AND o.admitted_at=t.raw_admitted_at AND o.verified_at IS NULL
     WHERE t.next_stage='DETAIL' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.raw_operation_token=OLD.operation_token
       AND t.operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.raw_pause_verified_at=OLD.updated_at
       AND t.admitted_at=NEW.updated_at AND t.raw_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,'release C RAW claim fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_adoption_no_operation_update;
CREATE TRIGGER serial_pilot_release_c_after_b_adoption_no_operation_update
BEFORE UPDATE ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p
  WHERE p.c_epoch_id IN (OLD.epoch_id,NEW.epoch_id) OR p.c_claim_token IN (OLD.operation_token,NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (p.c_epoch_id=o.epoch_id OR p.c_claim_token=o.operation_token)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state='ADMITTED' AND OLD.verified_at IS NULL AND NEW.state='VERIFIED'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r
     JOIN serial_pilot_release_c_after_b_adoptions a ON a.round_id=r.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status='PENDING' AND j.attempt_count=1
       AND j.last_error='ISSUE348_RELEASE_C_RAW_READY' AND j.updated_at=r.verified_at
       AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
     WHERE a.c_claim_token=OLD.operation_token AND a.c_epoch_id=OLD.epoch_id AND a.adopted_at=OLD.admitted_at
       AND r.verified_at=NEW.verified_at AND r.next_stage='EXPENSE_RAW'))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state='ADMITTED' AND OLD.verified_at IS NULL AND NEW.state='VERIFIED'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status='PROCESSING' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     WHERE t.next_stage='DETAIL' AND t.raw_operation_token=OLD.operation_token AND t.c_epoch_id=OLD.epoch_id
       AND t.raw_admitted_at=OLD.admitted_at AND t.admitted_at=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,'release C provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_after_b_no_operation;
CREATE TRIGGER serial_pilot_release_c_after_b_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations p WHERE p.c_epoch_id=NEW.epoch_id OR p.c_claim_token=NEW.operation_token
    OR EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid
      AND (o.epoch_id=p.c_epoch_id OR o.operation_token=p.c_claim_token)))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o
     WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token OR o.epoch_id=NEW.epoch_id)
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions a
     JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=a.round_id AND p.c_claim_token=a.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status='PROCESSING' AND j.attempt_count=1
       AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until AND j.updated_at=a.adopted_at
     JOIN stable_workbook_claims c ON c.spreadsheet_id=b.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state='HELD'
       AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL
       AND c.created_at=p.reserved_at AND c.updated_at=p.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.c_claim_token=NEW.operation_token AND a.adopted_at=NEW.admitted_at))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
      OR (o.epoch_id=NEW.epoch_id AND o.state='ADMITTED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_transition a
     JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.status='PROCESSING' AND j.attempt_count=2
       AND j.updated_at=a.admitted_at AND j.lease_token=a.lease_token AND j.lease_until=a.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=a.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=a.reserved_at
     WHERE a.c_epoch_id=NEW.epoch_id AND a.operation_token=NEW.operation_token AND a.admitted_at=NEW.admitted_at))
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state='ADMITTED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_transition t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status='PROCESSING' AND j.attempt_count=3
       AND j.updated_at=t.admitted_at AND j.lease_token=t.lease_token AND j.lease_until=t.lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=t.admitted_at
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.review_reason IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.raw_operation_token
       AND o.state='VERIFIED' AND o.admitted_at=t.raw_admitted_at AND o.verified_at=t.admitted_at
     WHERE t.next_stage='DETAIL' AND t.c_epoch_id=NEW.epoch_id AND t.operation_token=NEW.operation_token AND t.admitted_at=NEW.admitted_at))
BEGIN SELECT RAISE(ABORT,'release C provider operation fenced'); END;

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
  AND (g.revoked_at IS NULL OR a.adopted_at<=g.revoked_at)'),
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
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.round_id=NEW.round_id OR g.c_claim_token=NEW.c_claim_token) AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_scope p WHERE p.round_id=NEW.round_id AND p.c_job_id=NEW.c_job_id
   AND p.c_claim_token=NEW.c_claim_token AND p.c_epoch_id=NEW.c_epoch_id AND p.receipt_digest=NEW.reservation_digest
   AND p.c_pause_digest=NEW.pause_digest AND p.c_source_revision=NEW.c_source_revision AND p.c_source_digest=NEW.c_source_digest
   AND p.c_pause_verified_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption grant unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_grant_update','serial_pilot_release_c_after_b_adoption_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_grant_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_adoption_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.c_job_id<>NEW.c_job_id OR OLD.c_claim_token<>NEW.c_claim_token OR OLD.c_epoch_id<>NEW.c_epoch_id
 OR OLD.reservation_digest<>NEW.reservation_digest OR OLD.pause_digest<>NEW.pause_digest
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
WHEN NEW.adopted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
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
BEGIN SELECT RAISE(ABORT,''release completed-B C adoption unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_adoption_apply','serial_pilot_release_c_after_b_adoptions',
  'CREATE TRIGGER serial_pilot_release_c_after_b_adoption_apply
AFTER INSERT ON serial_pilot_release_c_after_b_adoptions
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

DROP VIEW IF EXISTS serial_pilot_release_c_daily_ready_catalogue;
CREATE VIEW serial_pilot_release_c_daily_ready_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_daily_ready_grants','serial_pilot_release_c_daily_ready_grants',
  'CREATE TABLE serial_pilot_release_c_daily_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_proofs(round_id),
  proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_daily_proofs(proof_digest),
  adoption_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(adoption_digest),
  lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_after_b_adoptions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_daily_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('table','serial_pilot_release_c_daily_ready_attempts','serial_pilot_release_c_daily_ready_attempts',
  'CREATE TABLE serial_pilot_release_c_daily_ready_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_daily_proofs(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN (''พร้อมแก้ไข'',''พร้อมแก้ไข • มีรายการรอตรวจ'')),
  ready_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('table','serial_pilot_release_c_daily_ready_spends','serial_pilot_release_c_daily_ready_spends',
  'CREATE TABLE serial_pilot_release_c_daily_ready_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_daily_ready_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('table','serial_pilot_release_c_daily_ready_results','serial_pilot_release_c_daily_ready_results',
  'CREATE TABLE serial_pilot_release_c_daily_ready_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_daily_ready_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_daily_ready_grants(grant_digest),
  ready_digest TEXT NOT NULL UNIQUE CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB ''*[^a-f0-9]*''),
  next_stage TEXT NOT NULL CHECK(next_stage=''EXPENSE_RAW''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_daily_ready_scope','serial_pilot_release_c_daily_ready_scope',
  'CREATE VIEW serial_pilot_release_c_daily_ready_scope AS
SELECT a.*,CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
  THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_c_daily_proof_positive a
JOIN serial_pilot_rounds r ON r.round_id=a.round_id AND r.state=''OPEN''
JOIN serial_pilot_release_round_scopes sc ON sc.round_id=a.round_id AND sc.spreadsheet_id=a.spreadsheet_id
  AND sc.fingerprint=a.incident_fingerprint AND sc.source_revision=a.c_source_revision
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
WHERE a.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=a.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>a.c_job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=a.c_expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||a.c_expense_id||'':1'',''EXPENSE:''||a.c_expense_id||'':2''))
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=a.c_expense_id AND q.spreadsheet_id=a.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.rowid<>a.journal_rowid AND (q.operation_token=a.c_claim_token OR
    (q.entity_type=''EXPENSE'' AND (q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>a.marker_rowid AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.rowid<>a.evidence_rowid AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE'' AND
    (q.operation_token=a.c_claim_token OR q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=a.c_expense_id OR substr(q.entity_key,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.operation_token=a.c_claim_token OR
    q.entity_id=a.c_expense_id OR substr(q.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=a.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=a.c_expense_id
    OR (q.spreadsheet_id=a.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=a.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_daily_ready_authority','serial_pilot_release_c_daily_ready_authority',
  'CREATE VIEW serial_pilot_release_c_daily_ready_authority AS
SELECT a.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_c_daily_ready_scope a
JOIN serial_pilot_release_c_daily_ready_grants g ON g.round_id=a.round_id AND g.proof_digest=a.proof_digest
  AND g.adoption_digest=a.adoption_digest AND g.lease_token=a.lease_token AND a.verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_daily_ready_spent','serial_pilot_release_c_daily_ready_spent',
  'CREATE VIEW serial_pilot_release_c_daily_ready_spent AS
SELECT a.round_id,a.attempt_token,a.ready_status,a.ready_stamp,a.request_body,a.request_digest,a.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.proof_digest,g.adoption_digest,g.lease_token,g.approved_at AS dispatch_approved_at
FROM serial_pilot_release_c_daily_ready_attempts a
JOIN serial_pilot_release_c_daily_ready_spends s ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token
  AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_c_daily_ready_grants g ON g.grant_digest=a.grant_digest AND g.round_id=a.round_id AND g.mode=''DISPATCH''
  AND g.approved_at<=a.prepared_at AND s.started_at<g.expires_at AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_daily_ready_positive','serial_pilot_release_c_daily_ready_positive',
  'CREATE VIEW serial_pilot_release_c_daily_ready_positive AS
SELECT a.*,s.attempt_token AS c_ready_attempt_token,s.dispatch_token AS c_ready_dispatch_token,
  s.ready_status AS c_ready_status,s.ready_stamp AS c_ready_stamp,s.request_body AS c_ready_request_body,s.request_digest AS c_ready_request_digest,
  s.dispatch_grant_digest AS c_ready_dispatch_grant_digest,s.dispatch_fence AS c_ready_dispatch_fence,
  g.grant_digest AS c_ready_observer_grant_digest,g.external_fence_digest AS c_ready_observer_fence,
  r.ready_digest AS c_ready_digest,r.verified_at AS c_ready_verified_at,r.next_stage AS c_ready_next_stage
FROM serial_pilot_release_c_daily_proof_positive a
JOIN serial_pilot_release_c_daily_ready_results r ON r.round_id=a.round_id
JOIN serial_pilot_release_c_daily_ready_spent s ON s.round_id=a.round_id AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.proof_digest=a.proof_digest AND s.adoption_digest=a.adoption_digest
  AND s.lease_token=a.lease_token AND a.verified_at<=s.dispatch_approved_at
JOIN serial_pilot_release_c_daily_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.round_id=a.round_id
  AND g.proof_digest=a.proof_digest AND g.adoption_digest=a.adoption_digest AND g.lease_token=a.lease_token
  AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token AND s.started_at<=g.approved_at
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_daily_ready_cursor','serial_pilot_release_c_daily_ready_cursor',
  'CREATE VIEW serial_pilot_release_c_daily_ready_cursor AS
SELECT a.* FROM serial_pilot_release_c_daily_ready_positive a
JOIN serial_pilot_rounds r ON r.round_id=a.round_id AND r.state=''OPEN''
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=a.c_source_revision
JOIN stable_recovery_epochs e ON e.epoch_id=a.c_epoch_id AND e.spreadsheet_id=a.spreadsheet_id AND e.state=''ARMED''
  AND e.target_type=''EXPENSE'' AND e.target_key=a.c_expense_id AND e.target_version=1
JOIN stable_recovery_operations o ON o.operation_token=a.c_claim_token AND o.epoch_id=a.c_epoch_id AND o.state=''VERIFIED''
  AND o.admitted_at=a.adopted_at AND o.verified_at=a.c_ready_verified_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=a.spreadsheet_id AND c.operation_token=a.c_claim_token AND c.state=''HELD''
  AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.updated_at=a.adopted_at
  AND c.notice_stamp=a.c_pause_stamp AND c.notice_identity=a.origin_notice_identity
JOIN sync_jobs j ON j.job_id=a.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=a.c_expense_id AND j.entity_version=1
  AND j.trace_id=a.c_trace_id AND j.status=''PENDING'' AND j.attempt_count=1 AND j.updated_at=a.c_ready_verified_at
  AND j.last_error=''ISSUE348_RELEASE_C_RAW_READY'' AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
WHERE a.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')'),
 ('trigger','serial_pilot_release_c_daily_ready_grant_guard','serial_pilot_release_c_daily_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_c_daily_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_scope a WHERE a.round_id=NEW.round_id AND a.proof_digest=NEW.proof_digest
   AND a.adoption_digest=NEW.adoption_digest AND a.lease_token=NEW.lease_token AND a.verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r WHERE r.round_id=a.round_id)
   AND ((NEW.mode=''DISPATCH'' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_attempts t WHERE t.round_id=a.round_id))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_spent s
      WHERE s.round_id=a.round_id AND s.attempt_token=NEW.observer_attempt_token AND s.adoption_digest=a.adoption_digest
        AND s.proof_digest=a.proof_digest AND s.lease_token=a.lease_token AND a.verified_at<=s.dispatch_approved_at AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,''release C DAILY READY grant unverified''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_grant_update','serial_pilot_release_c_daily_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_c_daily_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.proof_digest<>NEW.proof_digest
 OR OLD.adoption_digest<>NEW.adoption_digest OR OLD.lease_token<>NEW.lease_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.mode<>NEW.mode OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DAILY READY grant retained''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_grant_no_delete','serial_pilot_release_c_daily_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_ready_grants
BEGIN SELECT RAISE(ABORT,''release C DAILY READY grant retained''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_attempt_guard','serial_pilot_release_c_daily_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_daily_ready_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_attempts a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_authority a WHERE a.round_id=NEW.round_id
   AND a.ready_grant_digest=NEW.grant_digest AND a.mode=''DISPATCH'' AND NEW.ready_status=a.next_ready_status
   AND NEW.ready_stamp>a.c_pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',a.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',a.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',a.c_pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C DAILY READY attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_spend_guard','serial_pilot_release_c_daily_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_c_daily_ready_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_authority a JOIN serial_pilot_release_c_daily_ready_attempts t
   ON t.round_id=a.round_id AND t.grant_digest=a.ready_grant_digest AND t.ready_status=a.next_ready_status
   WHERE a.round_id=NEW.round_id AND a.mode=''DISPATCH'' AND t.attempt_token=NEW.attempt_token
     AND t.request_digest=NEW.request_digest AND t.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C DAILY READY spend unverified''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_result_guard','serial_pilot_release_c_daily_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_result_guard
BEFORE INSERT ON serial_pilot_release_c_daily_ready_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token
   OR r.observation_grant_digest=NEW.observation_grant_digest OR r.ready_digest=NEW.ready_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_authority a JOIN serial_pilot_release_c_daily_ready_spent s
   ON s.round_id=a.round_id AND s.proof_digest=a.proof_digest AND s.adoption_digest=a.adoption_digest AND s.lease_token=a.lease_token
   WHERE a.round_id=NEW.round_id AND a.mode=''OBSERVE'' AND a.ready_grant_digest=NEW.observation_grant_digest
     AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.attempt_token=a.observer_attempt_token
     AND s.ready_status=a.next_ready_status AND a.verified_at<=s.dispatch_approved_at AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release C DAILY READY receipt unverified''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_result_apply','serial_pilot_release_c_daily_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_result_apply
AFTER INSERT ON serial_pilot_release_c_daily_ready_results
BEGIN
  UPDATE sync_jobs SET status=''PENDING'',last_error=''ISSUE348_RELEASE_C_RAW_READY'',updated_at=NEW.verified_at,
    next_attempt_at=NULL,lease_token=NULL,lease_until=NULL
    FROM serial_pilot_release_c_after_b_adoptions a WHERE a.round_id=NEW.round_id AND sync_jobs.job_id=a.c_job_id
      AND sync_jobs.status=''PROCESSING'' AND sync_jobs.attempt_count=1 AND sync_jobs.lease_token=a.lease_token
      AND sync_jobs.lease_until=a.lease_until AND sync_jobs.updated_at=a.adopted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DAILY READY lease unapplied'') END;
  UPDATE stable_recovery_operations SET state=''VERIFIED'',verified_at=NEW.verified_at
    FROM serial_pilot_release_c_after_b_adoptions a WHERE a.round_id=NEW.round_id AND stable_recovery_operations.epoch_id=a.c_epoch_id
      AND stable_recovery_operations.operation_token=a.c_claim_token AND stable_recovery_operations.state=''ADMITTED''
      AND stable_recovery_operations.admitted_at=a.adopted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DAILY READY operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_daily_ready_attempt_no_update','serial_pilot_release_c_daily_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_daily_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C DAILY READY evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_attempt_no_delete','serial_pilot_release_c_daily_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C DAILY READY evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_spend_no_update','serial_pilot_release_c_daily_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_daily_ready_spends
BEGIN SELECT RAISE(ABORT,''release C DAILY READY evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_spend_no_delete','serial_pilot_release_c_daily_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_ready_spends
BEGIN SELECT RAISE(ABORT,''release C DAILY READY evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_result_no_update','serial_pilot_release_c_daily_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_daily_ready_results
BEGIN SELECT RAISE(ABORT,''release C DAILY READY evidence immutable''); END'),
 ('trigger','serial_pilot_release_c_daily_ready_result_no_delete','serial_pilot_release_c_daily_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_daily_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_daily_ready_results
BEGIN SELECT RAISE(ABORT,''release C DAILY READY evidence immutable''); END'),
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
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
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
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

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
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR ((g.round_id=NEW.round_id OR g.c_job_id=NEW.c_job_id) AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_scope p WHERE p.round_id=NEW.round_id AND p.close_token=NEW.b_close_token
   AND p.close_digest=NEW.b_close_digest AND p.c_job_id=NEW.c_job_id AND p.c_expense_id=NEW.c_expense_id
   AND p.c_trace_id=NEW.c_trace_id AND p.c_updated_at=NEW.c_updated_at AND p.source_revision=NEW.c_source_revision AND p.closed_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,''release C completed-B grant unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_grant_update','serial_pilot_release_c_after_b_grants',
  'CREATE TRIGGER serial_pilot_release_c_after_b_grant_update
BEFORE UPDATE ON serial_pilot_release_c_after_b_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.b_close_token<>NEW.b_close_token OR OLD.b_close_digest<>NEW.b_close_digest OR OLD.c_job_id<>NEW.c_job_id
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
WHEN NEW.reserved_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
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
BEGIN SELECT RAISE(ABORT,''release C completed-B reservation unverified''); END'),
 ('trigger','serial_pilot_release_c_after_b_apply','serial_pilot_release_c_after_b_reservations',
  'CREATE TRIGGER serial_pilot_release_c_after_b_apply
AFTER INSERT ON serial_pilot_release_c_after_b_reservations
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
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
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
  original.c_trace_id,b.spreadsheet_id,b.origin_notice_identity,notice.pause_stamp,result.verified_at AS ready_at
FROM serial_pilot_release_c_raw_admissions a
JOIN serial_pilot_release_c_daily_ready_results result ON result.round_id=a.round_id AND result.next_stage=''EXPENSE_RAW''
JOIN serial_pilot_release_c_after_b_adoptions old ON old.round_id=a.round_id
JOIN serial_pilot_release_c_after_b_reservations p ON p.round_id=old.round_id AND p.c_claim_token=old.c_claim_token
JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=p.grant_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
JOIN serial_pilot_release_c_pause_results pause ON pause.c_claim_token=old.c_claim_token AND pause.observation_digest=old.pause_digest
JOIN serial_pilot_release_c_pause_attempts notice ON notice.c_claim_token=pause.c_claim_token AND notice.attempt_token=pause.attempt_token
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
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END')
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
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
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

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_admission_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_detail_admission_grants','serial_pilot_release_c_detail_admission_grants',
  'CREATE TABLE serial_pilot_release_c_detail_admission_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ready_results(round_id),
  c_job_id TEXT NOT NULL,
  ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ready_results(ready_digest),
  raw_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(operation_token),
  raw_lease_token TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_admissions(lease_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT'),
 ('table','serial_pilot_release_c_detail_plans','serial_pilot_release_c_detail_plans',
  'CREATE TABLE serial_pilot_release_c_detail_plans (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_raw_ready_results(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_admission_grants(grant_digest),
  ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_raw_ready_results(ready_digest),
  admission_token TEXT NOT NULL UNIQUE CHECK(length(admission_token)=36),
  plan_json TEXT NOT NULL CHECK(json_valid(plan_json) AND json_type(plan_json)=''array'' AND length(plan_json)<=68001),
  plan_digest TEXT NOT NULL UNIQUE CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB ''*[^a-f0-9]*''),
  receipt_digest TEXT NOT NULL UNIQUE CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB ''*[^a-f0-9]*''),
  item_count INTEGER GENERATED ALWAYS AS (json_array_length(plan_json)) STORED,
  first_item_id TEXT GENERATED ALWAYS AS (json_extract(plan_json,''$[0]'')) STORED,
  stage_index INTEGER GENERATED ALWAYS AS (CASE WHEN item_count>0 THEN 1 END) STORED,
  next_stage TEXT GENERATED ALWAYS AS (CASE WHEN item_count>0 THEN ''DETAIL'' ELSE ''FINAL'' END) STORED,
  operation_token TEXT UNIQUE,
  lease_token TEXT UNIQUE,
  pacing_limit INTEGER,
  pacing_total_admissions INTEGER,
  admitted_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',admitted_at) IS admitted_at),
  lease_until TEXT,
  CHECK((item_count=0 AND first_item_id IS NULL AND operation_token IS NULL AND lease_token IS NULL
      AND pacing_limit IS NULL AND pacing_total_admissions IS NULL AND lease_until IS NULL)
    OR (item_count BETWEEN 1 AND 500 AND json_type(plan_json,''$[0]'')=''text''
      AND operation_token IS NOT NULL AND length(operation_token)=36 AND operation_token<>admission_token
      AND lease_token IS NOT NULL AND length(lease_token)=36 AND lease_token NOT IN (operation_token,admission_token)
      AND pacing_limit IS NOT NULL AND pacing_limit BETWEEN 52 AND 60 AND pacing_total_admissions IS NOT NULL
      AND pacing_total_admissions>2
      AND lease_until IS NOT NULL AND strftime(''%Y-%m-%dT%H:%M:%fZ'',admitted_at,''+15 minutes'') IS lease_until))
) STRICT'),
 ('view','serial_pilot_release_c_detail_admission_scope','serial_pilot_release_c_detail_admission_scope',
  'CREATE VIEW serial_pilot_release_c_detail_admission_scope AS
SELECT h.*,r.ready_digest AS raw_ready_digest,r.verified_at AS raw_ready_verified_at,
  t.ready_status AS raw_ready_status,t.ready_stamp AS raw_ready_stamp
FROM serial_pilot_release_c_raw_ready_hold h
JOIN serial_pilot_release_c_raw_ready_results r ON r.round_id=h.round_id AND r.next_stage=''DETAIL''
JOIN serial_pilot_release_c_raw_ready_attempts t ON t.round_id=r.round_id AND t.attempt_token=r.attempt_token
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_positive p WHERE p.round_id=h.round_id
  AND p.spreadsheet_id=h.spreadsheet_id AND p.raw_ready_digest=r.ready_digest AND p.raw_proof_digest=h.raw_proof_digest
  AND p.raw_operation_token=h.raw_operation_token AND p.raw_lease_token=h.raw_lease_token AND p.raw_ready_dispatch_token=r.dispatch_token)'),
 ('view','serial_pilot_release_c_detail_admission_authority','serial_pilot_release_c_detail_admission_authority',
  'CREATE VIEW serial_pilot_release_c_detail_admission_authority AS
SELECT p.*,g.grant_digest AS detail_grant_digest,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,
  g.external_fence_digest AS detail_fence
FROM serial_pilot_release_c_detail_admission_scope p
JOIN serial_pilot_release_c_detail_admission_grants g ON g.round_id=p.round_id AND g.c_job_id=p.c_job_id
  AND g.ready_digest=p.raw_ready_digest AND g.raw_operation_token=p.raw_operation_token AND g.raw_lease_token=p.raw_lease_token
  AND g.approved_at>=p.raw_ready_verified_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans r WHERE r.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_detail_transition','serial_pilot_release_c_detail_transition',
  'CREATE VIEW serial_pilot_release_c_detail_transition AS
SELECT plan.*,b.spreadsheet_id,b.incident_fingerprint,b.posting_month,b.origin_notice_identity,b.notice_style_digest,
  reserved.c_job_id,reserved.c_expense_id,reserved.c_epoch_id,reserved.c_claim_token,reserved.c_source_revision,
  reserved.c_source_digest,reserved.reserved_at,origin.c_trace_id,
  raw.operation_token AS raw_operation_token,raw.lease_token AS raw_lease_token,raw.lease_until AS raw_lease_until,
  raw.admitted_at AS raw_admitted_at,raw.receipt_digest AS raw_receipt_digest,raw.pacing_total_admissions AS raw_pacing_total_admissions,
  CAST(round(unixepoch(raw.admitted_at,''subsec'')*1000) AS INTEGER) AS raw_pacing_admitted_ms,
  paused.verified_at AS raw_pause_verified_at,t.pause_stamp AS raw_pause_stamp,paused.pause_digest AS raw_pause_digest,
  r.verified_at AS raw_ready_verified_at,ready.ready_status AS raw_ready_status,ready.ready_stamp AS raw_ready_stamp,
  q.proof_digest AS raw_proof_digest,g.worker_version AS detail_worker,g.reader_digest AS detail_reader,g.external_fence_digest AS detail_fence
FROM serial_pilot_release_c_detail_plans plan
JOIN serial_pilot_release_c_detail_admission_grants g ON g.grant_digest=plan.grant_digest AND g.round_id=plan.round_id
  AND g.ready_digest=plan.ready_digest AND g.approved_at<=plan.admitted_at AND plan.admitted_at<g.expires_at
  AND (g.revoked_at IS NULL OR plan.admitted_at<=g.revoked_at)
JOIN serial_pilot_release_c_raw_ready_results r ON r.round_id=plan.round_id AND r.ready_digest=plan.ready_digest
  AND r.next_stage=''DETAIL'' AND r.verified_at<=g.approved_at
JOIN serial_pilot_release_c_raw_ready_attempts ready ON ready.round_id=r.round_id AND ready.attempt_token=r.attempt_token
JOIN serial_pilot_release_c_raw_proofs q ON q.round_id=r.round_id AND q.verified_at<=ready.prepared_at
JOIN serial_pilot_release_c_raw_admissions raw ON raw.round_id=r.round_id
  AND raw.operation_token=g.raw_operation_token AND raw.lease_token=g.raw_lease_token
JOIN serial_pilot_release_c_raw_pause_results paused ON paused.round_id=raw.round_id AND raw.admitted_at<=paused.verified_at
  AND paused.verified_at<=q.verified_at
JOIN serial_pilot_release_c_raw_pause_attempts t ON t.round_id=paused.round_id AND t.attempt_token=paused.attempt_token
JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=r.round_id AND reserved.c_job_id=g.c_job_id
JOIN serial_pilot_release_c_after_b_grants origin ON origin.grant_digest=reserved.grant_digest AND origin.round_id=reserved.round_id
  AND origin.c_job_id=reserved.c_job_id AND origin.c_expense_id=reserved.c_expense_id
JOIN serial_pilot_release_b_reservations b ON b.round_id=reserved.round_id'),
 ('view','serial_pilot_release_c_detail_order','serial_pilot_release_c_detail_order',
  'CREATE VIEW serial_pilot_release_c_detail_order AS
SELECT p.round_id,p.ready_digest,p.plan_digest,p.receipt_digest,CAST(i.key AS INTEGER)+1 AS stage_index,i.value AS item_id
FROM serial_pilot_release_c_detail_transition p JOIN json_each(p.plan_json) i
WHERE i.type=''text'''),
 ('view','serial_pilot_release_c_detail_initial','serial_pilot_release_c_detail_initial',
  'CREATE VIEW serial_pilot_release_c_detail_initial AS
SELECT p.*
FROM serial_pilot_release_c_detail_transition p
WHERE p.next_stage=''DETAIL''
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id AND s.fingerprint=p.incident_fingerprint
      AND s.source_revision=p.c_source_revision)
  AND p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.raw_operation_token
    AND o.state=''VERIFIED'' AND o.admitted_at=p.raw_admitted_at AND o.verified_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=3 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL AND c.notice_stamp IS NULL
    AND c.notice_identity IS NULL AND c.created_at=p.reserved_at AND c.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))'),
 ('view','serial_pilot_release_c_empty_detail_final_cursors','serial_pilot_release_c_empty_detail_final_cursors',
  'CREATE VIEW serial_pilot_release_c_empty_detail_final_cursors AS
SELECT t.*
FROM serial_pilot_release_c_detail_transition t
WHERE t.next_stage=''FINAL''
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_scope p WHERE p.round_id=t.round_id
    AND p.raw_ready_digest=t.ready_digest AND p.raw_operation_token=t.raw_operation_token AND p.raw_lease_token=t.raw_lease_token)'),
 ('trigger','serial_pilot_release_c_detail_admission_grant_guard','serial_pilot_release_c_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_admission_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_scope p WHERE p.round_id=NEW.round_id
   AND p.c_job_id=NEW.c_job_id AND p.raw_ready_digest=NEW.ready_digest AND p.raw_ready_verified_at<=NEW.approved_at
   AND p.raw_operation_token=NEW.raw_operation_token AND p.raw_lease_token=NEW.raw_lease_token
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans r WHERE r.round_id=p.round_id))
BEGIN SELECT RAISE(ABORT,''release C DETAIL grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_grant_update','serial_pilot_release_c_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_admission_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.c_job_id<>NEW.c_job_id
 OR OLD.ready_digest<>NEW.ready_digest OR OLD.raw_operation_token<>NEW.raw_operation_token OR OLD.raw_lease_token<>NEW.raw_lease_token
 OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
 OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C DETAIL grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_grant_no_delete','serial_pilot_release_c_detail_admission_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_admission_grants
BEGIN SELECT RAISE(ABORT,''release C DETAIL grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_guard','serial_pilot_release_c_detail_plans',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_guard
BEFORE INSERT ON serial_pilot_release_c_detail_plans
WHEN NEW.admitted_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.admission_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token)
   OR a.plan_digest=NEW.plan_digest OR a.receipt_digest=NEW.receipt_digest)
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR EXISTS(SELECT 1 FROM sync_jobs WHERE lease_token IN (NEW.admission_token,NEW.operation_token,NEW.lease_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_authority p WHERE p.round_id=NEW.round_id
   AND p.detail_grant_digest=NEW.grant_digest AND p.raw_ready_digest=NEW.ready_digest
   AND (NEW.item_count=0 OR NEW.pacing_total_admissions=p.raw_pacing_total_admissions+1)
   AND NEW.plan_json=(SELECT json_group_array(item_id) FROM
     (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501))
   AND (NEW.item_count=0 OR ((SELECT count(*) FROM expense_document_links link WHERE link.expense_id=p.c_expense_id
        AND link.relation_type=''PRIMARY_PURCHASE_DOCUMENT'')=1
     AND NOT EXISTS(SELECT 1 FROM expense_document_items item WHERE item.expense_id=p.c_expense_id
       AND (length(item.item_id) NOT BETWEEN 6 AND 133 OR substr(item.item_id,1,5)<>''item_''
         OR substr(item.item_id,6) GLOB ''*[^a-zA-Z0-9_-]*'' OR length(trim(item.description))=0
         OR NOT EXISTS(SELECT 1 FROM expense_document_links link WHERE link.expense_id=p.c_expense_id
           AND link.relation_type=''PRIMARY_PURCHASE_DOCUMENT'' AND link.document_id=item.document_id))))))
BEGIN SELECT RAISE(ABORT,''release C DETAIL admission unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_apply','serial_pilot_release_c_detail_plans',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_apply
AFTER INSERT ON serial_pilot_release_c_detail_plans
WHEN NEW.item_count>0
BEGIN
  UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER),
    reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
    last_admission_ms=CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER),total_admissions=total_admissions+1
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id
      AND stable_sheet_pacing.spreadsheet_id=t.spreadsheet_id AND stable_sheet_pacing.last_admission_ms=t.raw_pacing_admitted_ms
      AND stable_sheet_pacing.window_minute=CAST(unixepoch(t.raw_admitted_at)/60 AS INTEGER)
      AND stable_sheet_pacing.total_admissions=t.raw_pacing_total_admissions AND stable_sheet_pacing.reserved_units=52
      AND CAST(round(unixepoch(NEW.admitted_at,''subsec'')*1000) AS INTEGER)-stable_sheet_pacing.last_admission_ms>=75000
      AND (CASE WHEN stable_sheet_pacing.window_minute=CAST(unixepoch(NEW.admitted_at)/60 AS INTEGER)
        THEN stable_sheet_pacing.reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL pacing unapplied'') END;
  UPDATE sync_jobs SET attempt_count=3,lease_token=NEW.lease_token,lease_until=NEW.lease_until,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id AND sync_jobs.job_id=t.c_job_id
      AND sync_jobs.status=''PROCESSING'' AND sync_jobs.attempt_count=2 AND sync_jobs.last_error IS NULL AND sync_jobs.next_attempt_at IS NULL
      AND sync_jobs.lease_token=t.raw_lease_token AND sync_jobs.lease_until=t.raw_lease_until AND sync_jobs.updated_at=t.raw_admitted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL lease unapplied'') END;
  UPDATE stable_workbook_claims SET operation_token=NEW.operation_token,notice_stamp=NULL,notice_identity=NULL,updated_at=NEW.admitted_at
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id AND stable_workbook_claims.spreadsheet_id=t.spreadsheet_id
      AND stable_workbook_claims.operation_token=t.raw_operation_token AND stable_workbook_claims.state=''HELD''
      AND stable_workbook_claims.phase=''SERIAL_PILOT_ADOPTED'' AND stable_workbook_claims.review_reason IS NULL
      AND stable_workbook_claims.notice_stamp=t.raw_pause_stamp AND stable_workbook_claims.notice_identity=t.origin_notice_identity
      AND stable_workbook_claims.created_at=t.reserved_at AND stable_workbook_claims.updated_at=t.raw_pause_verified_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL claim unapplied'') END;
  UPDATE stable_recovery_operations SET state=''VERIFIED'',verified_at=NEW.admitted_at
    FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id AND stable_recovery_operations.epoch_id=t.c_epoch_id
      AND stable_recovery_operations.operation_token=t.raw_operation_token AND stable_recovery_operations.state=''ADMITTED''
      AND stable_recovery_operations.admitted_at=t.raw_admitted_at AND stable_recovery_operations.verified_at IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL predecessor unapplied'') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT NEW.operation_token,t.c_epoch_id,''ADMITTED'',NEW.admitted_at FROM serial_pilot_release_c_detail_transition t WHERE t.round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C DETAIL operation unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_detail_admission_no_update','serial_pilot_release_c_detail_plans',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_plans
BEGIN SELECT RAISE(ABORT,''release C DETAIL plan immutable''); END'),
 ('trigger','serial_pilot_release_c_detail_admission_no_delete','serial_pilot_release_c_detail_plans',
  'CREATE TRIGGER serial_pilot_release_c_detail_admission_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_plans
BEGIN SELECT RAISE(ABORT,''release C DETAIL plan immutable''); END'),
 ('trigger','serial_pilot_release_c_detail_claim_insert','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans a WHERE a.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=a.operation_token
    AND (c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id)))
BEGIN SELECT RAISE(ABORT,''release C DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_detail_plans a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
BEGIN SELECT RAISE(ABORT,''release C DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans WHERE operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,''release C DETAIL claim fenced''); END'),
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
BEGIN SELECT RAISE(ABORT,''RELEASE_B_QUEUE_FENCED''); END'),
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
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END')
)
SELECT verified FROM serial_pilot_release_c_raw_ready_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));
