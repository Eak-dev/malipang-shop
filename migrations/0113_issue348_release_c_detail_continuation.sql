-- One immutable handoff from a proven C DETAIL ordinal.
CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_continuation_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  prior_operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_ready_results(operation_token),
  prior_lease_token TEXT NOT NULL CHECK(length(prior_lease_token)=36 AND prior_lease_token<>prior_operation_token),
  prior_stage_index INTEGER NOT NULL CHECK(prior_stage_index BETWEEN 1 AND 500),
  prior_item_id TEXT NOT NULL CHECK(length(prior_item_id) BETWEEN 6 AND 133 AND substr(prior_item_id,1,5)='item_' AND substr(prior_item_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
  prior_ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_ready_results(ready_digest),
  prior_proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_proofs(proof_digest),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_c_detail_continuations (
  admission_token TEXT PRIMARY KEY CHECK(length(admission_token)=36 AND admission_token NOT IN(prior_operation_token,prior_lease_token)),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_continuation_grants(grant_digest),
  prior_operation_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_ready_results(operation_token),
  prior_lease_token TEXT NOT NULL CHECK(length(prior_lease_token)=36 AND prior_lease_token<>prior_operation_token),
  prior_stage_index INTEGER NOT NULL CHECK(prior_stage_index BETWEEN 1 AND 500),
  prior_item_id TEXT NOT NULL CHECK(length(prior_item_id) BETWEEN 6 AND 133 AND substr(prior_item_id,1,5)='item_' AND substr(prior_item_id,6) NOT GLOB '*[^A-Za-z0-9_-]*'),
  prior_ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_ready_results(ready_digest),
  prior_proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_proofs(proof_digest),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  prior_admitted_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prior_admitted_at) IS prior_admitted_at),
  prior_lease_until TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',prior_admitted_at,'+15 minutes') IS prior_lease_until),
  prior_pacing_total_admissions INTEGER NOT NULL CHECK(prior_pacing_total_admissions>0),
  disposition TEXT NOT NULL CHECK(disposition IN ('DETAIL','FINAL')),
  next_stage_index INTEGER CHECK(next_stage_index IS NULL OR (next_stage_index=prior_stage_index+1 AND next_stage_index BETWEEN 2 AND 500)),
  next_item_id TEXT CHECK(next_item_id IS NULL OR (length(next_item_id) BETWEEN 6 AND 133 AND substr(next_item_id,1,5)='item_'
    AND substr(next_item_id,6) NOT GLOB '*[^A-Za-z0-9_-]*' AND next_item_id<>prior_item_id)),
  next_operation_token TEXT UNIQUE CHECK(next_operation_token IS NULL OR (length(next_operation_token)=36
    AND next_operation_token NOT IN (prior_operation_token,prior_lease_token,admission_token))),
  next_lease_token TEXT UNIQUE CHECK(next_lease_token IS NULL OR (length(next_lease_token)=36
    AND next_lease_token NOT IN (prior_operation_token,prior_lease_token,admission_token,next_operation_token))),
  next_lease_until TEXT CHECK(next_lease_until IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ',recorded_at,'+15 minutes') IS next_lease_until),
  pacing_limit INTEGER CHECK(pacing_limit IS NULL OR pacing_limit BETWEEN 52 AND 60),
  continuation_digest TEXT NOT NULL UNIQUE CHECK(length(continuation_digest)=64 AND continuation_digest NOT GLOB '*[^a-f0-9]*'),
  recorded_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',recorded_at) IS recorded_at),
  UNIQUE(round_id,prior_stage_index),
  UNIQUE(round_id,next_stage_index),
  CHECK((disposition='DETAIL' AND next_stage_index IS NOT NULL AND next_item_id IS NOT NULL AND next_operation_token IS NOT NULL
        AND next_lease_token IS NOT NULL AND next_lease_until IS NOT NULL AND pacing_limit IS NOT NULL)
    OR (disposition='FINAL' AND next_stage_index IS NULL AND next_item_id IS NULL AND next_operation_token IS NULL
        AND next_lease_token IS NULL AND next_lease_until IS NULL AND pacing_limit IS NULL))
) STRICT;

-- The provider independently loads 0112 current and 0111 positive. The
-- atomic handoff validates the same immutable receipts and live hold using
-- keyed D1 joins so Workerd need not expand the historical provider view.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_continuation_hold AS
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
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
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

-- Same proof-backed current READY as 0112. Its hold already joins the
-- settled positive proof, so do not expand the positive predecessor twice.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_continuation_scope AS
SELECT h.*,r.ready_digest AS prior_ready_digest,r.verified_at AS ready_verified_at,
  s.ready_status,s.ready_stamp,p.item_count,p.plan_json,
  CASE WHEN h.stage_index<p.item_count THEN 'DETAIL' ELSE 'FINAL' END AS disposition,
  CASE WHEN h.stage_index<p.item_count THEN h.stage_index+1 END AS next_stage_index,
  CASE WHEN h.stage_index<p.item_count THEN json_extract(p.plan_json,'$['||h.stage_index||']') END AS next_item_id
FROM serial_pilot_release_c_detail_continuation_hold h
JOIN serial_pilot_release_c_detail_plans p ON p.round_id=h.round_id AND p.plan_digest=h.plan_digest AND p.receipt_digest=h.receipt_digest
  AND h.stage_index BETWEEN 1 AND p.item_count AND json_extract(p.plan_json,'$['||(h.stage_index-1)||']')=h.first_item_id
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
  AND reader.mode='OBSERVE' AND reader.observer_attempt_token=s.attempt_token AND reader.grant_digest<>s.dispatch_grant_digest
  AND s.started_at<=reader.approved_at AND (s.dispatch_revoked_at<=reader.approved_at OR s.dispatch_expires_at<=reader.approved_at)
  AND reader.approved_at<=r.verified_at AND r.verified_at<reader.expires_at AND (reader.revoked_at IS NULL OR r.verified_at<=reader.revoked_at)
WHERE NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n
    WHERE n.prior_operation_token=h.operation_token OR (n.round_id=h.round_id AND n.prior_stage_index=h.stage_index))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=h.c_expense_id OR substr(q.entity_key,1,length(h.c_expense_id)+1)=h.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations q WHERE q.round_id=h.round_id AND q.operation_token<>h.operation_token);

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_continuation_authority AS
SELECT h.*,g.grant_digest AS continuation_grant_digest,g.worker_version AS continuation_worker,
  g.reader_digest AS continuation_reader,g.external_fence_digest AS continuation_fence
FROM serial_pilot_release_c_detail_continuation_scope h
JOIN serial_pilot_release_c_detail_continuation_grants g ON g.prior_operation_token=h.operation_token AND g.round_id=h.round_id
  AND g.prior_lease_token=h.lease_token AND g.prior_stage_index=h.stage_index AND g.prior_item_id=h.first_item_id
  AND g.prior_ready_digest=h.prior_ready_digest AND g.prior_proof_digest=h.detail_proof_digest
  AND g.receipt_digest=h.receipt_digest AND g.plan_digest=h.plan_digest AND h.ready_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_grants other WHERE other.prior_operation_token=g.prior_operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Mutations after the atomic insert rely on this immutable intent even once
-- the old live job/claim predicates stop matching.
CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_continuation_intents AS
SELECT n.*,b.spreadsheet_id,b.origin_notice_identity,c.c_job_id,c.c_expense_id,c.c_epoch_id,c.c_source_revision,c.c_source_digest,
  c.reserved_at,original.c_trace_id,paused.verified_at AS prior_pause_verified_at,attempt.pause_stamp AS prior_pause_stamp
FROM serial_pilot_release_c_detail_continuations n
JOIN serial_pilot_release_c_after_b_reservations c ON c.round_id=n.round_id
JOIN serial_pilot_release_c_after_b_grants original ON original.grant_digest=c.grant_digest AND original.c_job_id=c.c_job_id
JOIN serial_pilot_release_b_reservations b ON b.round_id=n.round_id
JOIN serial_pilot_release_c_detail_pause_results paused ON paused.operation_token=n.prior_operation_token
JOIN serial_pilot_release_c_detail_pause_attempts attempt ON attempt.operation_token=paused.operation_token AND attempt.attempt_token=paused.attempt_token;

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_continuation_receipts AS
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
WHERE (n.disposition='FINAL' OR EXISTS(SELECT 1 FROM stable_recovery_operations old JOIN stable_recovery_operations new
  ON new.epoch_id=old.epoch_id AND new.operation_token=n.next_operation_token AND new.admitted_at=n.recorded_at
    AND ((new.state='ADMITTED' AND new.verified_at IS NULL) OR (new.state='VERIFIED' AND new.verified_at>=n.recorded_at))
  WHERE old.epoch_id=n.c_epoch_id AND old.operation_token=n.prior_operation_token AND old.admitted_at=n.prior_admitted_at
    AND old.state='VERIFIED' AND old.verified_at=n.recorded_at));

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_final_cursors AS
SELECT n.*
FROM serial_pilot_release_c_detail_continuation_receipts n
JOIN serial_pilot_release_c_detail_plans p ON p.round_id=n.round_id AND p.plan_digest=n.plan_digest
  AND p.receipt_digest=n.receipt_digest AND p.item_count=n.prior_stage_index AND p.item_count>0
WHERE n.disposition='FINAL'
  AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_current h WHERE h.operation_token=n.prior_operation_token
    AND h.lease_token=n.prior_lease_token AND h.detail_ready_digest=n.prior_ready_digest
    AND h.detail_proof_digest=n.prior_proof_digest AND h.stage_index=n.prior_stage_index AND h.first_item_id=n.prior_item_id
    AND h.pacing_total_admissions=n.prior_pacing_total_admissions AND h.admitted_at=n.prior_admitted_at);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_continuation_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.prior_operation_token=NEW.prior_operation_token OR (g.round_id=NEW.round_id AND g.prior_stage_index=NEW.prior_stage_index))
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_integrity)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,lease_token,stage_index,first_item_id,prior_ready_digest,detail_proof_digest,receipt_digest,plan_digest,ready_verified_at
     FROM serial_pilot_release_c_detail_continuation_scope WHERE operation_token=NEW.prior_operation_token)
   SELECT 1 FROM live p WHERE p.round_id=NEW.round_id AND p.lease_token=NEW.prior_lease_token AND p.stage_index=NEW.prior_stage_index
     AND p.first_item_id=NEW.prior_item_id AND p.prior_ready_digest=NEW.prior_ready_digest AND p.detail_proof_digest=NEW.prior_proof_digest
     AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest AND p.ready_verified_at<=NEW.approved_at)
BEGIN SELECT RAISE(ABORT,'release C DETAIL continuation grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_continuation_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id
 OR OLD.prior_operation_token<>NEW.prior_operation_token OR OLD.prior_lease_token<>NEW.prior_lease_token
 OR OLD.prior_stage_index<>NEW.prior_stage_index OR OLD.prior_item_id<>NEW.prior_item_id
 OR OLD.prior_ready_digest<>NEW.prior_ready_digest OR OLD.prior_proof_digest<>NEW.prior_proof_digest
 OR OLD.receipt_digest<>NEW.receipt_digest OR OLD.plan_digest<>NEW.plan_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release C DETAIL continuation grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_continuation_grants
BEGIN SELECT RAISE(ABORT,'release C DETAIL continuation grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_guard
BEFORE INSERT ON serial_pilot_release_c_detail_continuations
WHEN NEW.recorded_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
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
BEGIN SELECT RAISE(ABORT,'release C DETAIL continuation unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_authority_guard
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
     AND (NEW.disposition='FINAL' OR unixepoch(NEW.recorded_at,'subsec')-unixepoch(p.admitted_at,'subsec')>=75))
BEGIN SELECT RAISE(ABORT,'release C DETAIL continuation unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_apply
AFTER INSERT ON serial_pilot_release_c_detail_continuations
WHEN NEW.disposition='DETAIL'
BEGIN
  UPDATE stable_sheet_pacing SET window_minute=CAST(unixepoch(NEW.recorded_at)/60 AS INTEGER),
    reserved_units=CASE WHEN window_minute=CAST(unixepoch(NEW.recorded_at)/60 AS INTEGER) THEN reserved_units+52 ELSE 52 END,
    last_admission_ms=CAST(round(unixepoch(NEW.recorded_at,'subsec')*1000) AS INTEGER),total_admissions=total_admissions+1
    FROM serial_pilot_release_c_detail_continuation_intents t WHERE t.admission_token=NEW.admission_token
      AND stable_sheet_pacing.spreadsheet_id=t.spreadsheet_id AND stable_sheet_pacing.total_admissions=NEW.prior_pacing_total_admissions
      AND stable_sheet_pacing.reserved_units=52 AND stable_sheet_pacing.window_minute=CAST(unixepoch(NEW.prior_admitted_at)/60 AS INTEGER)
      AND stable_sheet_pacing.last_admission_ms=CAST(round(unixepoch(NEW.prior_admitted_at,'subsec')*1000) AS INTEGER)
      AND CAST(round(unixepoch(NEW.recorded_at,'subsec')*1000) AS INTEGER)-stable_sheet_pacing.last_admission_ms>=75000
      AND (CASE WHEN stable_sheet_pacing.window_minute=CAST(unixepoch(NEW.recorded_at)/60 AS INTEGER)
        THEN stable_sheet_pacing.reserved_units ELSE 0 END)+52<=NEW.pacing_limit;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL continuation pacing unapplied') END;
  UPDATE sync_jobs SET attempt_count=NEW.next_stage_index+2,lease_token=NEW.next_lease_token,
    lease_until=NEW.next_lease_until,updated_at=NEW.recorded_at
    FROM serial_pilot_release_c_detail_continuation_intents t WHERE t.admission_token=NEW.admission_token
      AND sync_jobs.job_id=t.c_job_id AND sync_jobs.entity_type='EXPENSE' AND sync_jobs.entity_key=t.c_expense_id AND sync_jobs.entity_version=1
      AND sync_jobs.trace_id=t.c_trace_id AND sync_jobs.status='PROCESSING' AND sync_jobs.attempt_count=NEW.prior_stage_index+2
      AND sync_jobs.last_error IS NULL AND sync_jobs.next_attempt_at IS NULL AND sync_jobs.lease_token=NEW.prior_lease_token
      AND sync_jobs.lease_until=NEW.prior_lease_until AND sync_jobs.updated_at=NEW.prior_admitted_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL continuation lease unapplied') END;
  UPDATE stable_workbook_claims SET operation_token=NEW.next_operation_token,notice_stamp=NULL,notice_identity=NULL,updated_at=NEW.recorded_at
    FROM serial_pilot_release_c_detail_continuation_intents t WHERE t.admission_token=NEW.admission_token
      AND stable_workbook_claims.spreadsheet_id=t.spreadsheet_id AND stable_workbook_claims.operation_token=t.prior_operation_token
      AND stable_workbook_claims.state='HELD' AND stable_workbook_claims.phase='SERIAL_PILOT_ADOPTED' AND stable_workbook_claims.review_reason IS NULL
      AND stable_workbook_claims.notice_stamp=t.prior_pause_stamp AND stable_workbook_claims.notice_identity=t.origin_notice_identity
      AND stable_workbook_claims.created_at=t.reserved_at AND stable_workbook_claims.updated_at=t.prior_pause_verified_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL continuation claim unapplied') END;
  UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=NEW.recorded_at
    FROM serial_pilot_release_c_detail_continuation_intents t WHERE t.admission_token=NEW.admission_token
      AND stable_recovery_operations.epoch_id=t.c_epoch_id AND stable_recovery_operations.operation_token=t.prior_operation_token
      AND stable_recovery_operations.state='ADMITTED' AND stable_recovery_operations.admitted_at=t.prior_admitted_at
      AND stable_recovery_operations.verified_at IS NULL;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL continuation predecessor unapplied') END;
  INSERT INTO stable_recovery_operations(operation_token,epoch_id,state,admitted_at)
    SELECT next_operation_token,c_epoch_id,'ADMITTED',recorded_at FROM serial_pilot_release_c_detail_continuation_intents
    WHERE admission_token=NEW.admission_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'release C DETAIL continuation operation unapplied') END;
END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_continuations
BEGIN SELECT RAISE(ABORT,'release C DETAIL continuation retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_continuations
BEGIN SELECT RAISE(ABORT,'release C DETAIL continuation retained'); END;

-- A newly admitted ordinal has no provider authority in this increment.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents n WHERE n.disposition='DETAIL'
  AND (n.next_operation_token IN (OLD.operation_token,NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=n.next_operation_token AND c.rowid=NEW.rowid)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state='HELD' AND NEW.state=OLD.state
   AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=t.c_expense_id AND j.entity_version=1
       AND j.trace_id=t.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state='ADMITTED' AND o.admitted_at=t.prior_admitted_at AND o.verified_at IS NULL
     WHERE t.disposition='DETAIL' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.prior_operation_token=OLD.operation_token
       AND t.next_operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.prior_pause_verified_at=OLD.updated_at
       AND t.recorded_at=NEW.updated_at AND t.prior_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,'release C next DETAIL claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents n WHERE n.disposition='DETAIL'
  AND (NEW.operation_token=n.next_operation_token OR EXISTS(SELECT 1 FROM stable_workbook_claims c
    WHERE c.operation_token=n.next_operation_token AND (c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id))))
BEGIN SELECT RAISE(ABORT,'release C next DETAIL claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=OLD.operation_token)
BEGIN SELECT RAISE(ABORT,'release C next DETAIL claim fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,'release C next DETAIL provider fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release C next DETAIL provider fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release C next DETAIL provider fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release C next DETAIL provider fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_no_cancellation
BEFORE INSERT ON stable_expense_cancellation_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release C next DETAIL provider fenced'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_c_detail_continuation_no_notice
BEFORE INSERT ON continuous_notice_dispatches
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,'release C next DETAIL provider fenced'); END;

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
 AND NOT (NEW.rowid=OLD.rowid AND NEW.job_id=OLD.job_id AND OLD.entity_type='EXPENSE' AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_key=OLD.entity_key AND OLD.entity_version=1 AND NEW.entity_version=OLD.entity_version AND NEW.trace_id=OLD.trace_id
   AND OLD.status='PROCESSING' AND NEW.status=OLD.status AND OLD.last_error IS NULL AND NEW.last_error IS NULL
   AND OLD.next_attempt_at IS NULL AND NEW.next_attempt_at IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.prior_operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.updated_at=t.prior_pause_verified_at
       AND c.notice_stamp=t.prior_pause_stamp AND c.notice_identity=t.origin_notice_identity AND c.created_at=t.reserved_at
     JOIN stable_sheet_pacing s ON s.spreadsheet_id=t.spreadsheet_id AND s.total_admissions=t.prior_pacing_total_admissions+1
       AND s.last_admission_ms=CAST(round(unixepoch(t.recorded_at,'subsec')*1000) AS INTEGER) AND s.reserved_units=52
     WHERE t.disposition='DETAIL' AND t.c_job_id=OLD.job_id AND t.c_expense_id=OLD.entity_key AND t.c_trace_id=OLD.trace_id
       AND OLD.attempt_count=t.prior_stage_index+2 AND NEW.attempt_count=t.next_stage_index+2
       AND t.prior_lease_token=OLD.lease_token AND t.prior_lease_until=OLD.lease_until AND t.prior_admitted_at=OLD.updated_at
       AND t.next_lease_token=NEW.lease_token AND t.next_lease_until=NEW.lease_until AND t.recorded_at=NEW.updated_at))
BEGIN SELECT RAISE(ABORT,'RELEASE_B_QUEUE_FENCED'); END;

DROP TRIGGER IF EXISTS serial_pilot_release_c_detail_claim_update;
CREATE TRIGGER serial_pilot_release_c_detail_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN serial_pilot_release_c_detail_plans a ON a.operation_token=c.operation_token
  WHERE c.rowid IN (OLD.rowid,NEW.rowid) OR c.spreadsheet_id IN (OLD.spreadsheet_id,NEW.spreadsheet_id)
    OR c.operation_token IN (OLD.operation_token,NEW.operation_token))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state='HELD' AND NEW.state=OLD.state AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_positive p
     JOIN sync_jobs j ON j.job_id=p.c_job_id AND j.status='PROCESSING' AND j.attempt_count=3 AND j.lease_token=p.lease_token
       AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at AND j.last_error IS NULL AND j.next_attempt_at IS NULL
     JOIN stable_recovery_operations o ON o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
       AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
     WHERE p.spreadsheet_id=OLD.spreadsheet_id AND p.operation_token=OLD.operation_token AND p.stage_index=1
       AND p.reserved_at=OLD.created_at AND p.admitted_at=OLD.updated_at AND p.detail_pause_verified_at=NEW.updated_at
       AND p.detail_pause_stamp=NEW.notice_stamp AND p.origin_notice_identity=NEW.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state='HELD' AND NEW.state=OLD.state
   AND OLD.phase='SERIAL_PILOT_ADOPTED' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=t.c_expense_id AND j.entity_version=1
       AND j.trace_id=t.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state='ADMITTED' AND o.admitted_at=t.prior_admitted_at AND o.verified_at IS NULL
     WHERE t.disposition='DETAIL' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.prior_operation_token=OLD.operation_token
       AND t.next_operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.prior_pause_verified_at=OLD.updated_at
       AND t.recorded_at=NEW.updated_at AND t.prior_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,'release C DETAIL claim fenced'); END;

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
 AND NOT (NEW.rowid=OLD.rowid AND NEW.operation_token=OLD.operation_token AND NEW.epoch_id=OLD.epoch_id
   AND NEW.admitted_at=OLD.admitted_at AND OLD.state='ADMITTED' AND OLD.verified_at IS NULL AND NEW.state='VERIFIED'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.next_operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=t.recorded_at AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status='PROCESSING' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     WHERE t.disposition='DETAIL' AND t.prior_operation_token=OLD.operation_token AND t.c_epoch_id=OLD.epoch_id
       AND t.prior_admitted_at=OLD.admitted_at AND t.recorded_at=NEW.verified_at))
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
 AND NOT (NEW.state='ADMITTED' AND NEW.verified_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.rowid=NEW.rowid OR o.operation_token=NEW.operation_token
     OR (o.epoch_id=NEW.epoch_id AND o.state='ADMITTED'))
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.status='PROCESSING' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_workbook_claims c ON c.spreadsheet_id=t.spreadsheet_id AND c.operation_token=t.next_operation_token
       AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.updated_at=t.recorded_at AND c.review_reason IS NULL
       AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.created_at=t.reserved_at
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state='VERIFIED' AND o.admitted_at=t.prior_admitted_at AND o.verified_at=t.recorded_at
     WHERE t.disposition='DETAIL' AND t.c_epoch_id=NEW.epoch_id AND t.next_operation_token=NEW.operation_token AND t.recorded_at=NEW.admitted_at))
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
BEGIN SELECT RAISE(ABORT,''release C provider operation fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
  WHERE actual.type=e.kind AND actual.name=e.name AND actual.tbl_name=e.subject AND actual.sql=e.ddl));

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

DROP VIEW IF EXISTS serial_pilot_release_c_detail_admission_integrity;
CREATE VIEW serial_pilot_release_c_detail_admission_integrity AS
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
SELECT verified FROM serial_pilot_release_c_raw_ready_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema actual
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
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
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

CREATE VIEW IF NOT EXISTS serial_pilot_release_c_detail_continuation_integrity AS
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
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id)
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
BEGIN SELECT RAISE(ABORT,''release C next DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuations n WHERE n.next_operation_token=NEW.operation_token)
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
