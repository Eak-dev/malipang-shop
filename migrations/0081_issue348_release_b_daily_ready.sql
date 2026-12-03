-- READY authorization is separate from the historical DAILY writer and prover.
-- One attempt/spend per exact B; independent observation can never spend it.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_daily_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_daily_proofs(round_id),
  proof_digest TEXT NOT NULL CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB '*[^a-f0-9]*'),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  mode TEXT NOT NULL CHECK(mode IN ('DISPATCH','OBSERVE')),
  attempt_token TEXT CHECK((mode='DISPATCH' AND attempt_token IS NULL)
    OR (mode='OBSERVE' AND attempt_token IS NOT NULL AND length(attempt_token)=36)),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_daily_ready_attempts (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_daily_proofs(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_daily_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN ('พร้อมแก้ไข','พร้อมแก้ไข • มีรายการรอตรวจ')),
  ready_stamp TEXT NOT NULL CHECK(strftime('%Y-%m-%d %H:%M:%S',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(length(request_body) BETWEEN 2 AND 2000 AND json_valid(request_body)),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  prepared_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prepared_at) IS prepared_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_daily_ready_spends (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_daily_ready_attempts(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_daily_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),
  started_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',started_at) IS started_at)
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_daily_ready_results (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_daily_ready_spends(round_id),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_daily_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_daily_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_daily_ready_grants(grant_digest),
  observation_digest TEXT NOT NULL CHECK(length(observation_digest)=64 AND observation_digest NOT GLOB '*[^a-f0-9]*'),
  next_stage TEXT NOT NULL CHECK(next_stage='EXPENSE_RAW'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
) STRICT;

-- This context deliberately checks the original data lease by identity only.
-- A fresh READY grant supplies notice authority even when that lease expired.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_daily_ready_scope AS
SELECT i.*,p.proof_digest,p.verified_at AS proof_verified_at,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
    THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS ready_status
FROM serial_pilot_release_b_daily_proof_intents i
JOIN serial_pilot_release_b_daily_proofs p ON p.round_id=i.round_id AND p.dispatch_token=i.dispatch_token
  AND i.projection_state='VERIFIED' AND i.projection_updated_at=p.verified_at
JOIN stable_expense_projection_preimages image ON image.spreadsheet_id=i.spreadsheet_id AND image.entity_type='EXPENSE'
  AND image.entity_id=i.expense_id AND image.projection='DAILY' AND image.sheet_id=i.daily_sheet_id
  AND image.sheet_name=i.daily_sheet_name AND image.source_version=i.source_version AND image.source_digest=i.source_digest
  AND image.preimage_width=i.before_columns AND image.preimage_digest=p.preimage_digest AND image.created_at=p.verified_at
JOIN serial_pilot_rounds r ON r.round_id=i.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes rs ON rs.round_id=i.round_id AND rs.spreadsheet_id=i.spreadsheet_id
  AND rs.fingerprint=i.incident_fingerprint AND rs.source_revision=i.source_revision
JOIN serial_pilot_round_items ri ON ri.round_id=i.round_id AND ri.ordinal=0 AND ri.job_id=i.job_id
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=i.source_revision
JOIN stable_sync_cutover source_cutover ON source_cutover.singleton=1 AND source_cutover.state='ACTIVE'
JOIN expense_events x ON x.expense_id=i.expense_id AND x.version=1 AND x.status='CONFIRMED'
  AND substr(x.transaction_date,1,7)=i.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=i.spreadsheet_id AND post.expense_id=i.expense_id
JOIN continuous_daily_cutovers cd ON cd.spreadsheet_id=i.spreadsheet_id AND cd.state='ACTIVE'
  AND cd.legacy_sheet_id=i.notice_sheet_id AND cd.legacy_sheet_name=i.notice_sheet_name
  AND cd.continuous_sheet_id=i.daily_sheet_id AND cd.continuous_sheet_name=i.daily_sheet_name
  AND cd.raw_sheet_id=i.raw_sheet_id AND cd.raw_sheet_name=i.raw_sheet_name
  AND cd.detail_sheet_id=i.detail_sheet_id AND cd.detail_sheet_name=i.detail_sheet_name
JOIN stable_workbook_claims c ON c.spreadsheet_id=i.spreadsheet_id AND c.operation_token=i.claim_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL
  AND c.notice_stamp=i.origin_notice_stamp AND c.notice_identity=i.origin_notice_identity
JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_key=i.expense_id
  AND j.entity_version=i.source_version AND j.trace_id=i.trace_id AND j.status='PROCESSING' AND j.attempt_count=1
  AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=i.lease_token AND j.lease_until=i.lease_until
JOIN serial_pilot_release_b_adoptions adoption ON adoption.round_id=i.round_id
  AND adoption.adopted_at=c.updated_at AND adoption.adopted_at=j.updated_at
JOIN stable_recovery_operations o ON o.epoch_id=i.epoch_id AND o.operation_token=i.claim_token
  AND o.state='ADMITTED' AND o.admitted_at=adoption.adopted_at
JOIN stable_recovery_epochs e ON e.epoch_id=i.epoch_id AND e.spreadsheet_id=i.spreadsheet_id AND e.state='ARMED'
  AND e.target_type='EXPENSE' AND e.target_key=i.expense_id AND e.target_version=i.source_version
JOIN continuous_normal_recovery_admissions n ON n.epoch_id=i.epoch_id AND n.spreadsheet_id=i.spreadsheet_id
  AND n.expense_id=i.expense_id AND n.source_version=i.source_version
WHERE i.source_version=1 AND i.posting_month=strftime('%Y-%m','now','+7 hours')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations c WHERE c.round_id=i.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources s WHERE s.entity_type='EXPENSE' AND s.entity_id=i.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=i.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||i.expense_id||':1','EXPENSE:'||i.expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=i.expense_id OR substr(w.entity_id,1,length(i.expense_id)+1)=i.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index j
    WHERE j.entity_key=i.expense_id OR substr(j.entity_key,1,length(i.expense_id)+1)=i.expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.rowid<>i.projection_rowid AND
    (p.operation_token=i.claim_token OR (p.entity_type='EXPENSE'
      AND (p.entity_id=i.expense_id OR substr(p.entity_id,1,length(i.expense_id)+1)=i.expense_id||'|'))))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.rowid<>i.marker_rowid
    AND (m.operation_token=i.claim_token OR m.entity_id=i.expense_id))
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.rowid<>i.evidence_rowid
    AND (w.operation_token=i.claim_token OR w.entity_id=i.expense_id))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=i.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_daily_ready_authority AS
SELECT b.*,g.grant_digest,g.worker_version AS ready_worker_version,g.reader_digest,g.external_fence_digest,g.mode,
  g.attempt_token AS observer_attempt_token
FROM serial_pilot_release_b_daily_ready_scope b
JOIN serial_pilot_release_b_daily_ready_grants g ON g.round_id=b.round_id AND g.proof_digest=b.proof_digest
  AND g.owner_grant_digest=b.owner_grant_digest AND g.approved_at>=b.proof_verified_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_grants other WHERE other.round_id=g.round_id
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL
    AND other.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_grant_insert
BEFORE INSERT ON serial_pilot_release_b_daily_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.round_id=NEW.round_id AND g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_scope i WHERE i.round_id=NEW.round_id
   AND i.proof_digest=NEW.proof_digest AND i.owner_grant_digest=NEW.owner_grant_digest AND i.proof_verified_at<=NEW.approved_at)
 OR (NEW.mode='DISPATCH' AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_attempts a WHERE a.round_id=NEW.round_id))
 OR (NEW.mode='OBSERVE' AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_spends s
   WHERE s.round_id=NEW.round_id AND s.attempt_token=NEW.attempt_token))
BEGIN SELECT RAISE(ABORT,'release B READY grant fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_b_daily_ready_grants
WHEN NEW.rowid<>OLD.rowid OR NEW.grant_digest<>OLD.grant_digest OR NEW.round_id<>OLD.round_id
 OR NEW.proof_digest<>OLD.proof_digest OR NEW.owner_grant_digest<>OLD.owner_grant_digest OR NEW.worker_version<>OLD.worker_version
 OR NEW.reader_digest<>OLD.reader_digest OR NEW.external_fence_digest<>OLD.external_fence_digest
 OR NEW.mode<>OLD.mode OR NEW.attempt_token IS NOT OLD.attempt_token OR NEW.approved_at<>OLD.approved_at OR NEW.expires_at<>OLD.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_daily_ready_grants
BEGIN SELECT RAISE(ABORT,'release B READY grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_attempt_insert
BEFORE INSERT ON serial_pilot_release_b_daily_ready_attempts
WHEN NEW.prepared_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_attempts a WHERE a.rowid=NEW.rowid
   OR a.round_id=NEW.round_id OR a.attempt_token=NEW.attempt_token OR a.grant_digest=NEW.grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_authority b
   WHERE b.round_id=NEW.round_id AND b.grant_digest=NEW.grant_digest AND b.mode='DISPATCH'
   AND NEW.ready_status=b.ready_status AND NEW.ready_stamp<>b.origin_notice_stamp
   AND NEW.request_body=json_object('requests',json_array(
     json_object('findReplace',json_object('range',json_object('sheetId',b.notice_sheet_id,
       'startRowIndex',0,'endRowIndex',1,'startColumnIndex',1,'endColumnIndex',2),'find','พักแก้ไฟล์',
       'replacement',NEW.ready_status,'matchCase',json('true'),'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))),
     json_object('findReplace',json_object('range',json_object('sheetId',b.notice_sheet_id,
       'startRowIndex',0,'endRowIndex',1,'startColumnIndex',2,'endColumnIndex',3),'find',b.origin_notice_stamp,
       'replacement',NEW.ready_stamp,'matchCase',json('true'),'matchEntireCell',json('true'),'searchByRegex',json('false'),'includeFormulas',json('false'))))))
BEGIN SELECT RAISE(ABORT,'release B READY attempt fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_b_daily_ready_attempts
BEGIN SELECT RAISE(ABORT,'release B READY attempt immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_b_daily_ready_attempts
BEGIN SELECT RAISE(ABORT,'release B READY attempt retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_spend_insert
BEFORE INSERT ON serial_pilot_release_b_daily_ready_spends
WHEN NEW.started_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_spends s WHERE s.rowid=NEW.rowid
   OR s.round_id=NEW.round_id OR s.attempt_token=NEW.attempt_token OR s.dispatch_token=NEW.dispatch_token)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_authority b
   JOIN serial_pilot_release_b_daily_ready_attempts a ON a.round_id=b.round_id AND a.grant_digest=b.grant_digest
   WHERE b.round_id=NEW.round_id AND b.mode='DISPATCH' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.ready_status=b.ready_status AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,'release B READY spend fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_b_daily_ready_spends
BEGIN SELECT RAISE(ABORT,'release B READY spend immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_b_daily_ready_spends
BEGIN SELECT RAISE(ABORT,'release B READY spend retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_result_insert
BEFORE INSERT ON serial_pilot_release_b_daily_ready_results
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_results r WHERE r.rowid=NEW.rowid
   OR r.round_id=NEW.round_id OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token
   OR r.observation_grant_digest=NEW.observation_grant_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_authority b
   JOIN serial_pilot_release_b_daily_ready_attempts a ON a.round_id=b.round_id
   JOIN serial_pilot_release_b_daily_ready_grants writer ON writer.grant_digest=a.grant_digest AND writer.mode='DISPATCH'
   JOIN serial_pilot_release_b_daily_ready_spends s ON s.round_id=a.round_id AND s.attempt_token=a.attempt_token
     AND s.request_digest=a.request_digest AND s.started_at BETWEEN a.prepared_at AND NEW.verified_at
     AND s.started_at>=writer.approved_at AND s.started_at<writer.expires_at
     AND (writer.revoked_at IS NULL OR s.started_at<=writer.revoked_at)
   WHERE b.round_id=NEW.round_id AND b.grant_digest=NEW.observation_grant_digest
     AND a.attempt_token=NEW.attempt_token AND s.dispatch_token=NEW.dispatch_token
     AND (b.grant_digest=a.grant_digest OR (b.mode='OBSERVE' AND b.observer_attempt_token=a.attempt_token)))
BEGIN SELECT RAISE(ABORT,'release B READY result fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_result_apply
AFTER INSERT ON serial_pilot_release_b_daily_ready_results
BEGIN
  UPDATE sync_jobs SET status='PENDING',last_error='ISSUE348_RELEASE_B_RAW_READY',
    updated_at=NEW.verified_at,next_attempt_at=NULL,lease_token=NULL,lease_until=NULL
    WHERE job_id=(SELECT b.job_id FROM serial_pilot_release_b_daily_ready_scope b WHERE b.round_id=NEW.round_id);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B READY job unapplied') END;
  UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=NEW.verified_at
    WHERE operation_token=(SELECT b.claim_token FROM serial_pilot_release_b_reservations b WHERE b.round_id=NEW.round_id)
      AND state='ADMITTED';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release B READY operation unapplied') END;
  -- Keep the old denylisted HELD claim byte for byte. A later typed RAW
  -- acquisition must swap it atomically and has no permission in this slice.
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_b_daily_ready_results
BEGIN SELECT RAISE(ABORT,'release B READY result immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_daily_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_b_daily_ready_results
BEGIN SELECT RAISE(ABORT,'release B READY result retained'); END;

-- Preserve both earlier B job exceptions and retain the generic fences.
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
BEGIN
  -- An ordinary acquisition or stale-lease takeover loses the CAS without
  -- spending an attempt. Other state changes are errors, including recovery.
  SELECT CASE WHEN NEW.status='PROCESSING' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,'release B job mutation fenced') END;
END;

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
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_daily_ready_integrity AS
WITH required(name,target,event,action) AS (VALUES
  ('serial_pilot_release_b_daily_ready_grant_insert','serial_pilot_release_b_daily_ready_grants','BEFORE INSERT','release B READY grant fenced'),
  ('serial_pilot_release_b_daily_ready_grant_update','serial_pilot_release_b_daily_ready_grants','BEFORE UPDATE','release B READY grant retained'),
  ('serial_pilot_release_b_daily_ready_grant_no_delete','serial_pilot_release_b_daily_ready_grants','BEFORE DELETE','release B READY grant retained'),
  ('serial_pilot_release_b_daily_ready_attempt_insert','serial_pilot_release_b_daily_ready_attempts','BEFORE INSERT','release B READY attempt fenced'),
  ('serial_pilot_release_b_daily_ready_attempt_no_update','serial_pilot_release_b_daily_ready_attempts','BEFORE UPDATE','release B READY attempt immutable'),
  ('serial_pilot_release_b_daily_ready_attempt_no_delete','serial_pilot_release_b_daily_ready_attempts','BEFORE DELETE','release B READY attempt retained'),
  ('serial_pilot_release_b_daily_ready_spend_insert','serial_pilot_release_b_daily_ready_spends','BEFORE INSERT','release B READY spend fenced'),
  ('serial_pilot_release_b_daily_ready_spend_no_update','serial_pilot_release_b_daily_ready_spends','BEFORE UPDATE','release B READY spend immutable'),
  ('serial_pilot_release_b_daily_ready_spend_no_delete','serial_pilot_release_b_daily_ready_spends','BEFORE DELETE','release B READY spend retained'),
  ('serial_pilot_release_b_daily_ready_result_insert','serial_pilot_release_b_daily_ready_results','BEFORE INSERT','release B READY result fenced'),
  ('serial_pilot_release_b_daily_ready_result_apply','serial_pilot_release_b_daily_ready_results','AFTER INSERT','UPDATE sync_jobs SET status='),
  ('serial_pilot_release_b_daily_ready_result_no_update','serial_pilot_release_b_daily_ready_results','BEFORE UPDATE','release B READY result immutable'),
  ('serial_pilot_release_b_daily_ready_result_no_delete','serial_pilot_release_b_daily_ready_results','BEFORE DELETE','release B READY result retained'),
  ('serial_pilot_release_b_job_update','sync_jobs','BEFORE UPDATE','release B job mutation fenced'),
  ('serial_pilot_release_b_adoption_no_operation_update','stable_recovery_operations','BEFORE UPDATE','release B provider operation fenced')
)
SELECT verified FROM serial_pilot_release_b_daily_proof_integrity
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='view' AND name IN (
  'serial_pilot_release_b_daily_ready_scope','serial_pilot_release_b_daily_ready_authority'))=2
 AND NOT EXISTS(SELECT 1 FROM required r WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
   WHERE s.type='trigger' AND s.name=r.name AND s.tbl_name=r.target
     AND instr(s.sql,r.event||' ON '||r.target)>0 AND instr(s.sql,r.action)>0))
 AND EXISTS(SELECT 1 FROM sqlite_schema s WHERE s.type='trigger' AND s.name='serial_pilot_release_b_daily_ready_result_apply'
   AND instr(s.sql,'UPDATE stable_recovery_operations SET state=')>0
   AND instr(s.sql,'release B READY job unapplied')>0 AND instr(s.sql,'release B READY operation unapplied')>0);
