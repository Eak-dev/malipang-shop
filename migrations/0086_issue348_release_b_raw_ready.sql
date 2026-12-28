-- The typed DETAIL cursor preserves the original RAW claim, operation, lease and pacing witness.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_raw_proofs(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  proof_digest TEXT NOT NULL CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_b_raw_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_ready_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_raw_proofs(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN ('พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ')),
  ready_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_ready_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_raw_ready_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_raw_ready_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_raw_ready_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_raw_ready_grants(grant_digest),
  observation_digest TEXT NOT NULL CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^a-f0-9]*'),
  next_stage TEXT NOT NULL CHECK(next_stage='DETAIL'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_ready_lineage AS
SELECT d.*,p.proof_digest AS raw_proof_digest,p.preimage_digest AS raw_preimage_digest,p.verified_at AS raw_proof_verified_at,
  send.dispatch_token AS ledger_dispatch_token,p.grant_digest AS raw_proof_grant_digest,
  g.external_fence_digest AS raw_proof_fence
FROM serial_pilot_release_b_raw_ledger_retained d
JOIN serial_pilot_release_b_raw_ledger_spends send ON send.round_id=d.round_id AND send.prepare_token=d.ledger_prepare_token
  AND send.request_digest=d.ledger_request_digest AND send.started_at>=d.ledger_prepared_at
JOIN serial_pilot_release_b_raw_proofs p ON p.round_id=d.round_id AND p.prepare_token=d.ledger_prepare_token
  AND p.dispatch_token=send.dispatch_token AND p.request_digest=d.ledger_request_digest AND p.verified_at>=send.started_at
JOIN serial_pilot_release_b_raw_proof_grants g ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id
  AND g.owner_grant_digest=d.owner_grant_digest AND g.prepare_token=p.prepare_token AND g.dispatch_token=p.dispatch_token
  AND g.request_digest=p.request_digest AND g.approved_at<=p.verified_at AND p.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR p.verified_at<=g.revoked_at)
JOIN stable_projection_writes journal ON journal.rowid=d.ledger_journal_rowid AND journal.state='VERIFIED' AND journal.updated_at=p.verified_at
JOIN stable_expense_projection_preimages image ON image.spreadsheet_id=d.spreadsheet_id AND image.entity_type='EXPENSE'
  AND image.entity_id=d.expense_id AND image.projection='EXPENSE_RAW' AND image.sheet_id=d.raw_sheet_id
  AND image.sheet_name=d.raw_sheet_name AND image.source_version=d.source_version AND image.source_digest=d.source_digest
  AND image.preimage_width=26 AND image.preimage_digest=p.preimage_digest AND image.created_at=p.verified_at;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_ready_scope AS
SELECT d.*,CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
  THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status
FROM serial_pilot_release_b_raw_ready_lineage d
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_scope p WHERE p.round_id=d.round_id AND p.raw_lease_token=d.raw_lease_token
  AND p.raw_operation_token=d.raw_operation_token AND p.ledger_prepare_token=d.ledger_prepare_token
  AND p.ledger_dispatch_token=d.ledger_dispatch_token AND p.ledger_request_digest=d.ledger_request_digest
  AND p.ledger_journal_updated_at=d.raw_proof_verified_at AND p.ledger_state='VERIFIED');

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_ready_authority AS
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_raw_ready_scope p
JOIN serial_pilot_release_b_raw_ready_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.proof_digest=p.raw_proof_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.raw_proof_digest=NEW.proof_digest AND p.raw_proof_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_results WHERE round_id=p.round_id)
   AND ((NEW.mode='DISPATCH' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_attempts WHERE round_id=p.round_id))
    OR (NEW.mode='OBSERVE' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_spends s
      WHERE s.round_id=p.round_id AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,'release B RAW READY grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.proof_digest<>NEW.proof_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B RAW READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ready_grants
BEGIN SELECT RAISE(ABORT,'release B RAW READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ready_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_attempts a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_authority p WHERE p.round_id=NEW.round_id
   AND p.ready_grant_digest=NEW.grant_digest AND p.mode='DISPATCH' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp<>p.pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,'-7 hours') BETWEEN 0 AND 5
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',1,'endColumnIndex',2),'find','พักแก้ไฟล์','replacement',NEW.ready_status,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,'startRowIndex',0,'endRowIndex',1,
       'startColumnIndex',2,'endColumnIndex',3),'find',p.pause_stamp,'replacement',NEW.ready_stamp,'matchCase',json('true'),
       'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release B RAW READY attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ready_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_authority p JOIN serial_pilot_release_b_raw_ready_attempts a
   ON a.round_id=p.round_id AND a.grant_digest=p.ready_grant_digest WHERE p.round_id=NEW.round_id AND p.mode='DISPATCH'
   AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.ready_status=p.next_ready_status
   AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release B RAW READY spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_result_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ready_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_authority p JOIN serial_pilot_release_b_raw_ready_spends s
   ON s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_b_raw_ready_attempts a ON a.round_id=s.round_id AND a.attempt_token=s.attempt_token
     AND a.request_digest=s.request_digest AND a.ready_status=p.next_ready_status AND a.prepared_at<=s.started_at
   JOIN serial_pilot_release_b_raw_ready_grants origin ON origin.grant_digest=a.grant_digest AND origin.round_id=p.round_id
     AND origin.owner_grant_digest=p.owner_grant_digest AND origin.proof_digest=p.raw_proof_digest AND origin.mode='DISPATCH'
     AND origin.approved_at<=a.prepared_at AND s.started_at<origin.expires_at
     AND (origin.revoked_at IS NULL OR s.started_at<=origin.revoked_at)
   WHERE p.round_id=NEW.round_id AND p.mode='OBSERVE' AND p.ready_grant_digest=NEW.observation_grant_digest
   AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,'release B RAW READY result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,'release B RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,'release B RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ready_spends
BEGIN SELECT RAISE(ABORT,'release B RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ready_spends
BEGIN SELECT RAISE(ABORT,'release B RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ready_results
BEGIN SELECT RAISE(ABORT,'release B RAW READY evidence retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_raw_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ready_results
BEGIN SELECT RAISE(ABORT,'release B RAW READY evidence retained'); END;

-- SQLite and Wrangler omit IF NOT EXISTS and may normalize whitespace.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_raw_ready_integrity AS
WITH expected(type,name,tbl_name,definition) AS (VALUES
 ('view','serial_pilot_release_b_raw_ready_lineage','serial_pilot_release_b_raw_ready_lineage',
  'CREATE VIEW serial_pilot_release_b_raw_ready_lineage AS
SELECT d.*,p.proof_digest AS raw_proof_digest,p.preimage_digest AS raw_preimage_digest,p.verified_at AS raw_proof_verified_at,
  send.dispatch_token AS ledger_dispatch_token,p.grant_digest AS raw_proof_grant_digest,
  g.external_fence_digest AS raw_proof_fence
FROM serial_pilot_release_b_raw_ledger_retained d
JOIN serial_pilot_release_b_raw_ledger_spends send ON send.round_id=d.round_id AND send.prepare_token=d.ledger_prepare_token
  AND send.request_digest=d.ledger_request_digest AND send.started_at>=d.ledger_prepared_at
JOIN serial_pilot_release_b_raw_proofs p ON p.round_id=d.round_id AND p.prepare_token=d.ledger_prepare_token
  AND p.dispatch_token=send.dispatch_token AND p.request_digest=d.ledger_request_digest AND p.verified_at>=send.started_at
JOIN serial_pilot_release_b_raw_proof_grants g ON g.grant_digest=p.grant_digest AND g.round_id=p.round_id
  AND g.owner_grant_digest=d.owner_grant_digest AND g.prepare_token=p.prepare_token AND g.dispatch_token=p.dispatch_token
  AND g.request_digest=p.request_digest AND g.approved_at<=p.verified_at AND p.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR p.verified_at<=g.revoked_at)
JOIN stable_projection_writes journal ON journal.rowid=d.ledger_journal_rowid AND journal.state=''VERIFIED'' AND journal.updated_at=p.verified_at
JOIN stable_expense_projection_preimages image ON image.spreadsheet_id=d.spreadsheet_id AND image.entity_type=''EXPENSE''
  AND image.entity_id=d.expense_id AND image.projection=''EXPENSE_RAW'' AND image.sheet_id=d.raw_sheet_id
  AND image.sheet_name=d.raw_sheet_name AND image.source_version=d.source_version AND image.source_digest=d.source_digest
  AND image.preimage_width=26 AND image.preimage_digest=p.preimage_digest AND image.created_at=p.verified_at'),
 ('view','serial_pilot_release_b_raw_ready_scope','serial_pilot_release_b_raw_ready_scope',
  'CREATE VIEW serial_pilot_release_b_raw_ready_scope AS
SELECT d.*,CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'')
  THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_b_raw_ready_lineage d
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_scope p WHERE p.round_id=d.round_id AND p.raw_lease_token=d.raw_lease_token
  AND p.raw_operation_token=d.raw_operation_token AND p.ledger_prepare_token=d.ledger_prepare_token
  AND p.ledger_dispatch_token=d.ledger_dispatch_token AND p.ledger_request_digest=d.ledger_request_digest
  AND p.ledger_journal_updated_at=d.raw_proof_verified_at AND p.ledger_state=''VERIFIED'')'),
 ('view','serial_pilot_release_b_raw_ready_authority','serial_pilot_release_b_raw_ready_authority',
  'CREATE VIEW serial_pilot_release_b_raw_ready_authority AS
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM serial_pilot_release_b_raw_ready_scope p
JOIN serial_pilot_release_b_raw_ready_grants g ON g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest
  AND g.proof_digest=p.raw_proof_digest
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('trigger','serial_pilot_release_b_raw_ready_grant_guard','serial_pilot_release_b_raw_ready_grants',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_scope p WHERE p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.raw_proof_digest=NEW.proof_digest AND p.raw_proof_verified_at<=NEW.approved_at
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_results WHERE round_id=p.round_id)
   AND ((NEW.mode=''DISPATCH'' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_attempts WHERE round_id=p.round_id))
    OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_spends s
      WHERE s.round_id=p.round_id AND s.attempt_token=NEW.observer_attempt_token AND s.started_at<=NEW.approved_at))))
BEGIN SELECT RAISE(ABORT,''release B RAW READY grant unverified''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_grant_update','serial_pilot_release_b_raw_ready_grants',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.proof_digest<>NEW.proof_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B RAW READY grant retained''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_grant_no_delete','serial_pilot_release_b_raw_ready_grants',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ready_grants
BEGIN SELECT RAISE(ABORT,''release B RAW READY grant retained''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_attempt_guard','serial_pilot_release_b_raw_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ready_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_attempts a WHERE a.rowid=NEW.rowid OR a.round_id=NEW.round_id
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_authority p WHERE p.round_id=NEW.round_id
   AND p.ready_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp<>p.pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release B RAW READY attempt unverified''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_spend_guard','serial_pilot_release_b_raw_ready_spends',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ready_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_spends s WHERE s.rowid=NEW.rowid OR s.round_id=NEW.round_id
   OR s.attempt_token IN (NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN (NEW.attempt_token,NEW.dispatch_token))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_authority p JOIN serial_pilot_release_b_raw_ready_attempts a
   ON a.round_id=p.round_id AND a.grant_digest=p.ready_grant_digest WHERE p.round_id=NEW.round_id AND p.mode=''DISPATCH''
   AND a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.ready_status=p.next_ready_status
   AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release B RAW READY spend unverified''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_result_guard','serial_pilot_release_b_raw_ready_results',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_result_guard
BEFORE INSERT ON serial_pilot_release_b_raw_ready_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_results r WHERE r.rowid=NEW.rowid OR r.round_id=NEW.round_id
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_authority p JOIN serial_pilot_release_b_raw_ready_spends s
   ON s.round_id=p.round_id AND s.attempt_token=p.observer_attempt_token
   JOIN serial_pilot_release_b_raw_ready_attempts a ON a.round_id=s.round_id AND a.attempt_token=s.attempt_token
     AND a.request_digest=s.request_digest AND a.ready_status=p.next_ready_status AND a.prepared_at<=s.started_at
   JOIN serial_pilot_release_b_raw_ready_grants origin ON origin.grant_digest=a.grant_digest AND origin.round_id=p.round_id
     AND origin.owner_grant_digest=p.owner_grant_digest AND origin.proof_digest=p.raw_proof_digest AND origin.mode=''DISPATCH''
     AND origin.approved_at<=a.prepared_at AND s.started_at<origin.expires_at
     AND (origin.revoked_at IS NULL OR s.started_at<=origin.revoked_at)
   WHERE p.round_id=NEW.round_id AND p.mode=''OBSERVE'' AND p.ready_grant_digest=NEW.observation_grant_digest
   AND s.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at)
BEGIN SELECT RAISE(ABORT,''release B RAW READY result unverified''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_attempt_no_update','serial_pilot_release_b_raw_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,''release B RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_attempt_no_delete','serial_pilot_release_b_raw_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ready_attempts
BEGIN SELECT RAISE(ABORT,''release B RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_spend_no_update','serial_pilot_release_b_raw_ready_spends',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ready_spends
BEGIN SELECT RAISE(ABORT,''release B RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_spend_no_delete','serial_pilot_release_b_raw_ready_spends',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ready_spends
BEGIN SELECT RAISE(ABORT,''release B RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_result_no_update','serial_pilot_release_b_raw_ready_results',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_raw_ready_results
BEGIN SELECT RAISE(ABORT,''release B RAW READY evidence retained''); END'),
 ('trigger','serial_pilot_release_b_raw_ready_result_no_delete','serial_pilot_release_b_raw_ready_results',
  'CREATE TRIGGER serial_pilot_release_b_raw_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_raw_ready_results
BEGIN SELECT RAISE(ABORT,''release B RAW READY evidence retained''); END')
), programs AS (
  SELECT 1 AS expected,type,name,tbl_name,definition FROM expected
  UNION ALL SELECT 0,type,name,tbl_name,sql FROM sqlite_schema WHERE name IN (SELECT name FROM expected)
), normalized AS (
  SELECT expected,type,name,tbl_name,
    trim(replace(replace(replace(replace(replace(replace(definition,char(13),' '),char(10),' '),char(9),' '),'  ',' '),'  ',' '),'  ',' ')) AS definition
  FROM programs
)
SELECT verified FROM serial_pilot_release_b_raw_proof_integrity
WHERE NOT EXISTS(SELECT 1 FROM normalized e WHERE e.expected=1 AND NOT EXISTS(
  SELECT 1 FROM normalized s WHERE s.expected=0 AND s.type=e.type AND s.name=e.name AND s.tbl_name=e.tbl_name
    AND s.definition=e.definition));
