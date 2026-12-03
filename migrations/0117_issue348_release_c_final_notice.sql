-- A FINAL admission seals the business rows. This protocol changes only the two notice cells.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_final_notice_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(round_id),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(admission_token),
  admission_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(admission_digest),
  phase TEXT NOT NULL CHECK(phase IN ('PAUSE','READY')),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_final_notice_attempts(attempt_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode='OBSERVE')=(observer_attempt_token IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_final_notice_attempts (
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(round_id),
  phase TEXT NOT NULL CHECK(phase IN ('PAUSE','READY')),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_final_notice_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  previous_status TEXT NOT NULL,
  previous_stamp TEXT NOT NULL CHECK(length(previous_stamp) BETWEEN 1 AND 128),
  next_status TEXT NOT NULL,
  next_stamp TEXT NOT NULL CHECK(length(next_stamp) BETWEEN 1 AND 128 AND next_stamp<>previous_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=4096),
  request_digest TEXT NOT NULL UNIQUE CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at),
  PRIMARY KEY(round_id,phase)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_final_notice_spends (
  attempt_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_final_notice_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_final_notice_attempts(request_digest),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_final_notice_observations (
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(round_id),
  phase TEXT NOT NULL CHECK(phase IN ('PAUSE','READY')),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_final_notice_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_final_notice_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_final_notice_grants(grant_digest),
  request_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_final_notice_attempts(request_digest),
  observation_token TEXT NOT NULL UNIQUE CHECK(length(observation_token)=36 AND observation_token NOT IN(attempt_token,dispatch_token)),
  observation_digest TEXT NOT NULL UNIQUE CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at),
  PRIMARY KEY(round_id,phase)
) STRICT;

-- Sealed evidence can be read with no current lease. A scoped live observation still
-- needs the matching held operation, current month and original spent request.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_final_notice_hold AS
SELECT h.*,p.plan_digest,p.receipt_digest,p.plan_json,p.item_count,a.admission_token,a.admission_digest,a.manifest_digest,
  a.provider_digest,a.recorded_at AS admission_recorded_at,a.scope_witness,
  json_extract(a.scope_witness,'$[6]') AS admitted_ready_status,json_extract(a.scope_witness,'$[7]') AS admitted_ready_stamp,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs j WHERE j.status='REVIEW')
    THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status
FROM serial_pilot_release_c_final_admissions a
JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=a.round_id AND g.grant_digest=a.grant_digest
JOIN serial_pilot_release_c_detail_plans p ON p.round_id=a.round_id AND p.plan_digest=g.plan_digest AND p.receipt_digest=g.receipt_digest
JOIN serial_pilot_release_c_final_unconsumed_hold h ON h.round_id=a.round_id AND h.spreadsheet_id=g.spreadsheet_id AND h.c_job_id=g.c_job_id
  AND h.operation_token=g.operation_token AND h.lease_token=g.lease_token
  AND h.attempt_count=p.item_count+2 AND h.c_epoch_id=json_extract(a.scope_witness,'$[0]')
  AND h.c_source_revision=json_extract(a.scope_witness,'$[1]') AND h.c_source_digest=json_extract(a.scope_witness,'$[2]')
  AND h.admitted_at=json_extract(a.scope_witness,'$[3]') AND h.lease_until=json_extract(a.scope_witness,'$[4]')
  AND h.pacing_total_admissions=json_extract(a.scope_witness,'$[5]') AND h.pause_stamp=json_extract(a.scope_witness,'$[8]')
  AND h.claim_updated_at=json_extract(a.scope_witness,'$[9]');

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_final_notice_receipts AS
SELECT o.*,a.previous_status,a.previous_stamp,a.next_status,a.next_stamp,a.prepared_at,a.request_body,
  h.admission_token,h.admission_digest,h.manifest_digest,h.provider_digest,h.scope_witness,
  g.worker_version,g.reader_digest,g.external_fence_digest,origin.spreadsheet_id,origin.c_job_id,origin.operation_token,origin.lease_token
FROM serial_pilot_release_c_final_notice_observations o
JOIN serial_pilot_release_c_final_admissions h ON h.round_id=o.round_id
JOIN serial_pilot_release_c_final_admission_grants origin ON origin.grant_digest=h.grant_digest AND origin.round_id=h.round_id
JOIN serial_pilot_release_c_final_notice_attempts a ON a.round_id=o.round_id AND a.phase=o.phase
  AND a.attempt_token=o.attempt_token AND a.request_digest=o.request_digest
JOIN serial_pilot_release_c_final_notice_spends s ON s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
  AND s.dispatch_token=o.dispatch_token
JOIN serial_pilot_release_c_final_notice_grants g ON g.grant_digest=o.observation_grant_digest
  AND g.round_id=o.round_id AND g.phase=o.phase AND g.admission_token=h.admission_token AND g.admission_digest=h.admission_digest
  AND g.mode='OBSERVE' AND g.observer_attempt_token=s.attempt_token AND g.grant_digest<>a.grant_digest
  AND s.started_at<=g.approved_at AND g.approved_at<=o.verified_at AND o.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR o.verified_at<=g.revoked_at);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_final_notice_phases AS
SELECT h.*,phase.phase,CASE WHEN phase.phase='PAUSE' THEN h.admission_recorded_at ELSE p.verified_at END AS prior_verified_at,
  CASE WHEN phase.phase='PAUSE' THEN h.admitted_ready_status ELSE p.next_status END AS previous_status,
  CASE WHEN phase.phase='PAUSE' THEN h.admitted_ready_stamp ELSE p.next_stamp END AS previous_stamp,
  CASE WHEN phase.phase='PAUSE' THEN 'พักแก้ไฟล์' ELSE h.next_ready_status END AS next_status
FROM serial_pilot_release_c_final_notice_hold h
CROSS JOIN (SELECT 'PAUSE' AS phase UNION ALL SELECT 'READY') phase
LEFT JOIN serial_pilot_release_c_final_notice_receipts p ON phase.phase='READY' AND p.round_id=h.round_id AND p.phase='PAUSE'
  AND p.admission_token=h.admission_token AND p.admission_digest=h.admission_digest
WHERE phase.phase='PAUSE' OR p.round_id IS NOT NULL;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_final_notice_authority AS
SELECT h.*,g.grant_digest AS notice_grant_digest,g.mode,g.worker_version,g.reader_digest,g.external_fence_digest,g.observer_attempt_token
FROM serial_pilot_release_c_final_notice_phases h
JOIN serial_pilot_release_c_final_notice_grants g ON g.round_id=h.round_id AND g.admission_token=h.admission_token
  AND g.admission_digest=h.admission_digest AND g.phase=h.phase AND g.approved_at>=h.prior_verified_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (g.mode='OBSERVE' OR g.expires_at<=h.lease_until);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_grant_insert
BEFORE INSERT ON serial_pilot_release_c_final_notice_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_integrity)
  OR NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_observations o WHERE o.round_id=NEW.round_id AND o.phase=NEW.phase)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_phases h WHERE h.round_id=NEW.round_id AND h.phase=NEW.phase
    AND h.admission_token=NEW.admission_token AND h.admission_digest=NEW.admission_digest AND h.prior_verified_at<=NEW.approved_at
    AND (NEW.mode='OBSERVE' OR (NEW.expires_at<=h.lease_until AND NOT EXISTS(
      SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a WHERE a.round_id=h.round_id AND a.phase=h.phase))))
  OR (NEW.mode='OBSERVE' AND NOT EXISTS(
    SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a
    JOIN serial_pilot_release_c_final_notice_spends s ON s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
    JOIN serial_pilot_release_c_final_notice_grants g ON g.grant_digest=a.grant_digest AND g.mode='DISPATCH'
    WHERE a.round_id=NEW.round_id AND a.phase=NEW.phase AND a.attempt_token=NEW.observer_attempt_token
      AND g.admission_token=NEW.admission_token AND g.admission_digest=NEW.admission_digest
      AND s.started_at<=NEW.approved_at AND (g.revoked_at<=NEW.approved_at OR g.expires_at<=NEW.approved_at)))
  -- FINAL READY stays fenced until its atomic C disposition is installed.
  OR NEW.phase='READY'
BEGIN SELECT RAISE(ABORT,'release C FINAL notice grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_grant_update
BEFORE UPDATE ON serial_pilot_release_c_final_notice_grants
WHEN NEW.rowid<>OLD.rowid OR NEW.grant_digest<>OLD.grant_digest OR NEW.round_id<>OLD.round_id
  OR NEW.admission_token<>OLD.admission_token OR NEW.admission_digest<>OLD.admission_digest OR NEW.phase<>OLD.phase
  OR NEW.mode<>OLD.mode OR NEW.observer_attempt_token IS NOT OLD.observer_attempt_token
  OR NEW.worker_version<>OLD.worker_version OR NEW.reader_digest<>OLD.reader_digest OR NEW.external_fence_digest<>OLD.external_fence_digest
  OR NEW.approved_at<>OLD.approved_at OR NEW.expires_at<>OLD.expires_at OR OLD.revoked_at IS NOT NULL
  OR NEW.revoked_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C FINAL notice grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_attempt_insert
BEFORE INSERT ON serial_pilot_release_c_final_notice_attempts
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
  OR NEW.prepared_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a WHERE a.rowid=NEW.rowid OR a.attempt_token=NEW.attempt_token
    OR a.grant_digest=NEW.grant_digest OR a.request_digest=NEW.request_digest OR (a.round_id=NEW.round_id AND a.phase=NEW.phase))
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_authority p WHERE p.round_id=NEW.round_id
    AND p.phase=NEW.phase AND p.mode='DISPATCH' AND p.notice_grant_digest=NEW.grant_digest
    AND p.previous_status=NEW.previous_status AND p.previous_stamp=NEW.previous_stamp AND p.next_status=NEW.next_status
    AND NEW.attempt_token NOT IN(p.admission_token,p.operation_token,p.lease_token)
    AND json(NEW.request_body)=json_object('requests',json_array(
      json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,
        'startRowIndex',0,'endRowIndex',1,'startColumnIndex',1,'endColumnIndex',2),
        'find',NEW.previous_status,'replacement',NEW.next_status,'matchCase',json('true'),'matchEntireCell',json('true'),
        'searchByRegex',json('false'),'includeFormulas',json('false'))),
      json_object('findReplace',json_object('range',json_object('sheetId',p.notice_sheet_id,
        'startRowIndex',0,'endRowIndex',1,'startColumnIndex',2,'endColumnIndex',3),
        'find',NEW.previous_stamp,'replacement',NEW.next_stamp,'matchCase',json('true'),'matchEntireCell',json('true'),
        'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release C FINAL notice attempt unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_spend_insert
BEFORE INSERT ON serial_pilot_release_c_final_notice_spends
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
  OR NEW.started_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_spends s WHERE s.rowid=NEW.rowid
    OR s.attempt_token=NEW.attempt_token OR s.dispatch_token=NEW.dispatch_token)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a JOIN serial_pilot_release_c_final_notice_authority p
    ON p.round_id=a.round_id AND p.phase=a.phase AND p.mode='DISPATCH' AND p.notice_grant_digest=a.grant_digest
      AND p.previous_status=a.previous_status AND p.previous_stamp=a.previous_stamp AND p.next_status=a.next_status
    WHERE a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at
      AND NEW.dispatch_token NOT IN(p.admission_token,p.operation_token,p.lease_token))
BEGIN SELECT RAISE(ABORT,'release C FINAL notice spend unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_observation_insert
BEFORE INSERT ON serial_pilot_release_c_final_notice_observations
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
  OR NEW.verified_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_observations o WHERE o.rowid=NEW.rowid
    OR o.attempt_token=NEW.attempt_token OR o.dispatch_token=NEW.dispatch_token OR o.observation_grant_digest=NEW.observation_grant_digest
    OR o.observation_token=NEW.observation_token OR o.observation_digest=NEW.observation_digest
    OR (o.round_id=NEW.round_id AND o.phase=NEW.phase))
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_authority p
    JOIN serial_pilot_release_c_final_notice_attempts a ON a.round_id=p.round_id AND a.phase=p.phase
      AND a.attempt_token=p.observer_attempt_token AND a.previous_status=p.previous_status AND a.previous_stamp=p.previous_stamp
      AND a.next_status=p.next_status
    JOIN serial_pilot_release_c_final_notice_spends s ON s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
    WHERE p.round_id=NEW.round_id AND p.phase=NEW.phase AND p.mode='OBSERVE'
      AND p.notice_grant_digest=NEW.observation_grant_digest AND p.observer_attempt_token=NEW.attempt_token
      AND s.dispatch_token=NEW.dispatch_token AND a.request_digest=NEW.request_digest AND s.started_at<=NEW.verified_at
      AND NEW.observation_token NOT IN(p.admission_token,p.operation_token,p.lease_token))
BEGIN SELECT RAISE(ABORT,'release C FINAL notice observation unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_notice_grants
BEGIN SELECT RAISE(ABORT,'release C FINAL notice grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_final_notice_attempts
BEGIN SELECT RAISE(ABORT,'release C FINAL notice attempt retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_notice_attempts
BEGIN SELECT RAISE(ABORT,'release C FINAL notice attempt retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_final_notice_spends
BEGIN SELECT RAISE(ABORT,'release C FINAL notice spend retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_notice_spends
BEGIN SELECT RAISE(ABORT,'release C FINAL notice spend retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_observation_no_update
BEFORE UPDATE ON serial_pilot_release_c_final_notice_observations
BEGIN SELECT RAISE(ABORT,'release C FINAL notice observation retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_final_notice_observation_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_notice_observations
BEGIN SELECT RAISE(ABORT,'release C FINAL notice observation retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_final_notice_integrity AS
WITH expected(type,name,tbl_name,sql) AS (VALUES
  ('table','serial_pilot_release_c_final_notice_attempts','serial_pilot_release_c_final_notice_attempts','CREATE TABLE serial_pilot_release_c_final_notice_attempts (
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(round_id),
  phase TEXT NOT NULL CHECK(phase IN (''PAUSE'',''READY'')),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_final_notice_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  previous_status TEXT NOT NULL,
  previous_stamp TEXT NOT NULL CHECK(length(previous_stamp) BETWEEN 1 AND 128),
  next_status TEXT NOT NULL,
  next_stamp TEXT NOT NULL CHECK(length(next_stamp) BETWEEN 1 AND 128 AND next_stamp<>previous_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=4096),
  request_digest TEXT NOT NULL UNIQUE CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at),
  PRIMARY KEY(round_id,phase)
) STRICT'),
  ('table','serial_pilot_release_c_final_notice_grants','serial_pilot_release_c_final_notice_grants','CREATE TABLE serial_pilot_release_c_final_notice_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(round_id),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(admission_token),
  admission_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(admission_digest),
  phase TEXT NOT NULL CHECK(phase IN (''PAUSE'',''READY'')),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_final_notice_attempts(attempt_token),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
  ('table','serial_pilot_release_c_final_notice_observations','serial_pilot_release_c_final_notice_observations','CREATE TABLE serial_pilot_release_c_final_notice_observations (
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_final_admissions(round_id),
  phase TEXT NOT NULL CHECK(phase IN (''PAUSE'',''READY'')),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_final_notice_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_final_notice_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_final_notice_grants(grant_digest),
  request_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_final_notice_attempts(request_digest),
  observation_token TEXT NOT NULL UNIQUE CHECK(length(observation_token)=36 AND observation_token NOT IN(attempt_token,dispatch_token)),
  observation_digest TEXT NOT NULL UNIQUE CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at),
  PRIMARY KEY(round_id,phase)
) STRICT'),
  ('table','serial_pilot_release_c_final_notice_spends','serial_pilot_release_c_final_notice_spends','CREATE TABLE serial_pilot_release_c_final_notice_spends (
  attempt_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_final_notice_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_final_notice_attempts(request_digest),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
  ('trigger','serial_pilot_release_c_final_notice_attempt_insert','serial_pilot_release_c_final_notice_attempts','CREATE TRIGGER serial_pilot_release_c_final_notice_attempt_insert
BEFORE INSERT ON serial_pilot_release_c_final_notice_attempts
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
  OR NEW.prepared_at IS NOT strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a WHERE a.rowid=NEW.rowid OR a.attempt_token=NEW.attempt_token
    OR a.grant_digest=NEW.grant_digest OR a.request_digest=NEW.request_digest OR (a.round_id=NEW.round_id AND a.phase=NEW.phase))
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_authority p WHERE p.round_id=NEW.round_id
    AND p.phase=NEW.phase AND p.mode=''DISPATCH'' AND p.notice_grant_digest=NEW.grant_digest
    AND p.previous_status=NEW.previous_status AND p.previous_stamp=NEW.previous_stamp AND p.next_status=NEW.next_status
    AND NEW.attempt_token NOT IN(p.admission_token,p.operation_token,p.lease_token)
    AND json(NEW.request_body)=json_object(''requests'',json_array(
      json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,
        ''startRowIndex'',0,''endRowIndex'',1,''startColumnIndex'',1,''endColumnIndex'',2),
        ''find'',NEW.previous_status,''replacement'',NEW.next_status,''matchCase'',json(''true''),''matchEntireCell'',json(''true''),
        ''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
      json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,
        ''startRowIndex'',0,''endRowIndex'',1,''startColumnIndex'',2,''endColumnIndex'',3),
        ''find'',NEW.previous_stamp,''replacement'',NEW.next_stamp,''matchCase'',json(''true''),''matchEntireCell'',json(''true''),
        ''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C FINAL notice attempt unverified''); END'),
  ('trigger','serial_pilot_release_c_final_notice_attempt_no_delete','serial_pilot_release_c_final_notice_attempts','CREATE TRIGGER serial_pilot_release_c_final_notice_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_notice_attempts
BEGIN SELECT RAISE(ABORT,''release C FINAL notice attempt retained''); END'),
  ('trigger','serial_pilot_release_c_final_notice_attempt_no_update','serial_pilot_release_c_final_notice_attempts','CREATE TRIGGER serial_pilot_release_c_final_notice_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_final_notice_attempts
BEGIN SELECT RAISE(ABORT,''release C FINAL notice attempt retained''); END'),
  ('trigger','serial_pilot_release_c_final_notice_grant_insert','serial_pilot_release_c_final_notice_grants','CREATE TRIGGER serial_pilot_release_c_final_notice_grant_insert
BEFORE INSERT ON serial_pilot_release_c_final_notice_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_integrity)
  OR NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
    OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_observations o WHERE o.round_id=NEW.round_id AND o.phase=NEW.phase)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_phases h WHERE h.round_id=NEW.round_id AND h.phase=NEW.phase
    AND h.admission_token=NEW.admission_token AND h.admission_digest=NEW.admission_digest AND h.prior_verified_at<=NEW.approved_at
    AND (NEW.mode=''OBSERVE'' OR (NEW.expires_at<=h.lease_until AND NOT EXISTS(
      SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a WHERE a.round_id=h.round_id AND a.phase=h.phase))))
  OR (NEW.mode=''OBSERVE'' AND NOT EXISTS(
    SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a
    JOIN serial_pilot_release_c_final_notice_spends s ON s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
    JOIN serial_pilot_release_c_final_notice_grants g ON g.grant_digest=a.grant_digest AND g.mode=''DISPATCH''
    WHERE a.round_id=NEW.round_id AND a.phase=NEW.phase AND a.attempt_token=NEW.observer_attempt_token
      AND g.admission_token=NEW.admission_token AND g.admission_digest=NEW.admission_digest
      AND s.started_at<=NEW.approved_at AND (g.revoked_at<=NEW.approved_at OR g.expires_at<=NEW.approved_at)))
  -- FINAL READY stays fenced until its atomic C disposition is installed.
  OR NEW.phase=''READY''
BEGIN SELECT RAISE(ABORT,''release C FINAL notice grant unverified''); END'),
  ('trigger','serial_pilot_release_c_final_notice_grant_no_delete','serial_pilot_release_c_final_notice_grants','CREATE TRIGGER serial_pilot_release_c_final_notice_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_notice_grants
BEGIN SELECT RAISE(ABORT,''release C FINAL notice grant retained''); END'),
  ('trigger','serial_pilot_release_c_final_notice_grant_update','serial_pilot_release_c_final_notice_grants','CREATE TRIGGER serial_pilot_release_c_final_notice_grant_update
BEFORE UPDATE ON serial_pilot_release_c_final_notice_grants
WHEN NEW.rowid<>OLD.rowid OR NEW.grant_digest<>OLD.grant_digest OR NEW.round_id<>OLD.round_id
  OR NEW.admission_token<>OLD.admission_token OR NEW.admission_digest<>OLD.admission_digest OR NEW.phase<>OLD.phase
  OR NEW.mode<>OLD.mode OR NEW.observer_attempt_token IS NOT OLD.observer_attempt_token
  OR NEW.worker_version<>OLD.worker_version OR NEW.reader_digest<>OLD.reader_digest OR NEW.external_fence_digest<>OLD.external_fence_digest
  OR NEW.approved_at<>OLD.approved_at OR NEW.expires_at<>OLD.expires_at OR OLD.revoked_at IS NOT NULL
  OR NEW.revoked_at IS NOT strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C FINAL notice grant retained''); END'),
  ('trigger','serial_pilot_release_c_final_notice_observation_insert','serial_pilot_release_c_final_notice_observations','CREATE TRIGGER serial_pilot_release_c_final_notice_observation_insert
BEFORE INSERT ON serial_pilot_release_c_final_notice_observations
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
  OR NEW.verified_at IS NOT strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_observations o WHERE o.rowid=NEW.rowid
    OR o.attempt_token=NEW.attempt_token OR o.dispatch_token=NEW.dispatch_token OR o.observation_grant_digest=NEW.observation_grant_digest
    OR o.observation_token=NEW.observation_token OR o.observation_digest=NEW.observation_digest
    OR (o.round_id=NEW.round_id AND o.phase=NEW.phase))
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_authority p
    JOIN serial_pilot_release_c_final_notice_attempts a ON a.round_id=p.round_id AND a.phase=p.phase
      AND a.attempt_token=p.observer_attempt_token AND a.previous_status=p.previous_status AND a.previous_stamp=p.previous_stamp
      AND a.next_status=p.next_status
    JOIN serial_pilot_release_c_final_notice_spends s ON s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
    WHERE p.round_id=NEW.round_id AND p.phase=NEW.phase AND p.mode=''OBSERVE''
      AND p.notice_grant_digest=NEW.observation_grant_digest AND p.observer_attempt_token=NEW.attempt_token
      AND s.dispatch_token=NEW.dispatch_token AND a.request_digest=NEW.request_digest AND s.started_at<=NEW.verified_at
      AND NEW.observation_token NOT IN(p.admission_token,p.operation_token,p.lease_token))
BEGIN SELECT RAISE(ABORT,''release C FINAL notice observation unverified''); END'),
  ('trigger','serial_pilot_release_c_final_notice_observation_no_delete','serial_pilot_release_c_final_notice_observations','CREATE TRIGGER serial_pilot_release_c_final_notice_observation_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_notice_observations
BEGIN SELECT RAISE(ABORT,''release C FINAL notice observation retained''); END'),
  ('trigger','serial_pilot_release_c_final_notice_observation_no_update','serial_pilot_release_c_final_notice_observations','CREATE TRIGGER serial_pilot_release_c_final_notice_observation_no_update
BEFORE UPDATE ON serial_pilot_release_c_final_notice_observations
BEGIN SELECT RAISE(ABORT,''release C FINAL notice observation retained''); END'),
  ('trigger','serial_pilot_release_c_final_notice_spend_insert','serial_pilot_release_c_final_notice_spends','CREATE TRIGGER serial_pilot_release_c_final_notice_spend_insert
BEFORE INSERT ON serial_pilot_release_c_final_notice_spends
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
  OR NEW.started_at IS NOT strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_spends s WHERE s.rowid=NEW.rowid
    OR s.attempt_token=NEW.attempt_token OR s.dispatch_token=NEW.dispatch_token)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a JOIN serial_pilot_release_c_final_notice_authority p
    ON p.round_id=a.round_id AND p.phase=a.phase AND p.mode=''DISPATCH'' AND p.notice_grant_digest=a.grant_digest
      AND p.previous_status=a.previous_status AND p.previous_stamp=a.previous_stamp AND p.next_status=a.next_status
    WHERE a.attempt_token=NEW.attempt_token AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at
      AND NEW.dispatch_token NOT IN(p.admission_token,p.operation_token,p.lease_token))
BEGIN SELECT RAISE(ABORT,''release C FINAL notice spend unverified''); END'),
  ('trigger','serial_pilot_release_c_final_notice_spend_no_delete','serial_pilot_release_c_final_notice_spends','CREATE TRIGGER serial_pilot_release_c_final_notice_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_final_notice_spends
BEGIN SELECT RAISE(ABORT,''release C FINAL notice spend retained''); END'),
  ('trigger','serial_pilot_release_c_final_notice_spend_no_update','serial_pilot_release_c_final_notice_spends','CREATE TRIGGER serial_pilot_release_c_final_notice_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_final_notice_spends
BEGIN SELECT RAISE(ABORT,''release C FINAL notice spend retained''); END'),
  ('view','serial_pilot_release_c_final_notice_authority','serial_pilot_release_c_final_notice_authority','CREATE VIEW serial_pilot_release_c_final_notice_authority AS
SELECT h.*,g.grant_digest AS notice_grant_digest,g.mode,g.worker_version,g.reader_digest,g.external_fence_digest,g.observer_attempt_token
FROM serial_pilot_release_c_final_notice_phases h
JOIN serial_pilot_release_c_final_notice_grants g ON g.round_id=h.round_id AND g.admission_token=h.admission_token
  AND g.admission_digest=h.admission_digest AND g.phase=h.phase AND g.approved_at>=h.prior_verified_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND (g.mode=''OBSERVE'' OR g.expires_at<=h.lease_until)'),
  ('view','serial_pilot_release_c_final_notice_hold','serial_pilot_release_c_final_notice_hold','CREATE VIEW serial_pilot_release_c_final_notice_hold AS
SELECT h.*,p.plan_digest,p.receipt_digest,p.plan_json,p.item_count,a.admission_token,a.admission_digest,a.manifest_digest,
  a.provider_digest,a.recorded_at AS admission_recorded_at,a.scope_witness,
  json_extract(a.scope_witness,''$[6]'') AS admitted_ready_status,json_extract(a.scope_witness,''$[7]'') AS admitted_ready_stamp,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs j WHERE j.status=''REVIEW'')
    THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status
FROM serial_pilot_release_c_final_admissions a
JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=a.round_id AND g.grant_digest=a.grant_digest
JOIN serial_pilot_release_c_detail_plans p ON p.round_id=a.round_id AND p.plan_digest=g.plan_digest AND p.receipt_digest=g.receipt_digest
JOIN serial_pilot_release_c_final_unconsumed_hold h ON h.round_id=a.round_id AND h.spreadsheet_id=g.spreadsheet_id AND h.c_job_id=g.c_job_id
  AND h.operation_token=g.operation_token AND h.lease_token=g.lease_token
  AND h.attempt_count=p.item_count+2 AND h.c_epoch_id=json_extract(a.scope_witness,''$[0]'')
  AND h.c_source_revision=json_extract(a.scope_witness,''$[1]'') AND h.c_source_digest=json_extract(a.scope_witness,''$[2]'')
  AND h.admitted_at=json_extract(a.scope_witness,''$[3]'') AND h.lease_until=json_extract(a.scope_witness,''$[4]'')
  AND h.pacing_total_admissions=json_extract(a.scope_witness,''$[5]'') AND h.pause_stamp=json_extract(a.scope_witness,''$[8]'')
  AND h.claim_updated_at=json_extract(a.scope_witness,''$[9]'')'),
  ('view','serial_pilot_release_c_final_notice_phases','serial_pilot_release_c_final_notice_phases','CREATE VIEW serial_pilot_release_c_final_notice_phases AS
SELECT h.*,phase.phase,CASE WHEN phase.phase=''PAUSE'' THEN h.admission_recorded_at ELSE p.verified_at END AS prior_verified_at,
  CASE WHEN phase.phase=''PAUSE'' THEN h.admitted_ready_status ELSE p.next_status END AS previous_status,
  CASE WHEN phase.phase=''PAUSE'' THEN h.admitted_ready_stamp ELSE p.next_stamp END AS previous_stamp,
  CASE WHEN phase.phase=''PAUSE'' THEN ''พักแก้ไฟล์'' ELSE h.next_ready_status END AS next_status
FROM serial_pilot_release_c_final_notice_hold h
CROSS JOIN (SELECT ''PAUSE'' AS phase UNION ALL SELECT ''READY'') phase
LEFT JOIN serial_pilot_release_c_final_notice_receipts p ON phase.phase=''READY'' AND p.round_id=h.round_id AND p.phase=''PAUSE''
  AND p.admission_token=h.admission_token AND p.admission_digest=h.admission_digest
WHERE phase.phase=''PAUSE'' OR p.round_id IS NOT NULL'),
  ('view','serial_pilot_release_c_final_notice_receipts','serial_pilot_release_c_final_notice_receipts','CREATE VIEW serial_pilot_release_c_final_notice_receipts AS
SELECT o.*,a.previous_status,a.previous_stamp,a.next_status,a.next_stamp,a.prepared_at,a.request_body,
  h.admission_token,h.admission_digest,h.manifest_digest,h.provider_digest,h.scope_witness,
  g.worker_version,g.reader_digest,g.external_fence_digest,origin.spreadsheet_id,origin.c_job_id,origin.operation_token,origin.lease_token
FROM serial_pilot_release_c_final_notice_observations o
JOIN serial_pilot_release_c_final_admissions h ON h.round_id=o.round_id
JOIN serial_pilot_release_c_final_admission_grants origin ON origin.grant_digest=h.grant_digest AND origin.round_id=h.round_id
JOIN serial_pilot_release_c_final_notice_attempts a ON a.round_id=o.round_id AND a.phase=o.phase
  AND a.attempt_token=o.attempt_token AND a.request_digest=o.request_digest
JOIN serial_pilot_release_c_final_notice_spends s ON s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
  AND s.dispatch_token=o.dispatch_token
JOIN serial_pilot_release_c_final_notice_grants g ON g.grant_digest=o.observation_grant_digest
  AND g.round_id=o.round_id AND g.phase=o.phase AND g.admission_token=h.admission_token AND g.admission_digest=h.admission_digest
  AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token AND g.grant_digest<>a.grant_digest
  AND s.started_at<=g.approved_at AND g.approved_at<=o.verified_at AND o.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR o.verified_at<=g.revoked_at)')
)
SELECT 1 AS verified WHERE NOT EXISTS(
  SELECT 1 FROM expected e WHERE NOT EXISTS(
    SELECT 1 FROM sqlite_schema a WHERE a.type=e.type AND a.name=e.name AND a.tbl_name=e.tbl_name AND a.sql=e.sql
  )
);
