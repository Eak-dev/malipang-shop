-- A recurring row is eligible only after its own immutable physical journal
-- and paired READY result have both been recorded for the same ordered item.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_final_recurring_projection_items AS
SELECT d.round_id,d.spreadsheet_id,r.c_job_id,d.c_expense_id,r.c_source_revision,d.c_source_digest,
  plan.plan_digest,plan.receipt_digest,d.stage_index+1 AS ordinal,d.operation_token,d.lease_token,
  d.stage_index,d.item_id,ready.ready_digest,ready.verified_at AS ready_at,attempt.ready_status,attempt.ready_stamp,
  ready.next_stage,ready.next_stage_index,ready.next_item_id,
  json_array(d.stage_index+1,d.entity_id,'DETAIL',d.detail_sheet_id,d.detail_sheet_name,1,r.c_source_revision,d.c_source_digest,
    d.operation_token,d.target_row,d.before_rows,26,d.marker,d.payload_digest,d.prepare_token,p.dispatch_token,d.request_digest,
    p.preimage_digest,p.proof_digest) AS row_json,
  d.before_rows+(d.write_mode='APPEND') AS row_count
FROM serial_pilot_release_c_detail_recurring_ledger_prepared_rows d
JOIN serial_pilot_release_b_reservations b ON b.round_id=d.round_id AND b.spreadsheet_id=d.spreadsheet_id
JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=d.round_id
  AND r.c_expense_id=d.c_expense_id AND r.c_source_digest=d.c_source_digest
JOIN serial_pilot_release_c_detail_plans plan ON plan.round_id=d.round_id AND plan.item_count>=d.stage_index
JOIN serial_pilot_release_c_detail_order item ON item.round_id=d.round_id AND item.stage_index=d.stage_index AND item.item_id=d.item_id
JOIN serial_pilot_release_c_detail_recurring_ledger_proofs p ON p.operation_token=d.operation_token AND p.prepare_token=d.prepare_token
  AND p.request_digest=d.request_digest AND p.journal_rowid=d.ledger_journal_rowid
  AND d.ledger_state='VERIFIED' AND d.ledger_journal_updated_at=p.verified_at
JOIN serial_pilot_release_c_detail_recurring_ledger_spends ledger ON ledger.operation_token=d.operation_token
  AND ledger.prepare_token=d.prepare_token AND ledger.dispatch_token=p.dispatch_token AND ledger.request_digest=d.request_digest
  AND d.prepared_at<=ledger.started_at AND ledger.started_at<=p.verified_at
JOIN stable_expense_projection_preimages w ON w.spreadsheet_id=d.spreadsheet_id AND w.entity_type='EXPENSE'
  AND w.entity_id=d.entity_id AND w.projection='DETAIL' AND w.source_version=1 AND w.source_digest=d.c_source_digest
  AND w.sheet_id=d.detail_sheet_id AND w.sheet_name=d.detail_sheet_name AND w.preimage_width=26
  AND w.preimage_digest=p.preimage_digest AND w.created_at=p.verified_at
JOIN serial_pilot_release_c_detail_recurring_ready_results ready ON ready.operation_token=d.operation_token AND ready.stage_index=d.stage_index
JOIN serial_pilot_release_c_detail_recurring_ready_attempts attempt ON attempt.operation_token=ready.operation_token
  AND attempt.attempt_token=ready.attempt_token AND p.verified_at<=attempt.prepared_at
JOIN serial_pilot_release_c_detail_recurring_ready_spends notice ON notice.operation_token=ready.operation_token
  AND notice.attempt_token=attempt.attempt_token AND notice.dispatch_token=ready.dispatch_token AND notice.request_digest=attempt.request_digest
  AND attempt.prepared_at<=notice.started_at AND notice.started_at<=ready.verified_at
JOIN serial_pilot_release_c_detail_recurring_ready_grants actor ON actor.grant_digest=ready.observation_grant_digest
  AND actor.operation_token=d.operation_token AND actor.round_id=d.round_id AND actor.lease_token=d.lease_token
  AND actor.stage_index=d.stage_index AND actor.item_id=d.item_id AND actor.receipt_digest=plan.receipt_digest
  AND actor.plan_digest=plan.plan_digest AND actor.proof_digest=p.proof_digest AND actor.mode='OBSERVE'
  AND actor.grant_digest<>attempt.grant_digest AND notice.started_at<=actor.approved_at
  AND actor.observer_attempt_token=attempt.attempt_token AND actor.approved_at<=ready.verified_at
  AND actor.expires_at>ready.verified_at AND (actor.revoked_at IS NULL OR actor.revoked_at>=ready.verified_at)
WHERE (ready.next_stage='FINAL' AND d.stage_index=plan.item_count
    AND ready.next_stage_index IS NULL AND ready.next_item_id IS NULL)
   OR (ready.next_stage='DETAIL' AND d.stage_index<plan.item_count
    AND ready.next_stage_index=d.stage_index+1 AND ready.next_item_id=json_extract(plan.plan_json,'$['||d.stage_index||']'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_final_recurring_predecessor AS
SELECT h.*,p.plan_digest,p.receipt_digest,p.plan_json,p.item_count,
  part.ready_digest AS cursor_digest,part.ready_status,part.ready_stamp,part.ready_at
FROM serial_pilot_release_c_final_unconsumed_hold h
JOIN serial_pilot_release_c_detail_plans p ON p.round_id=h.round_id AND p.item_count>=2
JOIN serial_pilot_release_c_final_recurring_projection_items part ON part.round_id=p.round_id
  AND part.spreadsheet_id=h.spreadsheet_id AND part.c_job_id=h.c_job_id AND part.c_expense_id=h.c_expense_id
  AND part.c_source_revision=h.c_source_revision AND part.c_source_digest=h.c_source_digest
  AND part.plan_digest=p.plan_digest AND part.receipt_digest=p.receipt_digest AND part.stage_index=p.item_count
  AND part.operation_token=h.operation_token AND part.lease_token=h.lease_token AND part.next_stage='FINAL'
JOIN serial_pilot_release_c_detail_recurring_pause_results pause ON pause.operation_token=h.operation_token
JOIN serial_pilot_release_c_detail_recurring_pause_attempts attempt ON attempt.operation_token=pause.operation_token
  AND attempt.attempt_token=pause.attempt_token
WHERE h.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND h.attempt_count=p.item_count+2
  AND h.pause_stamp=attempt.pause_stamp AND h.claim_updated_at=pause.verified_at AND pause.verified_at<part.ready_at
  AND (SELECT json_group_array(item_id) FROM (SELECT item_id FROM expense_document_items
    WHERE expense_id=h.c_expense_id ORDER BY created_at,item_id LIMIT 501))=p.plan_json
  AND part.ready_status=CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
    THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_final_admission_grant_detail;

CREATE TRIGGER serial_pilot_release_c_final_admission_grant_detail
BEFORE INSERT ON serial_pilot_release_c_final_admission_grants
WHEN NEW.predecessor='DETAIL'
 AND CASE WHEN (SELECT item_count FROM serial_pilot_release_c_detail_plans WHERE round_id=NEW.round_id)>=2
    THEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_recurring_predecessor p
   WHERE p.round_id=NEW.round_id AND p.spreadsheet_id=NEW.spreadsheet_id AND p.c_job_id=NEW.c_job_id
     AND p.cursor_digest=NEW.cursor_digest AND p.plan_digest=NEW.plan_digest AND p.receipt_digest=NEW.receipt_digest
     AND p.operation_token=NEW.operation_token AND p.lease_token=NEW.lease_token
     AND p.ready_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until)
    ELSE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_detail_predecessor p
   WHERE p.round_id=NEW.round_id AND p.spreadsheet_id=NEW.spreadsheet_id AND p.c_job_id=NEW.c_job_id
     AND p.cursor_digest=NEW.cursor_digest AND p.plan_digest=NEW.plan_digest AND p.receipt_digest=NEW.receipt_digest
     AND p.operation_token=NEW.operation_token AND p.lease_token=NEW.lease_token
     AND p.ready_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until)
    END
BEGIN SELECT RAISE(ABORT,'release C FINAL DETAIL predecessor unverified'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_final_admission_detail_guard;

CREATE TRIGGER serial_pilot_release_c_final_admission_detail_guard
BEFORE INSERT ON serial_pilot_release_c_final_admissions
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_grants g
  WHERE g.grant_digest=NEW.grant_digest AND g.predecessor='DETAIL')
 AND CASE WHEN (SELECT item_count FROM serial_pilot_release_c_detail_plans WHERE round_id=(SELECT round_id FROM serial_pilot_release_c_final_admission_grants WHERE grant_digest=NEW.grant_digest))>=2
    THEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_recurring_predecessor p
   JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=p.round_id AND g.spreadsheet_id=p.spreadsheet_id
     AND g.c_job_id=p.c_job_id AND g.predecessor='DETAIL' AND g.cursor_digest=p.cursor_digest
     AND g.plan_digest=p.plan_digest AND g.receipt_digest=p.receipt_digest
     AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND p.ready_at<=g.approved_at
   WHERE p.round_id=NEW.round_id AND g.grant_digest=NEW.grant_digest
     AND NEW.scope_witness=json_array(p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.admitted_at,p.lease_until,
       p.pacing_total_admissions,p.ready_status,p.ready_stamp,p.pause_stamp,p.claim_updated_at))
    ELSE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_detail_predecessor p
   JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=p.round_id AND g.spreadsheet_id=p.spreadsheet_id
     AND g.c_job_id=p.c_job_id AND g.predecessor='DETAIL' AND g.cursor_digest=p.cursor_digest
     AND g.plan_digest=p.plan_digest AND g.receipt_digest=p.receipt_digest
     AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND p.ready_at<=g.approved_at
   WHERE p.round_id=NEW.round_id AND g.grant_digest=NEW.grant_digest
     AND NEW.scope_witness=json_array(p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.admitted_at,p.lease_until,
       p.pacing_total_admissions,p.ready_status,p.ready_stamp,p.pause_stamp,p.claim_updated_at))
    END
BEGIN SELECT RAISE(ABORT,'release C FINAL DETAIL cursor changed'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_final_admission_manifest_guard;

CREATE TRIGGER serial_pilot_release_c_final_admission_manifest_guard
BEFORE INSERT ON serial_pilot_release_c_final_admissions
WHEN (SELECT json_group_array(json(value)) FROM (SELECT value FROM json_each(NEW.projection_manifest)
       WHERE key<3 ORDER BY key)) IS NOT (
    SELECT json_group_array(json(row_json)) FROM (SELECT row_json FROM serial_pilot_release_c_final_projection_items
      WHERE round_id=NEW.round_id ORDER BY ordinal))
 OR EXISTS(SELECT 1 FROM json_each(NEW.projection_manifest) q WHERE q.key>=3
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_recurring_projection_items p
      WHERE p.round_id=NEW.round_id AND p.ordinal=q.key AND p.row_json=json(q.value)))
BEGIN SELECT RAISE(ABORT,'release C FINAL manifest unverified'); END;

DROP VIEW IF EXISTS serial_pilot_release_c_final_admission_integrity;

CREATE VIEW serial_pilot_release_c_final_admission_integrity AS
WITH expected(type,name,tbl_name,sql) AS (VALUES
  ('table','serial_pilot_release_c_final_admission_grants','serial_pilot_release_c_final_admission_grants','CREATE TABLE serial_pilot_release_c_final_admission_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  spreadsheet_id TEXT NOT NULL,
  c_job_id TEXT NOT NULL,
  predecessor TEXT NOT NULL CHECK(predecessor IN (''EMPTY_DETAIL'',''DETAIL'')),
  cursor_digest TEXT NOT NULL CHECK(length(cursor_digest)=64 AND cursor_digest NOT GLOB ''*[^a-f0-9]*''),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  operation_token TEXT NOT NULL REFERENCES stable_recovery_operations(operation_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT'),
  ('table','serial_pilot_release_c_final_admissions','serial_pilot_release_c_final_admissions','CREATE TABLE serial_pilot_release_c_final_admissions (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_plans(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_final_admission_grants(grant_digest),
  admission_token TEXT NOT NULL UNIQUE CHECK(length(admission_token)=36),
  scope_witness TEXT NOT NULL CHECK(json_valid(scope_witness) AND json_type(scope_witness)=''array''
    AND json_array_length(scope_witness)=10 AND length(scope_witness)<=2048),
  projection_manifest TEXT NOT NULL CHECK(json_valid(projection_manifest) AND json_type(projection_manifest)=''array''
    AND length(projection_manifest)<=524288),
  manifest_digest TEXT NOT NULL CHECK(length(manifest_digest)=64 AND manifest_digest NOT GLOB ''*[^a-f0-9]*''),
  provider_digest TEXT NOT NULL CHECK(length(provider_digest)=64 AND provider_digest NOT GLOB ''*[^a-f0-9]*''),
  admission_digest TEXT NOT NULL UNIQUE CHECK(length(admission_digest)=64 AND admission_digest NOT GLOB ''*[^a-f0-9]*''),
  recorded_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',recorded_at) IS recorded_at)
) STRICT'),
  ('trigger','serial_pilot_release_c_final_admission_detail_guard','serial_pilot_release_c_final_admissions','CREATE TRIGGER serial_pilot_release_c_final_admission_detail_guard
BEFORE INSERT ON serial_pilot_release_c_final_admissions
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_grants g
  WHERE g.grant_digest=NEW.grant_digest AND g.predecessor=''DETAIL'')
 AND CASE WHEN (SELECT item_count FROM serial_pilot_release_c_detail_plans WHERE round_id=(SELECT round_id FROM serial_pilot_release_c_final_admission_grants WHERE grant_digest=NEW.grant_digest))>=2
    THEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_recurring_predecessor p
   JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=p.round_id AND g.spreadsheet_id=p.spreadsheet_id
     AND g.c_job_id=p.c_job_id AND g.predecessor=''DETAIL'' AND g.cursor_digest=p.cursor_digest
     AND g.plan_digest=p.plan_digest AND g.receipt_digest=p.receipt_digest
     AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND p.ready_at<=g.approved_at
   WHERE p.round_id=NEW.round_id AND g.grant_digest=NEW.grant_digest
     AND NEW.scope_witness=json_array(p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.admitted_at,p.lease_until,
       p.pacing_total_admissions,p.ready_status,p.ready_stamp,p.pause_stamp,p.claim_updated_at))
    ELSE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_detail_predecessor p
   JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=p.round_id AND g.spreadsheet_id=p.spreadsheet_id
     AND g.c_job_id=p.c_job_id AND g.predecessor=''DETAIL'' AND g.cursor_digest=p.cursor_digest
     AND g.plan_digest=p.plan_digest AND g.receipt_digest=p.receipt_digest
     AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND p.ready_at<=g.approved_at
   WHERE p.round_id=NEW.round_id AND g.grant_digest=NEW.grant_digest
     AND NEW.scope_witness=json_array(p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.admitted_at,p.lease_until,
       p.pacing_total_admissions,p.ready_status,p.ready_stamp,p.pause_stamp,p.claim_updated_at))
    END
BEGIN SELECT RAISE(ABORT,''release C FINAL DETAIL cursor changed''); END'),
  ('trigger','serial_pilot_release_c_final_admission_empty_guard','serial_pilot_release_c_final_admissions','CREATE TRIGGER serial_pilot_release_c_final_admission_empty_guard
BEFORE INSERT ON serial_pilot_release_c_final_admissions
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_grants g
  WHERE g.grant_digest=NEW.grant_digest AND g.predecessor=''EMPTY_DETAIL'')
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_empty_predecessor p
   JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=p.round_id AND g.spreadsheet_id=p.spreadsheet_id
     AND g.c_job_id=p.c_job_id AND g.predecessor=''EMPTY_DETAIL'' AND g.cursor_digest=p.cursor_digest
     AND g.plan_digest=p.plan_digest AND g.receipt_digest=p.receipt_digest
     AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND p.ready_at<=g.approved_at
   WHERE p.round_id=NEW.round_id AND g.grant_digest=NEW.grant_digest
     AND NEW.scope_witness=json_array(p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.admitted_at,p.lease_until,
       p.pacing_total_admissions,p.ready_status,p.ready_stamp,p.pause_stamp,p.claim_updated_at))
BEGIN SELECT RAISE(ABORT,''release C FINAL empty cursor changed''); END'),
  ('trigger','serial_pilot_release_c_final_admission_grant_detail','serial_pilot_release_c_final_admission_grants','CREATE TRIGGER serial_pilot_release_c_final_admission_grant_detail
BEFORE INSERT ON serial_pilot_release_c_final_admission_grants
WHEN NEW.predecessor=''DETAIL''
 AND CASE WHEN (SELECT item_count FROM serial_pilot_release_c_detail_plans WHERE round_id=NEW.round_id)>=2
    THEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_recurring_predecessor p
   WHERE p.round_id=NEW.round_id AND p.spreadsheet_id=NEW.spreadsheet_id AND p.c_job_id=NEW.c_job_id
     AND p.cursor_digest=NEW.cursor_digest AND p.plan_digest=NEW.plan_digest AND p.receipt_digest=NEW.receipt_digest
     AND p.operation_token=NEW.operation_token AND p.lease_token=NEW.lease_token
     AND p.ready_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until)
    ELSE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_detail_predecessor p
   WHERE p.round_id=NEW.round_id AND p.spreadsheet_id=NEW.spreadsheet_id AND p.c_job_id=NEW.c_job_id
     AND p.cursor_digest=NEW.cursor_digest AND p.plan_digest=NEW.plan_digest AND p.receipt_digest=NEW.receipt_digest
     AND p.operation_token=NEW.operation_token AND p.lease_token=NEW.lease_token
     AND p.ready_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until)
    END
BEGIN SELECT RAISE(ABORT,''release C FINAL DETAIL predecessor unverified''); END'),
  ('trigger','serial_pilot_release_c_final_admission_grant_empty','serial_pilot_release_c_final_admission_grants','CREATE TRIGGER serial_pilot_release_c_final_admission_grant_empty
BEFORE INSERT ON serial_pilot_release_c_final_admission_grants
WHEN NEW.predecessor=''EMPTY_DETAIL''
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_empty_predecessor p
   WHERE p.round_id=NEW.round_id AND p.spreadsheet_id=NEW.spreadsheet_id AND p.c_job_id=NEW.c_job_id
     AND p.cursor_digest=NEW.cursor_digest AND p.plan_digest=NEW.plan_digest AND p.receipt_digest=NEW.receipt_digest
     AND p.operation_token=NEW.operation_token AND p.lease_token=NEW.lease_token
     AND p.ready_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until)
BEGIN SELECT RAISE(ABORT,''release C FINAL empty predecessor unverified''); END'),
  ('trigger','serial_pilot_release_c_final_admission_grant_guard','serial_pilot_release_c_final_admission_grants','CREATE TRIGGER serial_pilot_release_c_final_admission_grant_guard
BEFORE INSERT ON serial_pilot_release_c_final_admission_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_grants g
   WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
     OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admissions a WHERE a.round_id=NEW.round_id)
BEGIN SELECT RAISE(ABORT,''release C FINAL admission grant unverified''); END'),
  ('trigger','serial_pilot_release_c_final_admission_grant_health','serial_pilot_release_c_final_admission_grants','CREATE TRIGGER serial_pilot_release_c_final_admission_grant_health
BEFORE INSERT ON serial_pilot_release_c_final_admission_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_integrity)
BEGIN SELECT RAISE(ABORT,''release C FINAL admission schema mismatch''); END'),
  ('trigger','serial_pilot_release_c_final_admission_grant_no_delete','serial_pilot_release_c_final_admission_grants','CREATE TRIGGER serial_pilot_release_c_final_admission_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_admission_grants
BEGIN SELECT RAISE(ABORT,''release C FINAL admission grant retained''); END'),
  ('trigger','serial_pilot_release_c_final_admission_grant_update','serial_pilot_release_c_final_admission_grants','CREATE TRIGGER serial_pilot_release_c_final_admission_grant_update
BEFORE UPDATE ON serial_pilot_release_c_final_admission_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.spreadsheet_id<>NEW.spreadsheet_id OR OLD.c_job_id<>NEW.c_job_id OR OLD.predecessor<>NEW.predecessor
 OR OLD.cursor_digest<>NEW.cursor_digest OR OLD.plan_digest<>NEW.plan_digest OR OLD.receipt_digest<>NEW.receipt_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.lease_token<>NEW.lease_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C FINAL admission grant retained''); END'),
  ('trigger','serial_pilot_release_c_final_admission_guard','serial_pilot_release_c_final_admissions','CREATE TRIGGER serial_pilot_release_c_final_admission_guard
BEFORE INSERT ON serial_pilot_release_c_final_admissions
WHEN NEW.recorded_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admissions a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.admission_token=NEW.admission_token OR a.admission_digest=NEW.admission_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_grants g
   JOIN serial_pilot_release_c_detail_plans p ON p.round_id=g.round_id AND p.plan_digest=g.plan_digest AND p.receipt_digest=g.receipt_digest
   JOIN serial_pilot_release_c_final_unconsumed_hold h ON h.round_id=g.round_id AND h.spreadsheet_id=g.spreadsheet_id
     AND h.c_job_id=g.c_job_id AND h.operation_token=g.operation_token AND h.lease_token=g.lease_token
   WHERE g.round_id=NEW.round_id AND g.grant_digest=NEW.grant_digest AND g.approved_at<=NEW.recorded_at
     AND g.expires_at>NEW.recorded_at AND g.revoked_at IS NULL AND (g.predecessor=''EMPTY_DETAIL'')=(p.item_count=0)
     AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=h.c_source_revision)
     AND NEW.admission_token NOT IN(g.operation_token,g.lease_token)
     AND json_array_length(NEW.projection_manifest)=p.item_count+2
     AND (SELECT count(*) FROM stable_projection_writes j WHERE j.spreadsheet_id=h.spreadsheet_id
       AND j.entity_type=''EXPENSE''
       AND (j.entity_id=h.c_expense_id OR substr(j.entity_id,1,length(h.c_expense_id)+1)=h.c_expense_id||''|''))=p.item_count+2)
BEGIN SELECT RAISE(ABORT,''release C FINAL admission unverified''); END'),
  ('trigger','serial_pilot_release_c_final_admission_health','serial_pilot_release_c_final_admissions','CREATE TRIGGER serial_pilot_release_c_final_admission_health
BEFORE INSERT ON serial_pilot_release_c_final_admissions
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_integrity)
BEGIN SELECT RAISE(ABORT,''release C FINAL admission schema mismatch''); END'),
  ('trigger','serial_pilot_release_c_final_admission_manifest_guard','serial_pilot_release_c_final_admissions','CREATE TRIGGER serial_pilot_release_c_final_admission_manifest_guard
BEFORE INSERT ON serial_pilot_release_c_final_admissions
WHEN (SELECT json_group_array(json(value)) FROM (SELECT value FROM json_each(NEW.projection_manifest)
       WHERE key<3 ORDER BY key)) IS NOT (
    SELECT json_group_array(json(row_json)) FROM (SELECT row_json FROM serial_pilot_release_c_final_projection_items
      WHERE round_id=NEW.round_id ORDER BY ordinal))
 OR EXISTS(SELECT 1 FROM json_each(NEW.projection_manifest) q WHERE q.key>=3
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_recurring_projection_items p
      WHERE p.round_id=NEW.round_id AND p.ordinal=q.key AND p.row_json=json(q.value)))
BEGIN SELECT RAISE(ABORT,''release C FINAL manifest unverified''); END'),
  ('trigger','serial_pilot_release_c_final_admission_no_delete','serial_pilot_release_c_final_admissions','CREATE TRIGGER serial_pilot_release_c_final_admission_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_admissions
BEGIN SELECT RAISE(ABORT,''release C FINAL admission retained''); END'),
  ('trigger','serial_pilot_release_c_final_admission_no_update','serial_pilot_release_c_final_admissions','CREATE TRIGGER serial_pilot_release_c_final_admission_no_update
BEFORE UPDATE ON serial_pilot_release_c_final_admissions
BEGIN SELECT RAISE(ABORT,''release C FINAL admission immutable''); END'),
  ('view','serial_pilot_release_c_final_detail_predecessor','serial_pilot_release_c_final_detail_predecessor','CREATE VIEW serial_pilot_release_c_final_detail_predecessor AS
SELECT h.*,n.plan_digest,n.receipt_digest,p.plan_json,p.item_count,n.continuation_digest AS cursor_digest,
  attempt.ready_status,attempt.ready_stamp,result.verified_at AS ready_at
FROM serial_pilot_release_c_final_unconsumed_hold h
JOIN serial_pilot_release_c_detail_continuation_receipts n ON n.round_id=h.round_id AND n.spreadsheet_id=h.spreadsheet_id
  AND n.c_job_id=h.c_job_id AND n.c_epoch_id=h.c_epoch_id AND n.prior_operation_token=h.operation_token
  AND n.prior_lease_token=h.lease_token AND n.prior_lease_until=h.lease_until AND n.prior_admitted_at=h.admitted_at
  AND n.prior_pause_stamp=h.pause_stamp AND n.prior_pause_verified_at=h.claim_updated_at AND n.prior_pacing_total_admissions=h.pacing_total_admissions AND n.disposition=''FINAL''
JOIN serial_pilot_release_c_detail_plans p ON p.round_id=n.round_id
  AND p.plan_digest=n.plan_digest AND p.receipt_digest=n.receipt_digest AND p.item_count=n.prior_stage_index
JOIN serial_pilot_release_c_detail_ready_results result ON result.operation_token=n.prior_operation_token
  AND result.ready_digest=n.prior_ready_digest
JOIN serial_pilot_release_c_detail_ready_attempts attempt ON attempt.operation_token=result.operation_token
  AND attempt.attempt_token=result.attempt_token
JOIN serial_pilot_release_c_detail_proofs detail ON detail.operation_token=h.operation_token
  AND detail.proof_digest=n.prior_proof_digest
JOIN stable_projection_writes journal ON journal.rowid=detail.journal_rowid AND journal.spreadsheet_id=h.spreadsheet_id
  AND journal.entity_type=''EXPENSE'' AND journal.entity_id=h.c_expense_id||''|''||n.prior_item_id AND journal.projection=''DETAIL''
  AND journal.operation_token=h.operation_token AND journal.source_version=1 AND journal.source_digest=h.c_source_digest
  AND journal.state=''VERIFIED'' AND journal.updated_at=detail.verified_at
WHERE h.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND h.attempt_count=p.item_count+2'),
  ('view','serial_pilot_release_c_final_empty_predecessor','serial_pilot_release_c_final_empty_predecessor','CREATE VIEW serial_pilot_release_c_final_empty_predecessor AS
SELECT h.*,p.plan_digest,p.receipt_digest,p.plan_json,p.item_count,p.receipt_digest AS cursor_digest,
  p.raw_ready_status AS ready_status,p.raw_ready_stamp AS ready_stamp,p.raw_ready_verified_at AS ready_at
FROM serial_pilot_release_c_final_unconsumed_hold h
JOIN serial_pilot_release_c_detail_transition p ON p.round_id=h.round_id AND p.c_job_id=h.c_job_id
  AND p.spreadsheet_id=h.spreadsheet_id AND p.c_epoch_id=h.c_epoch_id
  AND p.raw_operation_token=h.operation_token AND p.raw_lease_token=h.lease_token
  AND p.raw_lease_until=h.lease_until AND p.raw_admitted_at=h.admitted_at AND p.raw_pause_stamp=h.pause_stamp AND p.raw_pause_verified_at=h.claim_updated_at
  AND p.raw_pacing_total_admissions=h.pacing_total_admissions
JOIN serial_pilot_release_c_raw_proofs raw ON raw.round_id=h.round_id AND raw.proof_digest=p.raw_proof_digest
JOIN stable_projection_writes journal ON journal.rowid=raw.journal_rowid AND journal.spreadsheet_id=h.spreadsheet_id
  AND journal.entity_type=''EXPENSE'' AND journal.entity_id=h.c_expense_id AND journal.projection=''EXPENSE_RAW''
  AND journal.operation_token=h.operation_token AND journal.source_version=1 AND journal.source_digest=h.c_source_digest
  AND journal.state=''VERIFIED'' AND journal.updated_at=raw.verified_at
WHERE h.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND p.item_count=0 AND p.next_stage=''FINAL'' AND json_array_length(p.plan_json)=0 AND h.attempt_count=2
  AND NOT EXISTS(SELECT 1 FROM expense_document_items WHERE expense_id=h.c_expense_id)'),
  ('view','serial_pilot_release_c_final_projection_items','serial_pilot_release_c_final_projection_items','CREATE VIEW serial_pilot_release_c_final_projection_items AS
SELECT d.round_id,0 AS ordinal,json_array(0,j.entity_id,''DAILY'',j.sheet_id,j.sheet_name,1,d.c_source_revision,d.c_source_digest,
  d.c_claim_token,d.target_row,d.before_rows,d.before_columns,d.marker,d.payload_digest,d.prepare_token,s.dispatch_token,
  d.request_digest,p.preimage_digest,p.proof_digest) AS row_json
FROM serial_pilot_release_c_daily_proofs p
JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=p.round_id AND s.dispatch_token=p.dispatch_token
  AND s.request_digest=p.request_digest
JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=s.round_id AND d.prepare_token=s.prepare_token
  AND d.request_digest=s.request_digest
JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=d.round_id AND r.c_claim_token=d.c_claim_token
  AND r.c_source_revision=d.c_source_revision AND r.c_source_digest=d.c_source_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id
JOIN stable_projection_writes j ON j.rowid=p.journal_rowid AND j.spreadsheet_id=b.spreadsheet_id AND j.entity_type=''EXPENSE''
  AND j.entity_id=r.c_expense_id AND j.projection=''DAILY'' AND j.operation_token=d.c_claim_token
  AND j.source_version=1 AND j.source_digest=d.c_source_digest AND j.state=''VERIFIED'' AND j.updated_at=p.verified_at
JOIN stable_expense_projection_preimages w ON w.spreadsheet_id=j.spreadsheet_id AND w.entity_type=''EXPENSE''
  AND w.entity_id=j.entity_id AND w.projection=''DAILY'' AND w.source_version=1 AND w.source_digest=d.c_source_digest
  AND w.sheet_id=j.sheet_id AND w.sheet_name=j.sheet_name AND w.preimage_width=d.before_columns
  AND w.preimage_digest=p.preimage_digest AND w.created_at=p.verified_at
UNION ALL
SELECT d.round_id,1,json_array(1,d.c_expense_id,''EXPENSE_RAW'',d.raw_sheet_id,d.raw_sheet_name,1,r.c_source_revision,d.c_source_digest,
  d.raw_operation_token,d.target_row,d.before_rows,26,d.marker,d.payload_digest,d.prepare_token,p.dispatch_token,
  d.request_digest,p.preimage_digest,p.proof_digest)
FROM serial_pilot_release_c_raw_proofs p
JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=p.round_id AND d.prepare_token=p.prepare_token
  AND d.request_digest=p.request_digest
JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=d.round_id AND s.prepare_token=d.prepare_token
  AND s.dispatch_token=p.dispatch_token AND s.request_digest=d.request_digest
JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=d.round_id AND r.c_expense_id=d.c_expense_id
  AND r.c_source_digest=d.c_source_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id AND b.spreadsheet_id=d.spreadsheet_id
JOIN stable_projection_writes j ON j.rowid=p.journal_rowid AND j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE''
  AND j.entity_id=d.c_expense_id AND j.projection=''EXPENSE_RAW'' AND j.operation_token=d.raw_operation_token
  AND j.source_version=1 AND j.source_digest=d.c_source_digest AND j.state=''VERIFIED'' AND j.updated_at=p.verified_at
  AND j.sheet_id=d.raw_sheet_id AND j.sheet_name=d.raw_sheet_name
JOIN stable_expense_projection_preimages w ON w.spreadsheet_id=j.spreadsheet_id AND w.entity_type=''EXPENSE''
  AND w.entity_id=j.entity_id AND w.projection=''EXPENSE_RAW'' AND w.source_version=1 AND w.source_digest=d.c_source_digest
  AND w.sheet_id=j.sheet_id AND w.sheet_name=j.sheet_name AND w.preimage_width=26
  AND w.preimage_digest=p.preimage_digest AND w.created_at=p.verified_at
UNION ALL
SELECT d.round_id,d.stage_index+1,json_array(d.stage_index+1,d.entity_id,''DETAIL'',d.detail_sheet_id,d.detail_sheet_name,
  1,r.c_source_revision,d.c_source_digest,d.operation_token,d.target_row,d.before_rows,26,d.marker,d.payload_digest,d.prepare_token,
  p.dispatch_token,d.request_digest,p.preimage_digest,p.proof_digest)
FROM serial_pilot_release_c_detail_proofs p
JOIN serial_pilot_release_c_detail_ledger_preparations d ON d.operation_token=p.operation_token AND d.prepare_token=p.prepare_token
  AND d.request_digest=p.request_digest
JOIN serial_pilot_release_c_detail_ledger_spends s ON s.operation_token=d.operation_token AND s.prepare_token=d.prepare_token
  AND s.dispatch_token=p.dispatch_token AND s.request_digest=d.request_digest
JOIN serial_pilot_release_c_detail_order item ON item.round_id=d.round_id AND item.stage_index=d.stage_index AND item.item_id=d.item_id
JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=d.round_id AND r.c_expense_id=d.c_expense_id
  AND d.entity_id=r.c_expense_id||''|''||d.item_id AND r.c_source_digest=d.c_source_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=r.round_id AND b.spreadsheet_id=d.spreadsheet_id
JOIN stable_projection_writes j ON j.rowid=p.journal_rowid AND j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE''
  AND j.entity_id=d.entity_id AND j.projection=''DETAIL'' AND j.operation_token=d.operation_token
  AND j.source_version=1 AND j.source_digest=d.c_source_digest AND j.state=''VERIFIED'' AND j.updated_at=p.verified_at
  AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name
JOIN stable_expense_projection_preimages w ON w.spreadsheet_id=j.spreadsheet_id AND w.entity_type=''EXPENSE''
  AND w.entity_id=j.entity_id AND w.projection=''DETAIL'' AND w.source_version=1 AND w.source_digest=d.c_source_digest
  AND w.sheet_id=j.sheet_id AND w.sheet_name=j.sheet_name AND w.preimage_width=26
  AND w.preimage_digest=p.preimage_digest AND w.created_at=p.verified_at'),
  ('view','serial_pilot_release_c_final_unconsumed_hold','serial_pilot_release_c_final_unconsumed_hold','CREATE VIEW serial_pilot_release_c_final_unconsumed_hold AS
SELECT b.round_id,b.spreadsheet_id,b.incident_fingerprint,b.posting_month,b.origin_notice_identity,b.notice_style_digest,
  reservation.c_job_id,reservation.c_expense_id,p.c_trace_id,reservation.c_epoch_id,
  reservation.c_source_revision,reservation.c_source_digest,reservation.reserved_at,
  j.lease_token,j.lease_until,j.updated_at AS admitted_at,j.attempt_count,
  claim.operation_token,claim.notice_stamp AS pause_stamp,claim.updated_at AS claim_updated_at,pace.total_admissions AS pacing_total_admissions,
  cut.legacy_sheet_id AS notice_sheet_id,cut.legacy_sheet_name AS notice_sheet_name,
  cut.continuous_sheet_id AS daily_sheet_id,cut.continuous_sheet_name AS daily_sheet_name,
  cut.raw_sheet_id,cut.raw_sheet_name,cut.detail_sheet_id,cut.detail_sheet_name
FROM serial_pilot_release_c_after_b_reservations reservation
JOIN serial_pilot_release_c_after_b_grants p ON p.grant_digest=reservation.grant_digest
  AND p.round_id=reservation.round_id AND p.c_job_id=reservation.c_job_id AND p.c_expense_id=reservation.c_expense_id
  AND p.c_source_revision=reservation.c_source_revision AND p.c_source_digest=reservation.c_source_digest
JOIN serial_pilot_release_b_reservations b ON b.round_id=reservation.round_id
JOIN serial_pilot_rounds r ON r.round_id=b.round_id AND r.state=''OPEN''
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=r.round_id
  AND scope.spreadsheet_id=b.spreadsheet_id AND scope.fingerprint=b.incident_fingerprint
  AND scope.source_revision=reservation.c_source_revision
JOIN serial_pilot_round_items member ON member.round_id=r.round_id AND member.ordinal=1 AND member.job_id=reservation.c_job_id
JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=reservation.c_source_revision
JOIN expense_events e ON e.expense_id=reservation.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
  AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=b.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=b.spreadsheet_id AND post.expense_id=e.expense_id
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=b.spreadsheet_id AND cut.state=''ACTIVE''
  AND cut.legacy_sheet_id=b.notice_sheet_id AND cut.continuous_sheet_id=b.daily_sheet_id
  AND cut.raw_sheet_id=b.raw_sheet_id AND cut.detail_sheet_id=b.detail_sheet_id
JOIN sync_jobs j ON j.job_id=reservation.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=e.expense_id
  AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.last_error IS NULL
  AND j.next_attempt_at IS NULL AND j.lease_token IS NOT NULL AND j.lease_until IS NOT NULL
JOIN stable_workbook_claims claim ON claim.spreadsheet_id=b.spreadsheet_id AND claim.state=''HELD''
  AND claim.phase=''SERIAL_PILOT_ADOPTED'' AND claim.created_at=reservation.reserved_at
  AND claim.notice_identity=b.origin_notice_identity AND claim.review_reason IS NULL
JOIN stable_recovery_epochs epoch ON epoch.epoch_id=reservation.c_epoch_id AND epoch.spreadsheet_id=b.spreadsheet_id
  AND epoch.target_type=''EXPENSE'' AND epoch.target_key=e.expense_id AND epoch.target_version=1 AND epoch.state=''ARMED''
JOIN stable_recovery_operations operation ON operation.epoch_id=epoch.epoch_id AND operation.operation_token=claim.operation_token
  AND operation.state=''ADMITTED'' AND operation.admitted_at=j.updated_at AND operation.verified_at IS NULL
JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=b.spreadsheet_id AND pace.reserved_units=52
  AND pace.last_admission_ms=CAST(round(unixepoch(j.updated_at,''subsec'')*1000) AS INTEGER)
  AND pace.window_minute=CAST(unixepoch(j.updated_at)/60 AS INTEGER)
WHERE b.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM stable_sync_cutover WHERE singleton=1 AND state=''ACTIVE'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=r.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=r.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=r.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.status=''PROCESSING'' AND q.job_id<>j.job_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE q.entity_type=''EXPENSE'' AND q.entity_key=e.expense_id AND q.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||e.expense_id||'':1'',''EXPENSE:''||e.expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM monthly_report_intents i JOIN monthly_report_runs m ON m.run_id=i.run_id
    WHERE m.spreadsheet_id=b.spreadsheet_id AND i.state IN (''IN_FLIGHT'',''RECEIPT_IN_FLIGHT'',''REVIEW''))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=epoch.epoch_id
    AND o.state=''ADMITTED'' AND o.operation_token<>operation.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=e.expense_id
    OR (q.spreadsheet_id=b.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=b.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_c_final_recurring_projection_items','serial_pilot_release_c_final_recurring_projection_items','CREATE VIEW serial_pilot_release_c_final_recurring_projection_items AS
SELECT d.round_id,d.spreadsheet_id,r.c_job_id,d.c_expense_id,r.c_source_revision,d.c_source_digest,
  plan.plan_digest,plan.receipt_digest,d.stage_index+1 AS ordinal,d.operation_token,d.lease_token,
  d.stage_index,d.item_id,ready.ready_digest,ready.verified_at AS ready_at,attempt.ready_status,attempt.ready_stamp,
  ready.next_stage,ready.next_stage_index,ready.next_item_id,
  json_array(d.stage_index+1,d.entity_id,''DETAIL'',d.detail_sheet_id,d.detail_sheet_name,1,r.c_source_revision,d.c_source_digest,
    d.operation_token,d.target_row,d.before_rows,26,d.marker,d.payload_digest,d.prepare_token,p.dispatch_token,d.request_digest,
    p.preimage_digest,p.proof_digest) AS row_json,
  d.before_rows+(d.write_mode=''APPEND'') AS row_count
FROM serial_pilot_release_c_detail_recurring_ledger_prepared_rows d
JOIN serial_pilot_release_b_reservations b ON b.round_id=d.round_id AND b.spreadsheet_id=d.spreadsheet_id
JOIN serial_pilot_release_c_after_b_reservations r ON r.round_id=d.round_id
  AND r.c_expense_id=d.c_expense_id AND r.c_source_digest=d.c_source_digest
JOIN serial_pilot_release_c_detail_plans plan ON plan.round_id=d.round_id AND plan.item_count>=d.stage_index
JOIN serial_pilot_release_c_detail_order item ON item.round_id=d.round_id AND item.stage_index=d.stage_index AND item.item_id=d.item_id
JOIN serial_pilot_release_c_detail_recurring_ledger_proofs p ON p.operation_token=d.operation_token AND p.prepare_token=d.prepare_token
  AND p.request_digest=d.request_digest AND p.journal_rowid=d.ledger_journal_rowid
  AND d.ledger_state=''VERIFIED'' AND d.ledger_journal_updated_at=p.verified_at
JOIN serial_pilot_release_c_detail_recurring_ledger_spends ledger ON ledger.operation_token=d.operation_token
  AND ledger.prepare_token=d.prepare_token AND ledger.dispatch_token=p.dispatch_token AND ledger.request_digest=d.request_digest
  AND d.prepared_at<=ledger.started_at AND ledger.started_at<=p.verified_at
JOIN stable_expense_projection_preimages w ON w.spreadsheet_id=d.spreadsheet_id AND w.entity_type=''EXPENSE''
  AND w.entity_id=d.entity_id AND w.projection=''DETAIL'' AND w.source_version=1 AND w.source_digest=d.c_source_digest
  AND w.sheet_id=d.detail_sheet_id AND w.sheet_name=d.detail_sheet_name AND w.preimage_width=26
  AND w.preimage_digest=p.preimage_digest AND w.created_at=p.verified_at
JOIN serial_pilot_release_c_detail_recurring_ready_results ready ON ready.operation_token=d.operation_token AND ready.stage_index=d.stage_index
JOIN serial_pilot_release_c_detail_recurring_ready_attempts attempt ON attempt.operation_token=ready.operation_token
  AND attempt.attempt_token=ready.attempt_token AND p.verified_at<=attempt.prepared_at
JOIN serial_pilot_release_c_detail_recurring_ready_spends notice ON notice.operation_token=ready.operation_token
  AND notice.attempt_token=attempt.attempt_token AND notice.dispatch_token=ready.dispatch_token AND notice.request_digest=attempt.request_digest
  AND attempt.prepared_at<=notice.started_at AND notice.started_at<=ready.verified_at
JOIN serial_pilot_release_c_detail_recurring_ready_grants actor ON actor.grant_digest=ready.observation_grant_digest
  AND actor.operation_token=d.operation_token AND actor.round_id=d.round_id AND actor.lease_token=d.lease_token
  AND actor.stage_index=d.stage_index AND actor.item_id=d.item_id AND actor.receipt_digest=plan.receipt_digest
  AND actor.plan_digest=plan.plan_digest AND actor.proof_digest=p.proof_digest AND actor.mode=''OBSERVE''
  AND actor.grant_digest<>attempt.grant_digest AND notice.started_at<=actor.approved_at
  AND actor.observer_attempt_token=attempt.attempt_token AND actor.approved_at<=ready.verified_at
  AND actor.expires_at>ready.verified_at AND (actor.revoked_at IS NULL OR actor.revoked_at>=ready.verified_at)
WHERE (ready.next_stage=''FINAL'' AND d.stage_index=plan.item_count
    AND ready.next_stage_index IS NULL AND ready.next_item_id IS NULL)
   OR (ready.next_stage=''DETAIL'' AND d.stage_index<plan.item_count
    AND ready.next_stage_index=d.stage_index+1 AND ready.next_item_id=json_extract(plan.plan_json,''$[''||d.stage_index||'']''))'),
 ('view','serial_pilot_release_c_final_recurring_predecessor','serial_pilot_release_c_final_recurring_predecessor','CREATE VIEW serial_pilot_release_c_final_recurring_predecessor AS
SELECT h.*,p.plan_digest,p.receipt_digest,p.plan_json,p.item_count,
  part.ready_digest AS cursor_digest,part.ready_status,part.ready_stamp,part.ready_at
FROM serial_pilot_release_c_final_unconsumed_hold h
JOIN serial_pilot_release_c_detail_plans p ON p.round_id=h.round_id AND p.item_count>=2
JOIN serial_pilot_release_c_final_recurring_projection_items part ON part.round_id=p.round_id
  AND part.spreadsheet_id=h.spreadsheet_id AND part.c_job_id=h.c_job_id AND part.c_expense_id=h.c_expense_id
  AND part.c_source_revision=h.c_source_revision AND part.c_source_digest=h.c_source_digest
  AND part.plan_digest=p.plan_digest AND part.receipt_digest=p.receipt_digest AND part.stage_index=p.item_count
  AND part.operation_token=h.operation_token AND part.lease_token=h.lease_token AND part.next_stage=''FINAL''
JOIN serial_pilot_release_c_detail_recurring_pause_results pause ON pause.operation_token=h.operation_token
JOIN serial_pilot_release_c_detail_recurring_pause_attempts attempt ON attempt.operation_token=pause.operation_token
  AND attempt.attempt_token=pause.attempt_token
WHERE h.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND h.attempt_count=p.item_count+2
  AND h.pause_stamp=attempt.pause_stamp AND h.claim_updated_at=pause.verified_at AND pause.verified_at<part.ready_at
  AND (SELECT json_group_array(item_id) FROM (SELECT item_id FROM expense_document_items
    WHERE expense_id=h.c_expense_id ORDER BY created_at,item_id LIMIT 501))=p.plan_json
  AND part.ready_status=CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
    THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END')
)
SELECT 1 AS verified WHERE NOT EXISTS(
  SELECT 1 FROM expected e WHERE NOT EXISTS(
    SELECT 1 FROM sqlite_schema a WHERE a.type=e.type AND a.name=e.name AND a.tbl_name=e.tbl_name AND a.sql=e.sql
  )
);
