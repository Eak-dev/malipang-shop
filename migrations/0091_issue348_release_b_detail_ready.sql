-- A verified DETAIL item may expose the next cursor without releasing its hold.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_proofs(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB '*[^a-f0-9]*'),
  proof_digest TEXT NOT NULL CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_b_detail_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_ready_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_detail_proofs(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN ('พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ')),
  ready_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_ready_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_detail_ready_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_detail_ready_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_detail_ready_spends(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_detail_admissions(round_id),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 1 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133),
  next_stage TEXT NOT NULL CHECK(next_stage IN ('DETAIL','FINAL')),
  next_stage_index INTEGER,
  next_item_id TEXT,
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_detail_ready_grants(grant_digest),
  observation_digest TEXT NOT NULL CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at),
  CHECK((next_stage='DETAIL' AND next_stage_index IS stage_index+1 AND next_stage_index<=500
      AND next_item_id IS NOT NULL AND length(next_item_id) BETWEEN 6 AND 133 AND next_item_id<>item_id)
    OR (next_stage='FINAL' AND next_stage_index IS NULL AND next_item_id IS NULL)),
  UNIQUE(round_id,stage_index)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ready_verified_lineage AS
WITH detail_spend AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_proof_spent)
SELECT d.round_id,d.spreadsheet_id,d.incident_fingerprint,d.job_id,d.expense_id,d.trace_id,d.source_version,d.source_revision,
  d.source_digest,d.posting_month,d.owner_grant_digest,d.notice_sheet_id,d.notice_sheet_name,d.daily_sheet_id,d.daily_sheet_name,
  d.raw_sheet_id,d.raw_sheet_name,d.detail_sheet_id,d.detail_sheet_name,d.notice_style_digest,d.origin_notice_identity,d.epoch_id,
  d.plan_json,d.plan_digest,d.item_count,d.stage_index,d.item_id,d.predecessor_ready_digest,d.operation_token,d.lease_token,
  d.lease_until,d.pacing_limit,d.admitted_at,d.raw_rows,d.ledger_entity_id,d.pause_digest,d.pause_stamp,d.ledger_prepare_token,
  d.ledger_dispatch_token,d.ledger_request_digest,d.ledger_target_row,d.ledger_before_rows,d.ledger_write_mode,d.ledger_marker,
  d.ledger_reservation_marker,d.ledger_before_digest,d.ledger_payload_digest,d.grid_digest,d.request_body,
  p.proof_digest AS detail_proof_digest,p.preimage_digest AS detail_preimage_digest,
  p.verified_at AS detail_proof_verified_at,p.grant_digest AS detail_proof_grant_digest,g.external_fence_digest AS detail_proof_fence,
  CASE WHEN d.stage_index<d.item_count THEN 'DETAIL' ELSE 'FINAL' END AS next_stage,
  CASE WHEN d.stage_index<d.item_count THEN d.stage_index+1 END AS next_stage_index,
  CASE WHEN d.stage_index<d.item_count THEN json_extract(d.plan_json,'$['||d.stage_index||']') END AS next_item_id
FROM detail_spend d
JOIN serial_pilot_release_b_detail_proofs p ON p.operation_token=d.operation_token AND p.round_id=d.round_id
  AND p.stage_index=d.stage_index AND p.item_id=d.item_id AND p.prepare_token=d.ledger_prepare_token
  AND p.dispatch_token=d.ledger_dispatch_token AND p.request_digest=d.ledger_request_digest AND d.ledger_state='VERIFIED'
  AND d.ledger_journal_updated_at=p.verified_at AND d.ledger_started_at<=p.verified_at
JOIN serial_pilot_release_b_detail_proof_grants g ON g.grant_digest=p.grant_digest AND g.operation_token=d.operation_token
  AND g.round_id=d.round_id AND g.stage_index=d.stage_index AND g.lease_token=d.lease_token AND g.owner_grant_digest=d.owner_grant_digest
  AND g.plan_digest=d.plan_digest AND g.pause_digest=d.pause_digest AND g.prepare_token=p.prepare_token
  AND g.dispatch_token=p.dispatch_token AND g.request_digest=p.request_digest AND d.ledger_started_at<=g.approved_at
  AND g.approved_at<=p.verified_at AND p.verified_at<g.expires_at AND (g.revoked_at IS NULL OR p.verified_at<=g.revoked_at)
  AND (d.writer_revoked_at<=g.approved_at OR d.writer_expires_at<=g.approved_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=d.spreadsheet_id AND i.entity_type='EXPENSE'
  AND i.entity_id=d.ledger_entity_id AND i.projection='DETAIL' AND i.sheet_id=d.detail_sheet_id AND i.sheet_name=d.detail_sheet_name
  AND i.source_version=d.source_version AND i.source_digest=d.source_digest AND i.preimage_width=26
  AND i.preimage_digest=p.preimage_digest AND i.created_at=p.verified_at
WHERE d.item_count=json_array_length(d.plan_json) AND d.stage_index BETWEEN 1 AND d.item_count AND d.item_count<=500
  AND (d.stage_index=d.item_count OR (json_type(d.plan_json,'$['||d.stage_index||']')='text'
    AND length(json_extract(d.plan_json,'$['||d.stage_index||']')) BETWEEN 6 AND 133
    AND json_extract(d.plan_json,'$['||d.stage_index||']')<>d.item_id));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ready_scope AS
WITH detail_lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_verified_lineage)
SELECT d.*,CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
  THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status
FROM detail_lineage d
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_scope p
  WHERE p.operation_token=d.operation_token AND p.lease_token=d.lease_token AND p.stage_index=d.stage_index
    AND p.plan_digest=d.plan_digest AND p.pause_digest=d.pause_digest AND p.ledger_prepare_token=d.ledger_prepare_token
    AND p.ledger_dispatch_token=d.ledger_dispatch_token AND p.ledger_request_digest=d.ledger_request_digest
    AND p.ledger_journal_updated_at=d.detail_proof_verified_at AND p.ledger_state='VERIFIED');

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ready_authority AS
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_detail_ready_scope p
JOIN serial_pilot_release_b_detail_ready_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.stage_index=p.stage_index AND g.lease_token=p.lease_token
  AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest AND g.proof_digest=p.detail_proof_digest
  AND p.detail_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND (g.mode='OBSERVE' OR (g.expires_at<=p.lease_until AND p.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_grants other
    WHERE (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ready_spent AS
WITH detail_lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_verified_lineage)
SELECT p.operation_token,a.attempt_token,a.ready_status,a.ready_stamp,a.request_body,a.request_digest,s.dispatch_token,s.started_at,
  g.grant_digest AS origin_grant_digest,g.external_fence_digest AS origin_fence,g.revoked_at AS origin_revoked_at,g.expires_at AS origin_expires_at
FROM detail_lineage p
JOIN serial_pilot_release_b_detail_ready_attempts a ON a.operation_token=p.operation_token AND a.round_id=p.round_id
  AND a.stage_index=p.stage_index
JOIN serial_pilot_release_b_detail_ready_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
  AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=a.grant_digest AND g.operation_token=p.operation_token
  AND g.mode='DISPATCH' AND g.round_id=p.round_id AND g.stage_index=p.stage_index AND g.lease_token=p.lease_token
  AND g.owner_grant_digest=p.owner_grant_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest
  AND g.proof_digest=p.detail_proof_digest AND p.detail_proof_verified_at<=g.approved_at AND g.approved_at<=a.prepared_at
  AND s.started_at<g.expires_at AND g.expires_at<=p.lease_until AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ready_cursors AS
WITH lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_verified_lineage)
SELECT p.*,r.observation_digest,r.observation_grant_digest,r.verified_at,s.ready_status AS recorded_ready_status,
  s.ready_stamp AS recorded_ready_stamp,s.attempt_token,s.dispatch_token,s.request_digest AS ready_request_digest,
  s.origin_grant_digest,s.origin_fence,g.external_fence_digest AS observer_fence
FROM lineage p
JOIN serial_pilot_release_b_detail_ready_results r ON r.operation_token=p.operation_token AND r.round_id=p.round_id
  AND r.stage_index=p.stage_index AND r.item_id=p.item_id AND r.next_stage=p.next_stage
  AND r.next_stage_index IS p.next_stage_index AND r.next_item_id IS p.next_item_id
JOIN serial_pilot_release_b_detail_ready_spent s ON s.operation_token=p.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=p.operation_token
  AND g.mode='OBSERVE' AND g.observer_attempt_token=s.attempt_token AND g.round_id=p.round_id AND g.stage_index=p.stage_index
  AND g.lease_token=p.lease_token AND g.owner_grant_digest=p.owner_grant_digest AND g.plan_digest=p.plan_digest
  AND g.pause_digest=p.pause_digest AND g.proof_digest=p.detail_proof_digest AND s.started_at<=g.approved_at
  AND (s.origin_revoked_at<=g.approved_at OR s.origin_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_scope p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.lease_token=NEW.lease_token
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.plan_digest=NEW.plan_digest AND p.pause_digest=NEW.pause_digest
   AND p.detail_proof_digest=NEW.proof_digest AND p.detail_proof_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_results r WHERE r.operation_token=p.operation_token)
   AND ((NEW.mode='DISPATCH' AND NEW.expires_at<=p.lease_until
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_attempts a WHERE a.operation_token=p.operation_token))
    OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_spent s
      WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
      AND (s.origin_revoked_at<=NEW.approved_at OR s.origin_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.operation_token<>NEW.operation_token
 OR OLD.round_id<>NEW.round_id OR OLD.stage_index<>NEW.stage_index OR OLD.lease_token<>NEW.lease_token
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.owner_grant_digest<>NEW.owner_grant_digest
 OR OLD.proof_digest<>NEW.proof_digest OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_grants
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR (a.round_id=NEW.round_id AND a.stage_index=NEW.stage_index) OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index
   AND p.ready_grant_digest=NEW.grant_digest AND p.mode='DISPATCH' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find','พักแก้ไฟล์','replacement',NEW.ready_status,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',p.pause_stamp,'replacement',NEW.ready_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p JOIN serial_pilot_release_b_detail_ready_attempts a
   ON a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.ready_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode='DISPATCH' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.ready_status=p.next_ready_status AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_result_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index)
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p JOIN serial_pilot_release_b_detail_ready_spent s
   ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token AND s.ready_status=p.next_ready_status
   JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=p.ready_grant_digest
     AND s.started_at<=g.approved_at AND (s.origin_revoked_at<=g.approved_at OR s.origin_expires_at<=g.approved_at)
   WHERE p.operation_token=NEW.operation_token AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.item_id=NEW.item_id
   AND p.mode='OBSERVE' AND p.ready_grant_digest=NEW.observation_grant_digest
   AND p.next_stage=NEW.next_stage AND p.next_stage_index IS NEW.next_stage_index AND p.next_item_id IS NEW.next_item_id
   AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_attempts
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_attempts
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_spends
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_spends
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_results
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_detail_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_results
BEGIN SELECT RAISE(ABORT,'release B DETAIL READY evidence retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_detail_ready_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('view','serial_pilot_release_b_detail_ready_verified_lineage','serial_pilot_release_b_detail_ready_verified_lineage',
  'CREATE VIEW serial_pilot_release_b_detail_ready_verified_lineage AS
WITH detail_spend AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_proof_spent)
SELECT d.round_id,d.spreadsheet_id,d.incident_fingerprint,d.job_id,d.expense_id,d.trace_id,d.source_version,d.source_revision,
  d.source_digest,d.posting_month,d.owner_grant_digest,d.notice_sheet_id,d.notice_sheet_name,d.daily_sheet_id,d.daily_sheet_name,
  d.raw_sheet_id,d.raw_sheet_name,d.detail_sheet_id,d.detail_sheet_name,d.notice_style_digest,d.origin_notice_identity,d.epoch_id,
  d.plan_json,d.plan_digest,d.item_count,d.stage_index,d.item_id,d.predecessor_ready_digest,d.operation_token,d.lease_token,
  d.lease_until,d.pacing_limit,d.admitted_at,d.raw_rows,d.ledger_entity_id,d.pause_digest,d.pause_stamp,d.ledger_prepare_token,
  d.ledger_dispatch_token,d.ledger_request_digest,d.ledger_target_row,d.ledger_before_rows,d.ledger_write_mode,d.ledger_marker,
  d.ledger_reservation_marker,d.ledger_before_digest,d.ledger_payload_digest,d.grid_digest,d.request_body,
  p.proof_digest AS detail_proof_digest,p.preimage_digest AS detail_preimage_digest,
  p.verified_at AS detail_proof_verified_at,p.grant_digest AS detail_proof_grant_digest,g.external_fence_digest AS detail_proof_fence,
  CASE WHEN d.stage_index<d.item_count THEN ''DETAIL'' ELSE ''FINAL'' END AS next_stage,
  CASE WHEN d.stage_index<d.item_count THEN d.stage_index+1 END AS next_stage_index,
  CASE WHEN d.stage_index<d.item_count THEN json_extract(d.plan_json,''$[''||d.stage_index||'']'') END AS next_item_id
FROM detail_spend d
JOIN serial_pilot_release_b_detail_proofs p ON p.operation_token=d.operation_token AND p.round_id=d.round_id
  AND p.stage_index=d.stage_index AND p.item_id=d.item_id AND p.prepare_token=d.ledger_prepare_token
  AND p.dispatch_token=d.ledger_dispatch_token AND p.request_digest=d.ledger_request_digest AND d.ledger_state=''VERIFIED''
  AND d.ledger_journal_updated_at=p.verified_at AND d.ledger_started_at<=p.verified_at
JOIN serial_pilot_release_b_detail_proof_grants g ON g.grant_digest=p.grant_digest AND g.operation_token=d.operation_token
  AND g.round_id=d.round_id AND g.stage_index=d.stage_index AND g.lease_token=d.lease_token AND g.owner_grant_digest=d.owner_grant_digest
  AND g.plan_digest=d.plan_digest AND g.pause_digest=d.pause_digest AND g.prepare_token=p.prepare_token
  AND g.dispatch_token=p.dispatch_token AND g.request_digest=p.request_digest AND d.ledger_started_at<=g.approved_at
  AND g.approved_at<=p.verified_at AND p.verified_at<g.expires_at AND (g.revoked_at IS NULL OR p.verified_at<=g.revoked_at)
  AND (d.writer_revoked_at<=g.approved_at OR d.writer_expires_at<=g.approved_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=d.spreadsheet_id AND i.entity_type=''EXPENSE''
  AND i.entity_id=d.ledger_entity_id AND i.projection=''DETAIL'' AND i.sheet_id=d.detail_sheet_id AND i.sheet_name=d.detail_sheet_name
  AND i.source_version=d.source_version AND i.source_digest=d.source_digest AND i.preimage_width=26
  AND i.preimage_digest=p.preimage_digest AND i.created_at=p.verified_at
WHERE d.item_count=json_array_length(d.plan_json) AND d.stage_index BETWEEN 1 AND d.item_count AND d.item_count<=500
  AND (d.stage_index=d.item_count OR (json_type(d.plan_json,''$[''||d.stage_index||'']'')=''text''
    AND length(json_extract(d.plan_json,''$[''||d.stage_index||'']'')) BETWEEN 6 AND 133
    AND json_extract(d.plan_json,''$[''||d.stage_index||'']'')<>d.item_id))'),
 ('view','serial_pilot_release_b_detail_ready_scope','serial_pilot_release_b_detail_ready_scope',
  'CREATE VIEW serial_pilot_release_b_detail_ready_scope AS
WITH detail_lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_verified_lineage)
SELECT d.*,CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
  THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM detail_lineage d
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_scope p
  WHERE p.operation_token=d.operation_token AND p.lease_token=d.lease_token AND p.stage_index=d.stage_index
    AND p.plan_digest=d.plan_digest AND p.pause_digest=d.pause_digest AND p.ledger_prepare_token=d.ledger_prepare_token
    AND p.ledger_dispatch_token=d.ledger_dispatch_token AND p.ledger_request_digest=d.ledger_request_digest
    AND p.ledger_journal_updated_at=d.detail_proof_verified_at AND p.ledger_state=''VERIFIED'')'),
 ('view','serial_pilot_release_b_detail_ready_authority','serial_pilot_release_b_detail_ready_authority',
  'CREATE VIEW serial_pilot_release_b_detail_ready_authority AS
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_detail_ready_scope p
JOIN serial_pilot_release_b_detail_ready_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.stage_index=p.stage_index AND g.lease_token=p.lease_token
  AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest AND g.proof_digest=p.detail_proof_digest
  AND p.detail_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND (g.mode=''OBSERVE'' OR (g.expires_at<=p.lease_until AND p.lease_until>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_grants other
    WHERE (other.operation_token=g.operation_token OR (other.round_id=g.round_id AND other.stage_index=g.stage_index))
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_b_detail_ready_spent','serial_pilot_release_b_detail_ready_spent',
  'CREATE VIEW serial_pilot_release_b_detail_ready_spent AS
WITH detail_lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_verified_lineage)
SELECT p.operation_token,a.attempt_token,a.ready_status,a.ready_stamp,a.request_body,a.request_digest,s.dispatch_token,s.started_at,
  g.grant_digest AS origin_grant_digest,g.external_fence_digest AS origin_fence,g.revoked_at AS origin_revoked_at,g.expires_at AS origin_expires_at
FROM detail_lineage p
JOIN serial_pilot_release_b_detail_ready_attempts a ON a.operation_token=p.operation_token AND a.round_id=p.round_id
  AND a.stage_index=p.stage_index
JOIN serial_pilot_release_b_detail_ready_spends s ON s.operation_token=p.operation_token AND s.attempt_token=a.attempt_token
  AND s.request_digest=a.request_digest AND a.prepared_at<=s.started_at
JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=a.grant_digest AND g.operation_token=p.operation_token
  AND g.mode=''DISPATCH'' AND g.round_id=p.round_id AND g.stage_index=p.stage_index AND g.lease_token=p.lease_token
  AND g.owner_grant_digest=p.owner_grant_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest
  AND g.proof_digest=p.detail_proof_digest AND p.detail_proof_verified_at<=g.approved_at AND g.approved_at<=a.prepared_at
  AND s.started_at<g.expires_at AND g.expires_at<=p.lease_until AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)'),
 ('view','serial_pilot_release_b_detail_ready_cursors','serial_pilot_release_b_detail_ready_cursors',
  'CREATE VIEW serial_pilot_release_b_detail_ready_cursors AS
WITH lineage AS MATERIALIZED (SELECT * FROM serial_pilot_release_b_detail_ready_verified_lineage)
SELECT p.*,r.observation_digest,r.observation_grant_digest,r.verified_at,s.ready_status AS recorded_ready_status,
  s.ready_stamp AS recorded_ready_stamp,s.attempt_token,s.dispatch_token,s.request_digest AS ready_request_digest,
  s.origin_grant_digest,s.origin_fence,g.external_fence_digest AS observer_fence
FROM lineage p
JOIN serial_pilot_release_b_detail_ready_results r ON r.operation_token=p.operation_token AND r.round_id=p.round_id
  AND r.stage_index=p.stage_index AND r.item_id=p.item_id AND r.next_stage=p.next_stage
  AND r.next_stage_index IS p.next_stage_index AND r.next_item_id IS p.next_item_id
JOIN serial_pilot_release_b_detail_ready_spent s ON s.operation_token=p.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=p.operation_token
  AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token AND g.round_id=p.round_id AND g.stage_index=p.stage_index
  AND g.lease_token=p.lease_token AND g.owner_grant_digest=p.owner_grant_digest AND g.plan_digest=p.plan_digest
  AND g.pause_digest=p.pause_digest AND g.proof_digest=p.detail_proof_digest AND s.started_at<=g.approved_at
  AND (s.origin_revoked_at<=g.approved_at OR s.origin_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)'),
 ('trigger','serial_pilot_release_b_detail_ready_grant_guard','serial_pilot_release_b_detail_ready_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR (g.round_id=NEW.round_id AND g.stage_index=NEW.stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_scope p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.lease_token=NEW.lease_token
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.plan_digest=NEW.plan_digest AND p.pause_digest=NEW.pause_digest
   AND p.detail_proof_digest=NEW.proof_digest AND p.detail_proof_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_results r WHERE r.operation_token=p.operation_token)
   AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_attempts a WHERE a.operation_token=p.operation_token))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_spent s
      WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at
      AND (s.origin_revoked_at<=NEW.approved_at OR s.origin_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY grant unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_grant_update','serial_pilot_release_b_detail_ready_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.operation_token<>NEW.operation_token
 OR OLD.round_id<>NEW.round_id OR OLD.stage_index<>NEW.stage_index OR OLD.lease_token<>NEW.lease_token
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.owner_grant_digest<>NEW.owner_grant_digest
 OR OLD.proof_digest<>NEW.proof_digest OR OLD.worker_version<>NEW.worker_version OR OLD.reader_digest<>NEW.reader_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_grant_no_delete','serial_pilot_release_b_detail_ready_grants',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_grants
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY grant retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_attempt_guard','serial_pilot_release_b_detail_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR (a.round_id=NEW.round_id AND a.stage_index=NEW.stage_index) OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index
   AND p.ready_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY attempt unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_spend_guard','serial_pilot_release_b_detail_ready_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p JOIN serial_pilot_release_b_detail_ready_attempts a
   ON a.operation_token=p.operation_token AND a.round_id=p.round_id AND a.stage_index=p.stage_index AND a.grant_digest=p.ready_grant_digest
   WHERE p.operation_token=NEW.operation_token AND p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.ready_status=p.next_ready_status AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY spend unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_result_guard','serial_pilot_release_b_detail_ready_results',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_result_guard
BEFORE INSERT ON serial_pilot_release_b_detail_ready_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR (r.round_id=NEW.round_id AND r.stage_index=NEW.stage_index)
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p JOIN serial_pilot_release_b_detail_ready_spent s
   ON s.operation_token=p.operation_token AND s.attempt_token=p.observer_attempt_token AND s.ready_status=p.next_ready_status
   JOIN serial_pilot_release_b_detail_ready_grants g ON g.grant_digest=p.ready_grant_digest
     AND s.started_at<=g.approved_at AND (s.origin_revoked_at<=g.approved_at OR s.origin_expires_at<=g.approved_at)
   WHERE p.operation_token=NEW.operation_token AND p.round_id=NEW.round_id AND p.stage_index=NEW.stage_index AND p.item_id=NEW.item_id
   AND p.mode=''OBSERVE'' AND p.ready_grant_digest=NEW.observation_grant_digest
   AND p.next_stage=NEW.next_stage AND p.next_stage_index IS NEW.next_stage_index AND p.next_item_id IS NEW.next_item_id
   AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY result unverified''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_attempt_no_update','serial_pilot_release_b_detail_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_attempts
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_attempt_no_delete','serial_pilot_release_b_detail_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_attempts
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_spend_no_update','serial_pilot_release_b_detail_ready_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_spends
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_spend_no_delete','serial_pilot_release_b_detail_ready_spends',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_spends
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_result_no_update','serial_pilot_release_b_detail_ready_results',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_detail_ready_results
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_detail_ready_result_no_delete','serial_pilot_release_b_detail_ready_results',
  'CREATE TRIGGER serial_pilot_release_b_detail_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_detail_ready_results
BEGIN SELECT RAISE(ABORT,''release B DETAIL READY evidence retained''); END'))
SELECT verified FROM serial_pilot_release_b_detail_proof_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));
