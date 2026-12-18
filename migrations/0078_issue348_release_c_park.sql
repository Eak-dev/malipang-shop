-- An owner grant for this transfer does not authorize a provider request.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_park_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_reservations(round_id),
  c_job_id TEXT NOT NULL,
  c_expense_id TEXT NOT NULL CHECK(length(c_expense_id) BETWEEN 1 AND 256),
  c_trace_id TEXT NOT NULL CHECK(length(c_trace_id)>0),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  proof_digest TEXT NOT NULL CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

-- One row is both the permanent B park seal and the exact B to C edge.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_park_reservations (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_reservations(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_park_grants(grant_digest),
  b_claim_token TEXT NOT NULL UNIQUE CHECK(length(b_claim_token)=36),
  c_job_id TEXT NOT NULL UNIQUE,
  c_expense_id TEXT NOT NULL UNIQUE CHECK(length(c_expense_id) BETWEEN 1 AND 256),
  c_claim_token TEXT NOT NULL UNIQUE CHECK(length(c_claim_token)=36 AND c_claim_token<>b_claim_token),
  c_epoch_id TEXT NOT NULL UNIQUE CHECK(c_epoch_id='normal_scoped348_c_'||round_id),
  pause_style_digest TEXT NOT NULL CHECK(length(pause_style_digest)=64 AND pause_style_digest NOT GLOB '*[^a-f0-9]*'),
  parked_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',parked_at) IS parked_at),
  FOREIGN KEY(round_id,c_job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_grant_insert
BEFORE INSERT ON serial_pilot_release_c_park_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_park_grants WHERE grant_digest=NEW.grant_digest OR rowid=NEW.rowid)
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b
   JOIN serial_pilot_round_items i ON i.round_id=b.round_id AND i.ordinal=1 AND i.job_id=NEW.c_job_id
   JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_key=NEW.c_expense_id
       AND j.entity_version=1 AND j.trace_id=NEW.c_trace_id
   WHERE b.round_id=NEW.round_id AND b.job_id<>NEW.c_job_id AND b.expense_id<>NEW.c_expense_id
     AND b.worker_version=NEW.worker_version AND b.writer_digest=NEW.writer_digest)
BEGIN SELECT RAISE(ABORT,'release C park grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_grant_update
BEFORE UPDATE ON serial_pilot_release_c_park_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.c_job_id<>NEW.c_job_id OR OLD.c_expense_id<>NEW.c_expense_id OR OLD.c_trace_id<>NEW.c_trace_id
 OR OLD.worker_version<>NEW.worker_version OR OLD.writer_digest<>NEW.writer_digest
 OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.proof_digest<>NEW.proof_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C park grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_park_grants
BEGIN SELECT RAISE(ABORT,'release C park grant retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_eligible AS
SELECT b.round_id,b.spreadsheet_id,b.incident_fingerprint,b.job_id AS b_job_id,b.claim_token AS b_claim_token,
       b.origin_claim_token,b.epoch_id AS b_epoch_id,b.origin_notice_stamp,b.origin_notice_identity,b.notice_style_digest,
       b.owner_grant_digest,b.provider_proof_digest,b.source_revision,b.posting_month,
       cut.legacy_sheet_name AS notice_sheet_name,cut.continuous_sheet_id AS daily_sheet_id,
       cut.continuous_sheet_name AS daily_sheet_name,cut.raw_sheet_id,cut.raw_sheet_name,cut.detail_sheet_id,cut.detail_sheet_name,
       g.c_job_id,g.c_expense_id,g.c_trace_id,g.grant_digest,g.worker_version,g.writer_digest,g.external_fence_digest,g.proof_digest
FROM serial_pilot_release_b_reservations b
JOIN serial_pilot_release_c_park_grants g ON g.round_id=b.round_id AND g.worker_version=b.worker_version AND g.writer_digest=b.writer_digest
JOIN serial_pilot_rounds r ON r.round_id=b.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes s ON s.round_id=b.round_id AND s.spreadsheet_id=b.spreadsheet_id
  AND s.fingerprint=b.incident_fingerprint AND s.source_revision=b.source_revision
JOIN stable_source_revision revision ON revision.singleton=1 AND revision.revision=b.source_revision
JOIN serial_pilot_round_items i ON i.round_id=b.round_id AND i.ordinal=0 AND i.job_id=b.job_id
JOIN serial_pilot_round_items c_item ON c_item.round_id=b.round_id AND c_item.ordinal=1 AND c_item.job_id=g.c_job_id
JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id AND j.entity_version=1 AND j.trace_id=b.trace_id
JOIN sync_jobs c ON c.job_id=g.c_job_id AND c.entity_type='EXPENSE' AND c.entity_key=g.c_expense_id AND c.entity_version=1 AND c.trace_id=g.c_trace_id
JOIN expense_events b_source ON b_source.expense_id=j.entity_key AND b_source.version=1 AND b_source.status='CONFIRMED'
JOIN expense_events c_source ON c_source.expense_id=c.entity_key AND c_source.version=1 AND c_source.status='CONFIRMED'
JOIN continuous_daily_post_cutover_expenses b_post ON b_post.expense_id=b.expense_id AND b_post.spreadsheet_id=b.spreadsheet_id
JOIN continuous_daily_post_cutover_expenses c_post ON c_post.expense_id=c.entity_key AND c_post.spreadsheet_id=b.spreadsheet_id
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=b.spreadsheet_id AND cut.state='ACTIVE'
  AND cut.legacy_sheet_id=b.notice_sheet_id AND cut.continuous_sheet_id=b.daily_sheet_id
  AND cut.raw_sheet_id=b.raw_sheet_id AND cut.detail_sheet_id=b.detail_sheet_id
JOIN serial_pilot_release_b_writer_grants old_grant ON old_grant.grant_digest=b.owner_grant_digest
  AND old_grant.round_id=b.round_id AND old_grant.writer_digest=b.writer_digest AND old_grant.provider_proof_digest=b.provider_proof_digest
  AND old_grant.notice_sheet_name=cut.legacy_sheet_name AND old_grant.daily_sheet_name=cut.continuous_sheet_name
  AND old_grant.raw_sheet_name=cut.raw_sheet_name AND old_grant.detail_sheet_name=cut.detail_sheet_name
JOIN stable_workbook_claims claim ON claim.spreadsheet_id=b.spreadsheet_id AND claim.operation_token=b.claim_token
  AND claim.state='HELD' AND claim.phase='SERIAL_PILOT_ADOPTED' AND claim.notice_stamp IS NULL
  AND claim.notice_identity IS NULL AND claim.review_reason IS NULL
JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.spreadsheet_id=b.spreadsheet_id AND e.state='ARMED'
  AND e.target_type='EXPENSE' AND e.target_key=b.expense_id AND e.target_version=b.source_version
JOIN continuous_normal_recovery_admissions a ON a.epoch_id=e.epoch_id AND a.spreadsheet_id=e.spreadsheet_id
  AND a.expense_id=e.target_key AND a.source_version=e.target_version
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND b.posting_month=strftime('%Y-%m','now','+7 hours')
  AND substr(b_source.transaction_date,1,7)=b.posting_month AND date(b_source.transaction_date,'+0 days')=b_source.transaction_date
  AND substr(c_source.transaction_date,1,7)=b.posting_month AND date(c_source.transaction_date,'+0 days')=c_source.transaction_date
  AND j.status='PENDING' AND j.attempt_count=0 AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL
  AND c.status='PENDING' AND c.attempt_count=0 AND c.lease_token IS NULL AND c.lease_until IS NULL AND c.last_error IS NULL
  AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  AND (c.next_attempt_at IS NULL OR c.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox other WHERE other.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_adoptions WHERE round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases WHERE round_id=b.round_id OR job_id=b.job_id OR epoch_id=b.epoch_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_preparations WHERE round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_dispatches WHERE round_id=b.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o LEFT JOIN stable_recovery_epochs prior ON prior.epoch_id=o.epoch_id
    WHERE o.operation_token=b.claim_token OR o.epoch_id=b.epoch_id OR (prior.spreadsheet_id=b.spreadsheet_id AND o.state='ADMITTED'))
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs prior WHERE prior.spreadsheet_id=b.spreadsheet_id AND prior.epoch_id<>b.epoch_id
    AND (prior.state IN ('ARMED','REVIEW') OR (prior.target_type='EXPENSE' AND prior.target_key=g.c_expense_id AND prior.target_version=1)))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key IN (b.expense_id,g.c_expense_id)
    AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence w WHERE w.entity_id IN (b.expense_id,g.c_expense_id) OR w.operation_token=b.claim_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.entity_id IN (b.expense_id,g.c_expense_id)
    OR w.operation_token=b.claim_token OR substr(w.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|'
    OR substr(w.entity_id,1,length(g.c_expense_id)+1)=g.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE m.entity_id IN (b.expense_id,g.c_expense_id) OR m.operation_token=b.claim_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents p WHERE p.entity_id IN (b.expense_id,g.c_expense_id) OR p.claim_token=b.claim_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs n WHERE n.expense_id IN (b.expense_id,g.c_expense_id)
    OR n.epoch_id=b.epoch_id OR n.operation_token=b.claim_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches d WHERE d.expense_id IN (b.expense_id,g.c_expense_id))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE' AND
    (p.operation_token=b.claim_token OR p.entity_id IN (b.expense_id,g.c_expense_id)
      OR substr(p.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|' OR substr(p.entity_id,1,length(g.c_expense_id)+1)=g.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p WHERE p.entity_type='EXPENSE' AND
    (p.operation_token=b.claim_token OR p.entity_id IN (b.expense_id,g.c_expense_id)
      OR substr(p.entity_id,1,length(b.expense_id)+1)=b.expense_id||'|' OR substr(p.entity_id,1,length(g.c_expense_id)+1)=g.c_expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index p WHERE p.entity_key IN (b.expense_id,g.c_expense_id)
    OR substr(p.entity_key,1,length(b.expense_id)+1)=b.expense_id||'|' OR substr(p.entity_key,1,length(g.c_expense_id)+1)=g.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN
    ('EXPENSE:'||b.expense_id||':1','EXPENSE:'||b.expense_id||':2','EXPENSE:'||g.c_expense_id||':1','EXPENSE:'||g.c_expense_id||':2'));

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_guard
BEFORE INSERT ON serial_pilot_release_c_park_reservations
WHEN NEW.parked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p WHERE p.rowid=NEW.rowid OR p.round_id=NEW.round_id
   OR p.grant_digest=NEW.grant_digest OR p.b_claim_token IN (NEW.b_claim_token,NEW.c_claim_token)
   OR p.c_claim_token IN (NEW.b_claim_token,NEW.c_claim_token) OR p.c_job_id=NEW.c_job_id
   OR p.c_expense_id=NEW.c_expense_id OR p.c_epoch_id=NEW.c_epoch_id)
 OR EXISTS(SELECT 1 FROM stable_workbook_claims WHERE operation_token=NEW.c_claim_token)
 OR EXISTS(SELECT 1 FROM stable_recovery_operations WHERE operation_token=NEW.c_claim_token)
 OR EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE epoch_id=NEW.c_epoch_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_eligible g
   WHERE g.round_id=NEW.round_id AND g.grant_digest=NEW.grant_digest AND g.b_claim_token=NEW.b_claim_token
   AND g.c_job_id=NEW.c_job_id AND g.c_expense_id=NEW.c_expense_id
   AND g.notice_style_digest=NEW.pause_style_digest AND g.origin_claim_token<>NEW.c_claim_token)
BEGIN SELECT RAISE(ABORT,'release C park unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_apply
AFTER INSERT ON serial_pilot_release_c_park_reservations
BEGIN
  UPDATE sync_jobs SET status='REVIEW',last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED',updated_at=NEW.parked_at,next_attempt_at=NULL
    WHERE job_id=(SELECT job_id FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id)
      AND status='PENDING' AND attempt_count=0 AND lease_token IS NULL AND lease_until IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C B job not parked') END;
  UPDATE stable_recovery_epochs SET state='REVIEW',updated_at=NEW.parked_at
    WHERE epoch_id=(SELECT epoch_id FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id) AND state='ARMED';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C B epoch not parked') END;
  UPDATE stable_recovery_epochs SET state='CLOSED',updated_at=NEW.parked_at
    WHERE epoch_id=(SELECT epoch_id FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id) AND state='REVIEW';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C B epoch not closed') END;
  DELETE FROM stable_workbook_claims WHERE operation_token=NEW.b_claim_token AND state='HELD' AND phase='SERIAL_PILOT_ADOPTED'
    AND spreadsheet_id=(SELECT spreadsheet_id FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id)
    AND notice_stamp IS NULL AND notice_identity IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C B claim not transferred') END;
  INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,created_at,updated_at)
    SELECT spreadsheet_id,NEW.c_claim_token,'HELD','SERIAL_PILOT_ADOPTED',NEW.parked_at,NEW.parked_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C claim not reserved') END;
  INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,'ARMED','EXPENSE',NEW.c_expense_id,1,NEW.parked_at,NEW.parked_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C epoch not reserved') END;
  INSERT INTO continuous_normal_recovery_admissions(epoch_id,spreadsheet_id,expense_id,source_version,created_at)
    SELECT NEW.c_epoch_id,spreadsheet_id,NEW.c_expense_id,1,NEW.parked_at
    FROM serial_pilot_release_b_reservations WHERE round_id=NEW.round_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C admission not reserved') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_no_update
BEFORE UPDATE ON serial_pilot_release_c_park_reservations
BEGIN SELECT RAISE(ABORT,'release C park receipt retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_no_delete
BEFORE DELETE ON serial_pilot_release_c_park_reservations
BEGIN SELECT RAISE(ABORT,'release C park receipt retained'); END;

-- The exceptions are reachable only during the immutable edge insertion.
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
BEGIN
  -- An ordinary acquisition or stale-lease takeover loses the CAS without
  -- spending an attempt. Other state changes are errors, including recovery.
  SELECT CASE WHEN NEW.status='PROCESSING' AND NEW.attempt_count=OLD.attempt_count+1
    AND NEW.lease_token IS NOT OLD.lease_token THEN RAISE(IGNORE)
    ELSE RAISE(ABORT,'release B job mutation fenced') END;
END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_epoch_update;
CREATE TRIGGER serial_pilot_release_b_epoch_update
BEFORE UPDATE ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations b JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id
  WHERE e.rowid IN (OLD.rowid,NEW.rowid) OR e.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN ('ARMED','REVIEW') AND NEW.state IN ('ARMED','REVIEW')))
 AND NOT (OLD.rowid=NEW.rowid AND NEW.epoch_id=OLD.epoch_id AND NEW.spreadsheet_id=OLD.spreadsheet_id
   AND NEW.target_type=OLD.target_type AND NEW.target_key=OLD.target_key AND NEW.target_version=OLD.target_version
   AND NEW.created_at=OLD.created_at AND ((OLD.state='ARMED' AND NEW.state='REVIEW') OR (OLD.state='REVIEW' AND NEW.state='CLOSED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.epoch_id=OLD.epoch_id
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='REVIEW' AND j.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED'
       AND j.updated_at=p.parked_at
     JOIN stable_workbook_claims c ON c.operation_token=b.claim_token AND c.spreadsheet_id=b.spreadsheet_id
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
     WHERE p.parked_at=NEW.updated_at AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE epoch_id=p.c_epoch_id)))
BEGIN SELECT RAISE(ABORT,'release B provider operation fenced'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_b_claim_delete;
CREATE TRIGGER serial_pilot_release_b_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_b_reservations WHERE claim_token=OLD.operation_token)
 AND NOT (OLD.state='HELD' AND OLD.phase='SERIAL_PILOT_ADOPTED' AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
     JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id AND b.claim_token=OLD.operation_token
       AND b.spreadsheet_id=OLD.spreadsheet_id
     JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='REVIEW' AND j.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED'
       AND j.updated_at=p.parked_at
     JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.state='CLOSED' AND e.updated_at=p.parked_at
     WHERE NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE epoch_id=p.c_epoch_id)))
BEGIN SELECT RAISE(ABORT,'release B workbook claim retained'); END;

-- The original B cannot be adopted or obtain a permit after the park edge.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_no_b_adoption
BEFORE INSERT ON serial_pilot_release_b_adoptions
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=NEW.round_id)
BEGIN SELECT RAISE(ABORT,'release B permanently parked'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_no_b_first_lease
BEFORE INSERT ON serial_pilot_release_b_first_leases
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=NEW.round_id)
BEGIN SELECT RAISE(ABORT,'release B permanently parked'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_no_b_prepare
BEFORE INSERT ON serial_pilot_release_b_daily_preparations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=NEW.round_id)
BEGIN SELECT RAISE(ABORT,'release B permanently parked'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_park_no_b_dispatch
BEFORE INSERT ON serial_pilot_release_b_daily_dispatches
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=NEW.round_id)
BEGIN SELECT RAISE(ABORT,'release B permanently parked'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_job_insert
BEFORE INSERT ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_job_id=NEW.job_id OR (NEW.entity_type='EXPENSE' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
BEGIN SELECT RAISE(ABORT,'RELEASE_B_QUEUE_FENCED'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_job_update
BEFORE UPDATE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  WHERE p.c_job_id IN (OLD.job_id,NEW.job_id)
     OR (NEW.entity_type='EXPENSE' AND p.c_expense_id=NEW.entity_key AND NEW.entity_version=1)
     OR EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.rowid=NEW.rowid))
BEGIN SELECT RAISE(ABORT,'RELEASE_B_QUEUE_FENCED'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_job_delete
BEFORE DELETE ON sync_jobs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE c_job_id=OLD.job_id)
BEGIN SELECT RAISE(ABORT,'RELEASE_B_QUEUE_FENCED'); END;

-- Version 1 uses the existing typed failure error, including stale DLQ deliveries.
DROP VIEW IF EXISTS serial_pilot_release_b_protected_failures;
CREATE VIEW serial_pilot_release_b_protected_failures AS
SELECT 'malipang-jobs' AS queue_name, 'EXPENSE:'||b.expense_id||':'||b.source_version AS job_key
FROM serial_pilot_release_b_reservations b
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_rounds r WHERE r.round_id=b.round_id AND r.state='CLOSED')
UNION ALL
SELECT 'malipang-jobs','EXPENSE:'||c.c_expense_id||':1' FROM serial_pilot_release_c_park_reservations c;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE (NEW.operation_token=p.c_claim_token OR NEW.spreadsheet_id=b.spreadsheet_id)
    AND NOT (NEW.operation_token=p.c_claim_token AND NEW.spreadsheet_id=b.spreadsheet_id
      AND NEW.state='HELD' AND NEW.phase='SERIAL_PILOT_ADOPTED' AND NEW.notice_stamp IS NULL
      AND NEW.notice_identity IS NULL AND NEW.review_reason IS NULL
      AND NEW.created_at=p.parked_at AND NEW.updated_at=p.parked_at
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.rowid=NEW.rowid OR c.spreadsheet_id=b.spreadsheet_id)))
 OR EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_park_reservations p ON p.c_claim_token=c.operation_token
   WHERE c.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,'release C claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_park_reservations p ON p.c_claim_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
      OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
BEGIN SELECT RAISE(ABORT,'release C claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE c_claim_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,'release C claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_epoch_insert
BEFORE INSERT ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE (NEW.epoch_id=p.c_epoch_id OR (NEW.spreadsheet_id=b.spreadsheet_id AND NEW.state IN ('ARMED','REVIEW')))
    AND NOT (NEW.epoch_id=p.c_epoch_id AND NEW.spreadsheet_id=b.spreadsheet_id AND NEW.state='ARMED'
      AND NEW.target_type='EXPENSE' AND NEW.target_key=p.c_expense_id AND NEW.target_version=1
      AND NEW.created_at=p.parked_at AND NEW.updated_at=p.parked_at
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.rowid=NEW.rowid OR e.epoch_id=p.c_epoch_id)))
 OR EXISTS(SELECT 1 FROM stable_recovery_epochs e JOIN serial_pilot_release_c_park_reservations p ON p.c_epoch_id=e.epoch_id
   WHERE e.rowid=NEW.rowid)
BEGIN SELECT RAISE(ABORT,'release C epoch fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_epoch_update
BEFORE UPDATE ON stable_recovery_epochs
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p JOIN stable_recovery_epochs e ON e.epoch_id=p.c_epoch_id
  WHERE e.rowid IN (OLD.rowid,NEW.rowid) OR e.epoch_id IN (OLD.epoch_id,NEW.epoch_id)
    OR (e.spreadsheet_id=NEW.spreadsheet_id AND e.state IN ('ARMED','REVIEW') AND NEW.state IN ('ARMED','REVIEW')))
BEGIN SELECT RAISE(ABORT,'release C epoch fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_no_operation
BEFORE INSERT ON stable_recovery_operations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE c_epoch_id=NEW.epoch_id OR c_claim_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release C provider operation fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p WHERE p.c_claim_token=NEW.operation_token
  OR (NEW.entity_type='EXPENSE' AND (p.c_expense_id=NEW.entity_id OR substr(NEW.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
BEGIN SELECT RAISE(ABORT,'release C provider projection fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations p
  JOIN serial_pilot_release_b_reservations b ON b.round_id=p.round_id
  WHERE NEW.operation_token=p.c_claim_token OR (NEW.spreadsheet_id=b.spreadsheet_id AND NEW.entity_id=p.c_expense_id))
BEGIN SELECT RAISE(ABORT,'release C provider marker fenced'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_park_integrity AS
SELECT verified FROM serial_pilot_release_b_daily_integrity
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
  'serial_pilot_release_c_park_grant_insert','serial_pilot_release_c_park_grant_update','serial_pilot_release_c_park_grant_no_delete',
  'serial_pilot_release_c_park_guard','serial_pilot_release_c_park_apply',
  'serial_pilot_release_c_park_no_update','serial_pilot_release_c_park_no_delete',
  'serial_pilot_release_c_park_no_b_adoption','serial_pilot_release_c_park_no_b_first_lease',
  'serial_pilot_release_c_park_no_b_prepare','serial_pilot_release_c_park_no_b_dispatch',
  'serial_pilot_release_c_job_insert','serial_pilot_release_c_job_update','serial_pilot_release_c_job_delete',
  'serial_pilot_release_c_claim_insert','serial_pilot_release_c_claim_update','serial_pilot_release_c_claim_delete',
  'serial_pilot_release_c_epoch_insert','serial_pilot_release_c_epoch_update',
  'serial_pilot_release_c_no_operation','serial_pilot_release_c_no_projection','serial_pilot_release_c_no_marker'))=22
 AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='serial_pilot_release_b_protected_failures'
   AND instr(sql,'serial_pilot_release_c_park_reservations')>0);
