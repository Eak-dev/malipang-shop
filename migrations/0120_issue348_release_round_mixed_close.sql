-- Every category takes its own evidence. A held or ambiguous workflow stays OPEN.
CREATE VIEW IF NOT EXISTS serial_pilot_release_round_mixed_b_completion AS
SELECT b.round_id,b.spreadsheet_id,b.incident_fingerprint,b.source_revision,b.job_id,b.expense_id,b.trace_id,b.posting_month,
  f.close_token,f.close_digest
FROM serial_pilot_release_b_reservations b
JOIN serial_pilot_release_b_final_closes f ON f.round_id=b.round_id
JOIN serial_pilot_release_b_final_admissions a ON a.round_id=f.round_id AND a.operation_token=f.operation_token
  AND a.admission_token=f.admission_token AND a.lease_token=f.lease_token AND a.stage_index=f.stage_index
JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type='EXPENSE' AND j.entity_key=b.expense_id AND j.entity_version=b.source_version
  AND j.trace_id=b.trace_id AND j.status='COMPLETED' AND j.attempt_count=f.stage_index+2 AND j.updated_at=f.closed_at
  AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL AND j.next_attempt_at IS NULL
JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.spreadsheet_id=b.spreadsheet_id AND e.target_type='EXPENSE'
  AND e.target_key=b.expense_id AND e.target_version=b.source_version AND e.state='COMPLETE' AND e.updated_at=f.closed_at
JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=f.operation_token
  AND o.admitted_at=a.admitted_at AND o.verified_at=f.closed_at AND o.state='VERIFIED'
WHERE NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=o.operation_token);

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_mixed_member_evidence AS
WITH source AS (
  SELECT i.round_id,i.ordinal,i.job_id,s.spreadsheet_id,s.fingerprint,s.source_revision,
    j.entity_key AS expense_id,j.trace_id,j.status,j.attempt_count,j.last_error,j.next_attempt_at,j.updated_at,
    b.close_digest AS verified_b,c.observation_digest AS verified_c,p.grant_digest AS parked_b,coalesce(p.c_job_id,successor.c_job_id) AS successor_job_id,
    CASE WHEN j.status IN ('PENDING','REVIEW') AND j.attempt_count=0
      AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_type='EXPENSE'
        AND (q.entity_id=j.entity_key OR substr(q.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))
      AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.spreadsheet_id=s.spreadsheet_id
        AND (q.entity_id=j.entity_key OR substr(q.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))
      AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.spreadsheet_id=s.spreadsheet_id
        AND (q.entity_id=j.entity_key OR substr(q.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))
      AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_id=j.entity_key)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.target_type='EXPENSE'
        AND q.target_key=j.entity_key AND q.target_version=j.entity_version)
      AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q
        WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_type='EXPENSE'
        AND (q.entity_id=j.entity_key OR substr(q.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))
      AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_id=j.entity_key)
      AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=j.entity_key OR substr(q.entity_key,1,length(j.entity_key)+1)=j.entity_key||'|')
    THEN 1 ELSE 0 END AS no_dispatch
  FROM serial_pilot_round_items i
  JOIN serial_pilot_release_round_scopes s ON s.round_id=i.round_id
  JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_version=1
    AND j.lease_token IS NULL AND j.lease_until IS NULL
  JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status='CONFIRMED'
    AND length(e.transaction_date)=10 AND date(e.transaction_date,'+0 days')=e.transaction_date
  JOIN continuous_daily_post_cutover_expenses cut ON cut.spreadsheet_id=s.spreadsheet_id AND cut.expense_id=e.expense_id
  LEFT JOIN serial_pilot_release_round_mixed_b_completion b ON i.ordinal=0 AND b.round_id=s.round_id AND b.spreadsheet_id=s.spreadsheet_id
    AND b.incident_fingerprint=s.fingerprint AND b.source_revision=s.source_revision AND b.job_id=i.job_id AND b.expense_id=e.expense_id
    AND b.trace_id=j.trace_id AND b.posting_month=substr(e.transaction_date,1,7)
  LEFT JOIN serial_pilot_release_c_final_closed c ON i.ordinal=1 AND c.round_id=s.round_id AND c.spreadsheet_id=s.spreadsheet_id
    AND c.source_revision=s.source_revision AND c.c_job_id=i.job_id AND c.c_expense_id=e.expense_id AND c.c_trace_id=j.trace_id
  LEFT JOIN serial_pilot_release_c_after_b_reservations successor ON i.ordinal=0 AND successor.round_id=b.round_id
    AND successor.b_close_digest=b.close_digest AND successor.b_close_token=b.close_token
  LEFT JOIN serial_pilot_release_b_reservations reserved ON i.ordinal=0 AND reserved.round_id=s.round_id
    AND reserved.spreadsheet_id=s.spreadsheet_id AND reserved.incident_fingerprint=s.fingerprint
    AND reserved.source_revision=s.source_revision AND reserved.job_id=i.job_id AND reserved.expense_id=e.expense_id
    AND reserved.source_version=j.entity_version AND reserved.trace_id=j.trace_id AND reserved.posting_month=substr(e.transaction_date,1,7)
  LEFT JOIN serial_pilot_release_c_park_reservations p ON p.round_id=reserved.round_id AND p.b_claim_token=reserved.claim_token
    AND p.pause_style_digest=reserved.notice_style_digest AND p.parked_at=j.updated_at AND j.status='REVIEW'
    AND j.attempt_count=0 AND j.last_error='ISSUE348_RELEASE_B_PARKED_UNADOPTED' AND j.next_attempt_at IS NULL
    AND EXISTS(SELECT 1 FROM stable_recovery_epochs ended WHERE ended.epoch_id=reserved.epoch_id AND ended.spreadsheet_id=s.spreadsheet_id
      AND ended.target_type='EXPENSE' AND ended.target_key=e.expense_id AND ended.target_version=1
      AND ended.state='CLOSED' AND ended.updated_at=p.parked_at)
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases lease WHERE lease.round_id=reserved.round_id)
    AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=reserved.epoch_id)
    AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_type='EXPENSE'
      AND (q.entity_id=e.expense_id OR substr(q.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|'))
  WHERE NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type=j.entity_type AND other.entity_key=j.entity_key
    AND other.entity_version<>j.entity_version)
    AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
      AND f.job_key IN ('EXPENSE:'||j.entity_key||':1','EXPENSE:'||j.entity_key||':2'))
), classified AS (
  SELECT source.*,CASE WHEN verified_b IS NOT NULL OR verified_c IS NOT NULL THEN 'VERIFIED'
    WHEN parked_b IS NOT NULL THEN 'PARKED'
    WHEN status='REVIEW' AND no_dispatch=1 AND next_attempt_at IS NULL THEN 'RECONCILE'
    WHEN status='PENDING' AND no_dispatch=1 AND last_error IS NULL THEN 'NOT_STARTED' END AS category
  FROM source
)
SELECT round_id,spreadsheet_id,fingerprint,source_revision,ordinal,job_id,category,
  CASE category WHEN 'VERIFIED' THEN 'FULL_READBACK' WHEN 'PARKED' THEN 'PARKED_UNADOPTED'
    WHEN 'RECONCILE' THEN 'UNVERIFIED' WHEN 'NOT_STARTED' THEN 'NO_PROVIDER_WRITE' END AS evidence,
  coalesce(verified_b,verified_c,parked_b) AS proof_digest,successor_job_id
FROM classified;

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_mixed_ready AS
SELECT s.round_id,s.spreadsheet_id,s.fingerprint,s.source_revision AS revision,r.selected_count,
  json_group_array(json_array(m.ordinal,m.job_id,m.category,m.evidence,m.proof_digest,m.successor_job_id) ORDER BY m.ordinal) AS member_evidence
FROM serial_pilot_release_round_scopes s
JOIN serial_pilot_rounds r ON r.round_id=s.round_id AND r.state='OPEN' AND r.selected_count BETWEEN 1 AND 100
JOIN serial_pilot_round_bindings b ON b.round_id=r.round_id AND b.spreadsheet_id=s.spreadsheet_id AND b.fingerprint=s.fingerprint
JOIN stable_source_revision v ON v.singleton=1 AND v.revision=s.source_revision
JOIN serial_pilot_release_round_mixed_member_evidence m ON m.round_id=s.round_id AND m.spreadsheet_id=s.spreadsheet_id
  AND m.fingerprint=s.fingerprint AND m.source_revision=s.source_revision
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_integrity)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_integrity)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_integrity)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
  AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=s.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.spreadsheet_id=s.spreadsheet_id AND e.state IN ('ARMED','REVIEW'))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox j WHERE j.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=s.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=s.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=s.round_id)
  AND NOT EXISTS(SELECT 1 FROM admin_audit a
    WHERE a.action IN ('ISSUE296_PAUSED_NOTICE_HANDOVER','ISSUE296_SERIAL_EXPENSE_HANDOVER')
      AND (CASE WHEN json_valid(a.after_json) THEN json_extract(a.after_json,'$.roundId') END=s.round_id
        OR (a.reason=s.fingerprint AND CASE WHEN json_valid(a.before_json) THEN json_extract(a.before_json,'$.book') END=s.spreadsheet_id
          AND EXISTS(SELECT 1 FROM serial_pilot_round_items i WHERE i.round_id=s.round_id
            AND (i.job_id=a.entity_key OR i.job_id=CASE WHEN json_valid(a.before_json) THEN json_extract(a.before_json,'$.predecessorJobId') END)))))
GROUP BY s.round_id,s.spreadsheet_id,s.fingerprint,s.source_revision,r.selected_count
HAVING count(*)=r.selected_count AND count(m.category)=r.selected_count
  AND count(*) FILTER(WHERE m.ordinal=0 AND m.category IN ('VERIFIED','PARKED'))=1;
CREATE TABLE IF NOT EXISTS serial_pilot_release_round_mixed_closes (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_round_scopes(round_id),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  result_digest TEXT NOT NULL UNIQUE CHECK(length(result_digest)=64 AND result_digest NOT GLOB '*[^a-f0-9]*'),
  member_evidence TEXT NOT NULL CHECK(json_valid(member_evidence) AND json_type(member_evidence)='array'
    AND json_array_length(member_evidence) BETWEEN 1 AND 100 AND length(member_evidence)<=65000),
  closed_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',closed_at) IS closed_at)
) STRICT;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_mixed_close_insert
BEFORE INSERT ON serial_pilot_release_round_mixed_closes
WHEN NEW.closed_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_closes q WHERE q.rowid=NEW.rowid
    OR q.round_id=NEW.round_id OR q.result_digest=NEW.result_digest)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_ready r WHERE r.round_id=NEW.round_id AND r.revision=NEW.source_revision
    AND r.member_evidence=NEW.member_evidence AND r.selected_count=json_array_length(NEW.member_evidence))
BEGIN SELECT RAISE(ABORT,'release mixed round close unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_mixed_close_apply
AFTER INSERT ON serial_pilot_release_round_mixed_closes
BEGIN
  INSERT INTO serial_pilot_round_results(round_id,job_id,category,evidence,successor_job_id)
    SELECT NEW.round_id,json_extract(m.value,'$[1]'),json_extract(m.value,'$[2]'),
      json_extract(m.value,'$[3]'),json_extract(m.value,'$[5]') FROM json_each(NEW.member_evidence) m ORDER BY m.key;
  SELECT CASE WHEN changes()<>json_array_length(NEW.member_evidence)
    THEN RAISE(ABORT,'release mixed round members unapplied') END;
  UPDATE serial_pilot_rounds SET state='CLOSED',closed_at=NEW.closed_at,reason='MEMBER_EVIDENCE_SEALED'
    WHERE round_id=NEW.round_id AND state='OPEN' AND selected_count=json_array_length(NEW.member_evidence);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release mixed round close unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_mixed_close_no_update
BEFORE UPDATE ON serial_pilot_release_round_mixed_closes
BEGIN SELECT RAISE(ABORT,'release mixed round close immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_round_mixed_close_no_delete
BEFORE DELETE ON serial_pilot_release_round_mixed_closes
BEGIN SELECT RAISE(ABORT,'release mixed round close retained'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_reconcile_result;
CREATE TRIGGER serial_pilot_release_reconcile_result BEFORE INSERT ON serial_pilot_round_results
 WHEN EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes WHERE round_id = NEW.round_id)
   AND (NEW.category <> 'RECONCILE' OR NEW.evidence <> 'UNVERIFIED' OR NEW.successor_job_id IS NOT NULL
        OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id = NEW.round_id))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_closes m JOIN json_each(m.member_evidence) a
   JOIN serial_pilot_round_items i ON i.round_id=m.round_id AND i.ordinal=a.key AND i.job_id=json_extract(a.value,'$[1]')
   WHERE m.round_id=NEW.round_id AND i.job_id=NEW.job_id AND json_extract(a.value,'$[0]')=i.ordinal
     AND json_extract(a.value,'$[2]')=NEW.category AND json_extract(a.value,'$[3]')=NEW.evidence
     AND json_extract(a.value,'$[5]') IS NEW.successor_job_id
     AND EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_integrity))
 BEGIN SELECT RAISE(ABORT, 'release round result unverified'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_close_guard;
CREATE TRIGGER serial_pilot_release_close_guard BEFORE UPDATE OF state ON serial_pilot_rounds
 WHEN NEW.state = 'CLOSED' AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes WHERE round_id = OLD.round_id)
   AND (NEW.reason IS NOT (CASE WHEN OLD.selected_count = 0 THEN 'EMPTY_SELECTION' ELSE 'EVIDENCE_REQUIRED' END)
        OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id = OLD.round_id AND closed_at = NEW.closed_at))
 AND NOT (NEW.reason='MEMBER_EVIDENCE_SEALED' AND EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_closes m
   WHERE m.round_id=OLD.round_id AND m.closed_at=NEW.closed_at AND json_array_length(m.member_evidence)=OLD.selected_count
     AND EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_integrity)))
 BEGIN SELECT RAISE(ABORT, 'release round close unverified'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_mixed_integrity AS
WITH expected(type,name,tbl_name,sql) AS (VALUES
 ('trigger','serial_pilot_release_close_guard','serial_pilot_rounds','CREATE TRIGGER serial_pilot_release_close_guard BEFORE UPDATE OF state ON serial_pilot_rounds
 WHEN NEW.state = ''CLOSED'' AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes WHERE round_id = OLD.round_id)
   AND (NEW.reason IS NOT (CASE WHEN OLD.selected_count = 0 THEN ''EMPTY_SELECTION'' ELSE ''EVIDENCE_REQUIRED'' END)
        OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id = OLD.round_id AND closed_at = NEW.closed_at))
 AND NOT (NEW.reason=''MEMBER_EVIDENCE_SEALED'' AND EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_closes m
   WHERE m.round_id=OLD.round_id AND m.closed_at=NEW.closed_at AND json_array_length(m.member_evidence)=OLD.selected_count
     AND EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_integrity)))
 BEGIN SELECT RAISE(ABORT, ''release round close unverified''); END'),
 ('trigger','serial_pilot_release_reconcile_result','serial_pilot_round_results','CREATE TRIGGER serial_pilot_release_reconcile_result BEFORE INSERT ON serial_pilot_round_results
 WHEN EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes WHERE round_id = NEW.round_id)
   AND (NEW.category <> ''RECONCILE'' OR NEW.evidence <> ''UNVERIFIED'' OR NEW.successor_job_id IS NOT NULL
        OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id = NEW.round_id))
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_closes m JOIN json_each(m.member_evidence) a
   JOIN serial_pilot_round_items i ON i.round_id=m.round_id AND i.ordinal=a.key AND i.job_id=json_extract(a.value,''$[1]'')
   WHERE m.round_id=NEW.round_id AND i.job_id=NEW.job_id AND json_extract(a.value,''$[0]'')=i.ordinal
     AND json_extract(a.value,''$[2]'')=NEW.category AND json_extract(a.value,''$[3]'')=NEW.evidence
     AND json_extract(a.value,''$[5]'') IS NEW.successor_job_id
     AND EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_integrity))
 BEGIN SELECT RAISE(ABORT, ''release round result unverified''); END'),
 ('view','serial_pilot_release_round_mixed_b_completion','serial_pilot_release_round_mixed_b_completion','CREATE VIEW serial_pilot_release_round_mixed_b_completion AS
SELECT b.round_id,b.spreadsheet_id,b.incident_fingerprint,b.source_revision,b.job_id,b.expense_id,b.trace_id,b.posting_month,
  f.close_token,f.close_digest
FROM serial_pilot_release_b_reservations b
JOIN serial_pilot_release_b_final_closes f ON f.round_id=b.round_id
JOIN serial_pilot_release_b_final_admissions a ON a.round_id=f.round_id AND a.operation_token=f.operation_token
  AND a.admission_token=f.admission_token AND a.lease_token=f.lease_token AND a.stage_index=f.stage_index
JOIN sync_jobs j ON j.job_id=b.job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=b.expense_id AND j.entity_version=b.source_version
  AND j.trace_id=b.trace_id AND j.status=''COMPLETED'' AND j.attempt_count=f.stage_index+2 AND j.updated_at=f.closed_at
  AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.last_error IS NULL AND j.next_attempt_at IS NULL
JOIN stable_recovery_epochs e ON e.epoch_id=b.epoch_id AND e.spreadsheet_id=b.spreadsheet_id AND e.target_type=''EXPENSE''
  AND e.target_key=b.expense_id AND e.target_version=b.source_version AND e.state=''COMPLETE'' AND e.updated_at=f.closed_at
JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=f.operation_token
  AND o.admitted_at=a.admitted_at AND o.verified_at=f.closed_at AND o.state=''VERIFIED''
WHERE NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=o.operation_token)'),
 ('trigger','serial_pilot_release_round_mixed_close_apply','serial_pilot_release_round_mixed_closes','CREATE TRIGGER serial_pilot_release_round_mixed_close_apply
AFTER INSERT ON serial_pilot_release_round_mixed_closes
BEGIN
  INSERT INTO serial_pilot_round_results(round_id,job_id,category,evidence,successor_job_id)
    SELECT NEW.round_id,json_extract(m.value,''$[1]''),json_extract(m.value,''$[2]''),
      json_extract(m.value,''$[3]''),json_extract(m.value,''$[5]'') FROM json_each(NEW.member_evidence) m ORDER BY m.key;
  SELECT CASE WHEN changes()<>json_array_length(NEW.member_evidence)
    THEN RAISE(ABORT,''release mixed round members unapplied'') END;
  UPDATE serial_pilot_rounds SET state=''CLOSED'',closed_at=NEW.closed_at,reason=''MEMBER_EVIDENCE_SEALED''
    WHERE round_id=NEW.round_id AND state=''OPEN'' AND selected_count=json_array_length(NEW.member_evidence);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release mixed round close unapplied'') END;
END'),
 ('trigger','serial_pilot_release_round_mixed_close_insert','serial_pilot_release_round_mixed_closes','CREATE TRIGGER serial_pilot_release_round_mixed_close_insert
BEFORE INSERT ON serial_pilot_release_round_mixed_closes
WHEN NEW.closed_at IS NOT strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_closes q WHERE q.rowid=NEW.rowid
    OR q.round_id=NEW.round_id OR q.result_digest=NEW.result_digest)
  OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_ready r WHERE r.round_id=NEW.round_id AND r.revision=NEW.source_revision
    AND r.member_evidence=NEW.member_evidence AND r.selected_count=json_array_length(NEW.member_evidence))
BEGIN SELECT RAISE(ABORT,''release mixed round close unverified''); END'),
 ('trigger','serial_pilot_release_round_mixed_close_no_delete','serial_pilot_release_round_mixed_closes','CREATE TRIGGER serial_pilot_release_round_mixed_close_no_delete
BEFORE DELETE ON serial_pilot_release_round_mixed_closes
BEGIN SELECT RAISE(ABORT,''release mixed round close retained''); END'),
 ('trigger','serial_pilot_release_round_mixed_close_no_update','serial_pilot_release_round_mixed_closes','CREATE TRIGGER serial_pilot_release_round_mixed_close_no_update
BEFORE UPDATE ON serial_pilot_release_round_mixed_closes
BEGIN SELECT RAISE(ABORT,''release mixed round close immutable''); END'),
 ('table','serial_pilot_release_round_mixed_closes','serial_pilot_release_round_mixed_closes','CREATE TABLE serial_pilot_release_round_mixed_closes (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_round_scopes(round_id),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  result_digest TEXT NOT NULL UNIQUE CHECK(length(result_digest)=64 AND result_digest NOT GLOB ''*[^a-f0-9]*''),
  member_evidence TEXT NOT NULL CHECK(json_valid(member_evidence) AND json_type(member_evidence)=''array''
    AND json_array_length(member_evidence) BETWEEN 1 AND 100 AND length(member_evidence)<=65000),
  closed_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',closed_at) IS closed_at)
) STRICT'),
 ('view','serial_pilot_release_round_mixed_member_evidence','serial_pilot_release_round_mixed_member_evidence','CREATE VIEW serial_pilot_release_round_mixed_member_evidence AS
WITH source AS (
  SELECT i.round_id,i.ordinal,i.job_id,s.spreadsheet_id,s.fingerprint,s.source_revision,
    j.entity_key AS expense_id,j.trace_id,j.status,j.attempt_count,j.last_error,j.next_attempt_at,j.updated_at,
    b.close_digest AS verified_b,c.observation_digest AS verified_c,p.grant_digest AS parked_b,coalesce(p.c_job_id,successor.c_job_id) AS successor_job_id,
    CASE WHEN j.status IN (''PENDING'',''REVIEW'') AND j.attempt_count=0
      AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_type=''EXPENSE''
        AND (q.entity_id=j.entity_key OR substr(q.entity_id,1,length(j.entity_key)+1)=j.entity_key||''|''))
      AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE q.spreadsheet_id=s.spreadsheet_id
        AND (q.entity_id=j.entity_key OR substr(q.entity_id,1,length(j.entity_key)+1)=j.entity_key||''|''))
      AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.spreadsheet_id=s.spreadsheet_id
        AND (q.entity_id=j.entity_key OR substr(q.entity_id,1,length(j.entity_key)+1)=j.entity_key||''|''))
      AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_id=j.entity_key)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.target_type=''EXPENSE''
        AND q.target_key=j.entity_key AND q.target_version=j.entity_version)
      AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q
        WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_type=''EXPENSE''
        AND (q.entity_id=j.entity_key OR substr(q.entity_id,1,length(j.entity_key)+1)=j.entity_key||''|''))
      AND NOT EXISTS(SELECT 1 FROM continuous_daily_write_evidence q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_id=j.entity_key)
      AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=j.entity_key OR substr(q.entity_key,1,length(j.entity_key)+1)=j.entity_key||''|'')
    THEN 1 ELSE 0 END AS no_dispatch
  FROM serial_pilot_round_items i
  JOIN serial_pilot_release_round_scopes s ON s.round_id=i.round_id
  JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type=''EXPENSE'' AND j.entity_version=1
    AND j.lease_token IS NULL AND j.lease_until IS NULL
  JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status=''CONFIRMED''
    AND length(e.transaction_date)=10 AND date(e.transaction_date,''+0 days'')=e.transaction_date
  JOIN continuous_daily_post_cutover_expenses cut ON cut.spreadsheet_id=s.spreadsheet_id AND cut.expense_id=e.expense_id
  LEFT JOIN serial_pilot_release_round_mixed_b_completion b ON i.ordinal=0 AND b.round_id=s.round_id AND b.spreadsheet_id=s.spreadsheet_id
    AND b.incident_fingerprint=s.fingerprint AND b.source_revision=s.source_revision AND b.job_id=i.job_id AND b.expense_id=e.expense_id
    AND b.trace_id=j.trace_id AND b.posting_month=substr(e.transaction_date,1,7)
  LEFT JOIN serial_pilot_release_c_final_closed c ON i.ordinal=1 AND c.round_id=s.round_id AND c.spreadsheet_id=s.spreadsheet_id
    AND c.source_revision=s.source_revision AND c.c_job_id=i.job_id AND c.c_expense_id=e.expense_id AND c.c_trace_id=j.trace_id
  LEFT JOIN serial_pilot_release_c_after_b_reservations successor ON i.ordinal=0 AND successor.round_id=b.round_id
    AND successor.b_close_digest=b.close_digest AND successor.b_close_token=b.close_token
  LEFT JOIN serial_pilot_release_b_reservations reserved ON i.ordinal=0 AND reserved.round_id=s.round_id
    AND reserved.spreadsheet_id=s.spreadsheet_id AND reserved.incident_fingerprint=s.fingerprint
    AND reserved.source_revision=s.source_revision AND reserved.job_id=i.job_id AND reserved.expense_id=e.expense_id
    AND reserved.source_version=j.entity_version AND reserved.trace_id=j.trace_id AND reserved.posting_month=substr(e.transaction_date,1,7)
  LEFT JOIN serial_pilot_release_c_park_reservations p ON p.round_id=reserved.round_id AND p.b_claim_token=reserved.claim_token
    AND p.pause_style_digest=reserved.notice_style_digest AND p.parked_at=j.updated_at AND j.status=''REVIEW''
    AND j.attempt_count=0 AND j.last_error=''ISSUE348_RELEASE_B_PARKED_UNADOPTED'' AND j.next_attempt_at IS NULL
    AND EXISTS(SELECT 1 FROM stable_recovery_epochs ended WHERE ended.epoch_id=reserved.epoch_id AND ended.spreadsheet_id=s.spreadsheet_id
      AND ended.target_type=''EXPENSE'' AND ended.target_key=e.expense_id AND ended.target_version=1
      AND ended.state=''CLOSED'' AND ended.updated_at=p.parked_at)
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_first_leases lease WHERE lease.round_id=reserved.round_id)
    AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=reserved.epoch_id)
    AND NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE q.spreadsheet_id=s.spreadsheet_id AND q.entity_type=''EXPENSE''
      AND (q.entity_id=e.expense_id OR substr(q.entity_id,1,length(e.expense_id)+1)=e.expense_id||''|''))
  WHERE NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type=j.entity_type AND other.entity_key=j.entity_key
    AND other.entity_version<>j.entity_version)
    AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
      AND f.job_key IN (''EXPENSE:''||j.entity_key||'':1'',''EXPENSE:''||j.entity_key||'':2''))
), classified AS (
  SELECT source.*,CASE WHEN verified_b IS NOT NULL OR verified_c IS NOT NULL THEN ''VERIFIED''
    WHEN parked_b IS NOT NULL THEN ''PARKED''
    WHEN status=''REVIEW'' AND no_dispatch=1 AND next_attempt_at IS NULL THEN ''RECONCILE''
    WHEN status=''PENDING'' AND no_dispatch=1 AND last_error IS NULL THEN ''NOT_STARTED'' END AS category
  FROM source
)
SELECT round_id,spreadsheet_id,fingerprint,source_revision,ordinal,job_id,category,
  CASE category WHEN ''VERIFIED'' THEN ''FULL_READBACK'' WHEN ''PARKED'' THEN ''PARKED_UNADOPTED''
    WHEN ''RECONCILE'' THEN ''UNVERIFIED'' WHEN ''NOT_STARTED'' THEN ''NO_PROVIDER_WRITE'' END AS evidence,
  coalesce(verified_b,verified_c,parked_b) AS proof_digest,successor_job_id
FROM classified'),
 ('view','serial_pilot_release_round_mixed_ready','serial_pilot_release_round_mixed_ready','CREATE VIEW serial_pilot_release_round_mixed_ready AS
SELECT s.round_id,s.spreadsheet_id,s.fingerprint,s.source_revision AS revision,r.selected_count,
  json_group_array(json_array(m.ordinal,m.job_id,m.category,m.evidence,m.proof_digest,m.successor_job_id) ORDER BY m.ordinal) AS member_evidence
FROM serial_pilot_release_round_scopes s
JOIN serial_pilot_rounds r ON r.round_id=s.round_id AND r.state=''OPEN'' AND r.selected_count BETWEEN 1 AND 100
JOIN serial_pilot_round_bindings b ON b.round_id=r.round_id AND b.spreadsheet_id=s.spreadsheet_id AND b.fingerprint=s.fingerprint
JOIN stable_source_revision v ON v.singleton=1 AND v.revision=s.source_revision
JOIN serial_pilot_release_round_mixed_member_evidence m ON m.round_id=s.round_id AND m.spreadsheet_id=s.spreadsheet_id
  AND m.fingerprint=s.fingerprint AND m.source_revision=s.source_revision
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_round_mixed_integrity)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_round_integrity)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_integrity)
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)
  AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=s.spreadsheet_id)
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.spreadsheet_id=s.spreadsheet_id AND e.state IN (''ARMED'',''REVIEW''))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs j WHERE j.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox j WHERE j.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=s.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=s.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=s.round_id)
  AND NOT EXISTS(SELECT 1 FROM admin_audit a
    WHERE a.action IN (''ISSUE296_PAUSED_NOTICE_HANDOVER'',''ISSUE296_SERIAL_EXPENSE_HANDOVER'')
      AND (CASE WHEN json_valid(a.after_json) THEN json_extract(a.after_json,''$.roundId'') END=s.round_id
        OR (a.reason=s.fingerprint AND CASE WHEN json_valid(a.before_json) THEN json_extract(a.before_json,''$.book'') END=s.spreadsheet_id
          AND EXISTS(SELECT 1 FROM serial_pilot_round_items i WHERE i.round_id=s.round_id
            AND (i.job_id=a.entity_key OR i.job_id=CASE WHEN json_valid(a.before_json) THEN json_extract(a.before_json,''$.predecessorJobId'') END)))))
GROUP BY s.round_id,s.spreadsheet_id,s.fingerprint,s.source_revision,r.selected_count
HAVING count(*)=r.selected_count AND count(m.category)=r.selected_count
  AND count(*) FILTER(WHERE m.ordinal=0 AND m.category IN (''VERIFIED'',''PARKED''))=1')
)
SELECT 1 AS verified WHERE NOT EXISTS(
  SELECT 1 FROM expected e WHERE NOT EXISTS(
    SELECT 1 FROM sqlite_schema a WHERE a.type=e.type AND a.name=e.name AND a.tbl_name=e.tbl_name AND a.sql=e.sql
  )
);
