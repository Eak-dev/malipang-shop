-- #348: 0123 carried the old blanket PARKED rejection into the recurring
-- ledger and READY holds. Accept only the same immutable 0121 bridge and
-- 0122 execution origin used to start C. Never recreate an operation or
-- projection. These four views retain all other 0123 predicates and exact
-- schema checks, including the previously admitted and verified prefix.


DROP VIEW IF EXISTS serial_pilot_release_c_detail_recurring_ledger_scope;
CREATE VIEW serial_pilot_release_c_detail_recurring_ledger_scope AS
WITH retired_prefix AS MATERIALIZED (SELECT round_id,spreadsheet_id,plan_digest,root_continuation_digest,c_source_digest,stage_index,operation_token,ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid FROM serial_pilot_release_c_detail_recurring_continuation_prefix),
held_pause AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_pause_attached)
SELECT p.*,d.prepare_token AS current_prepare_token,d.grant_digest AS current_prepare_grant
FROM held_pause p
LEFT JOIN serial_pilot_release_c_detail_recurring_ledger_prepared_rows d ON d.operation_token=p.operation_token
  AND d.round_id=p.round_id AND d.spreadsheet_id=p.spreadsheet_id AND d.c_expense_id=p.c_expense_id
  AND d.c_source_digest=p.c_source_digest AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
  AND d.lease_token=p.lease_token AND d.stage_index=p.stage_index AND d.item_id=p.item_id AND d.ledger_state='IN_FLIGHT'
WHERE (EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
    AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
   AND (SELECT count(*) FROM retired_prefix f JOIN stable_recovery_operations o ON o.operation_token=f.operation_token
    AND o.epoch_id=p.c_epoch_id AND o.state='VERIFIED' AND o.verified_at IS NOT NULL
    WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1)=p.stage_index-1
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.operation_token)
    AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.operation_token=o.operation_token))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origins sealed
      JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=sealed.round_id
        AND reserved.c_job_id=sealed.c_job_id AND reserved.c_expense_id=p.c_expense_id
        AND reserved.c_claim_token=q.c_claim_token AND reserved.c_epoch_id=q.c_epoch_id
        AND reserved.c_source_revision=p.c_source_revision AND reserved.c_source_digest=p.c_source_digest
      JOIN serial_pilot_release_c_after_b_adoptions adopted ON adopted.round_id=reserved.round_id
        AND adopted.grant_digest=reserved.grant_digest AND adopted.c_job_id=reserved.c_job_id
        AND adopted.c_claim_token=reserved.c_claim_token AND adopted.c_epoch_id=reserved.c_epoch_id
        AND adopted.park_bridge_digest=reserved.park_bridge_digest AND adopted.adoption_digest=reserved.receipt_digest
      JOIN serial_pilot_release_c_park_bridges bridge ON bridge.round_id=reserved.round_id
        AND bridge.receipt_digest=adopted.park_bridge_digest AND bridge.grant_digest=adopted.grant_digest
      WHERE sealed.round_id=q.round_id AND sealed.c_job_id=q.c_job_id AND q.c_job_id=p.c_job_id
        AND q.c_claim_token=p.c_claim_token AND q.c_epoch_id=p.c_epoch_id AND q.c_expense_id=p.c_expense_id
        AND json_extract(sealed.lineage,'$.park_bridge_digest')=bridge.receipt_digest
        AND json_extract(sealed.lineage,'$.c_claim_token')=p.c_claim_token
        AND json_extract(sealed.lineage,'$.c_epoch_id')=p.c_epoch_id
        AND json_extract(sealed.lineage,'$.c_source_digest')=p.c_source_digest
        AND json_extract(sealed.lineage,'$.spreadsheet_id')=p.spreadsheet_id))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status='PROCESSING' AND q.job_id<>p.c_job_id)
    OR (q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND q.rowid<>p.ledger_journal_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_journal_rowid=q.rowid) AND q.rowid<>COALESCE(d.ledger_journal_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_evidence_rowid=q.rowid) AND q.rowid<>COALESCE(d.ledger_evidence_rowid,-1) AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM'
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_marker_rowid=q.rowid) AND q.rowid<>COALESCE(d.ledger_marker_rowid,-1)
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=p.spreadsheet_id AND i.entity_type='EXPENSE'
    AND i.entity_id=p.c_expense_id||'|'||p.item_id AND i.projection='DETAIL')
  AND (d.prepare_token IS NOT NULL OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations x
    WHERE x.operation_token=p.operation_token));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_recurring_ready_hold;
CREATE VIEW serial_pilot_release_c_detail_recurring_ready_hold AS
WITH retired_prefix AS MATERIALIZED (SELECT round_id,spreadsheet_id,plan_digest,root_continuation_digest,c_source_digest,stage_index,operation_token,ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid FROM serial_pilot_release_c_detail_recurring_continuation_prefix),
proof AS MATERIALIZED (
  SELECT round_id,spreadsheet_id,c_job_id,c_expense_id,c_trace_id,c_epoch_id,c_source_revision,c_source_digest,posting_month,
    incident_fingerprint,receipt_digest,plan_digest,plan_json,item_count,continuation_digest,operation_token,lease_token,lease_until,
    stage_index,item_id,admitted_at,pacing_total_admissions,notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,
    raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,origin_notice_identity,notice_style_digest,reserved_at,
    raw_proof_digest,raw_operation_token,c_claim_token,prior_operation_token,prior_lease_token,prior_stage_index,prior_item_id,prior_proof_digest,
    detail_pause_digest,detail_pause_stamp,detail_pause_verified_at,detail_preimage_digest,detail_proof_digest,detail_proof_verified_at,
    ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid,ledger_request_digest
  FROM serial_pilot_release_c_detail_recurring_ledger_positive
)
SELECT p.*,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW') THEN 'พร้อมแก้ไข • มีรายการรอตรวจ' ELSE 'พร้อมแก้ไข' END AS next_ready_status,
  CASE WHEN p.stage_index=p.item_count THEN 'FINAL' ELSE 'DETAIL' END AS next_stage,
  CASE WHEN p.stage_index<p.item_count THEN p.stage_index+1 END AS next_stage_index,
  CASE WHEN p.stage_index<p.item_count THEN json_extract(p.plan_json,'$['||p.stage_index||']') END AS next_item_id
FROM proof p
JOIN serial_pilot_release_c_detail_recurring_continuation_prefix d ON d.round_id=p.round_id AND d.root_continuation_digest=p.continuation_digest
  AND d.receipt_digest=p.receipt_digest AND d.plan_digest=p.plan_digest AND d.operation_token=p.prior_operation_token
  AND d.lease_token=p.prior_lease_token AND d.proof_digest=p.prior_proof_digest AND d.stage_index=p.prior_stage_index
  AND d.item_id=p.prior_item_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.c_expense_id=p.c_expense_id AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
WHERE p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state='OPEN' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
    AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL AND c.notice_stamp=p.detail_pause_stamp
    AND c.notice_identity=p.origin_notice_identity AND c.created_at=p.reserved_at AND c.updated_at=p.detail_pause_verified_at)
  AND EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state='ARMED' AND e.target_type='EXPENSE' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status='PROCESSING' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER))
  AND (EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status='CONFIRMED'
    AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state='ACTIVE')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state='ACTIVE'
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
   AND (SELECT count(*) FROM retired_prefix f JOIN stable_recovery_operations o ON o.operation_token=f.operation_token
    AND o.epoch_id=p.c_epoch_id AND o.state='VERIFIED' AND o.verified_at IS NOT NULL
    WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1)=p.stage_index-1
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.operation_token)
    AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.operation_token=o.operation_token))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origins sealed
      JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=sealed.round_id
        AND reserved.c_job_id=sealed.c_job_id AND reserved.c_expense_id=p.c_expense_id
        AND reserved.c_claim_token=q.c_claim_token AND reserved.c_epoch_id=q.c_epoch_id
        AND reserved.c_source_revision=p.c_source_revision AND reserved.c_source_digest=p.c_source_digest
      JOIN serial_pilot_release_c_after_b_adoptions adopted ON adopted.round_id=reserved.round_id
        AND adopted.grant_digest=reserved.grant_digest AND adopted.c_job_id=reserved.c_job_id
        AND adopted.c_claim_token=reserved.c_claim_token AND adopted.c_epoch_id=reserved.c_epoch_id
        AND adopted.park_bridge_digest=reserved.park_bridge_digest AND adopted.adoption_digest=reserved.receipt_digest
      JOIN serial_pilot_release_c_park_bridges bridge ON bridge.round_id=reserved.round_id
        AND bridge.receipt_digest=adopted.park_bridge_digest AND bridge.grant_digest=adopted.grant_digest
      WHERE sealed.round_id=q.round_id AND sealed.c_job_id=q.c_job_id AND q.c_job_id=p.c_job_id
        AND q.c_claim_token=p.c_claim_token AND q.c_epoch_id=p.c_epoch_id AND q.c_expense_id=p.c_expense_id
        AND json_extract(sealed.lineage,'$.park_bridge_digest')=bridge.receipt_digest
        AND json_extract(sealed.lineage,'$.c_claim_token')=p.c_claim_token
        AND json_extract(sealed.lineage,'$.c_epoch_id')=p.c_epoch_id
        AND json_extract(sealed.lineage,'$.c_source_digest')=p.c_source_digest
        AND json_extract(sealed.lineage,'$.spreadsheet_id')=p.spreadsheet_id))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status='PROCESSING' AND q.job_id<>p.c_job_id)
    OR (q.entity_type='EXPENSE' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||p.c_expense_id||':1','EXPENSE:'||p.c_expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type='EXPENSE' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
    AND q.rowid<>p.ledger_journal_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_journal_rowid=q.rowid) AND q.rowid<>d.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type='EXPENSE' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state='VERIFIED' AND
      ((q.projection='DAILY' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection='EXPENSE_RAW' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_evidence_rowid=q.rowid) AND q.rowid<>d.ledger_evidence_rowid AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection='EXPENSE_RAW' AND q.operation_kind='CONFIRM'
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_marker_rowid=q.rowid) AND q.rowid<>d.ledger_marker_rowid
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type='EXPENSE'
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||'|')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN ('IN_FLIGHT','REVIEW')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN ('VIEWS','DAILY_J','REPORTS') AND q.state='VERIFIED')=3);

DROP VIEW IF EXISTS serial_pilot_release_c_detail_recurring_ledger_integrity;
CREATE VIEW serial_pilot_release_c_detail_recurring_ledger_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('view','serial_pilot_release_c_detail_recurring_ledger_authority','serial_pilot_release_c_detail_recurring_ledger_authority',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ledger_authority AS
WITH held AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_ledger_scope)
SELECT p.*,g.grant_digest AS ledger_grant_digest,g.worker_version AS ledger_worker,g.actor_digest AS ledger_actor,
  g.external_fence_digest AS ledger_fence,g.mode,g.observer_dispatch_token
FROM held p
JOIN serial_pilot_release_c_detail_recurring_ledger_grants g ON g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest
  AND g.continuation_digest=p.continuation_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest AND g.operation_token=p.operation_token
  AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.item_id
  AND p.detail_pause_verified_at<=g.approved_at AND g.expires_at<=p.lease_until
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND ((g.mode=''DISPATCH'' AND (p.current_prepare_grant IS NULL OR p.current_prepare_grant=g.grant_digest))
    OR (g.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_spends s
      JOIN serial_pilot_release_c_detail_recurring_ledger_preparations d ON d.operation_token=s.operation_token
        AND d.prepare_token=s.prepare_token AND d.request_digest=s.request_digest AND d.prepared_at<=s.started_at
      JOIN serial_pilot_release_c_detail_recurring_ledger_grants w ON w.grant_digest=d.grant_digest AND w.mode=''DISPATCH''
        AND s.started_at<w.expires_at AND (w.revoked_at IS NULL OR s.started_at<=w.revoked_at)
      WHERE s.operation_token=g.operation_token AND s.prepare_token=p.current_prepare_token AND s.dispatch_token=g.observer_dispatch_token
        AND s.started_at<=g.approved_at AND (w.revoked_at<=g.approved_at OR w.expires_at<=g.approved_at))))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_grant_guard','serial_pilot_release_c_detail_recurring_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ledger_grants
WHEN NEW.approved_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') OR NEW.revoked_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>NEW.approved_at)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,receipt_digest,plan_digest,continuation_digest,detail_pause_digest,lease_token,stage_index,item_id,lease_until,
       detail_pause_verified_at,current_prepare_token
     FROM serial_pilot_release_c_detail_recurring_ledger_scope WHERE operation_token=NEW.operation_token
   )
   SELECT 1 FROM live p WHERE p.round_id=NEW.round_id AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest
     AND p.continuation_digest=NEW.continuation_digest AND p.detail_pause_digest=NEW.pause_digest AND p.lease_token=NEW.lease_token
     AND p.stage_index=NEW.stage_index AND p.item_id=NEW.item_id AND p.detail_pause_verified_at<=NEW.approved_at AND NEW.expires_at<=p.lease_until
     AND ((NEW.mode=''DISPATCH'' AND p.current_prepare_token IS NULL)
       OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_spends s
         JOIN serial_pilot_release_c_detail_recurring_ledger_preparations d ON d.operation_token=s.operation_token
           AND d.prepare_token=s.prepare_token AND d.request_digest=s.request_digest AND d.prepared_at<=s.started_at
         JOIN serial_pilot_release_c_detail_recurring_ledger_grants w ON w.grant_digest=d.grant_digest AND w.mode=''DISPATCH''
           AND s.started_at<w.expires_at AND (w.revoked_at IS NULL OR s.started_at<=w.revoked_at)
         WHERE s.operation_token=NEW.operation_token AND s.prepare_token=p.current_prepare_token AND s.dispatch_token=NEW.observer_dispatch_token
           AND s.started_at<=NEW.approved_at AND (w.revoked_at<=NEW.approved_at OR w.expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_grant_no_delete','serial_pilot_release_c_detail_recurring_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ledger_grants
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_grant_schema_guard','serial_pilot_release_c_detail_recurring_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_grant_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ledger_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger schema unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_grant_update','serial_pilot_release_c_detail_recurring_ledger_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ledger_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.receipt_digest<>NEW.receipt_digest
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.operation_token<>NEW.operation_token
 OR OLD.lease_token<>NEW.lease_token OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id OR OLD.worker_version<>NEW.worker_version
 OR OLD.actor_digest<>NEW.actor_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_dispatch_token IS NOT NEW.observer_dispatch_token OR OLD.continuation_digest<>NEW.continuation_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger grant retained''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ledger_grants','serial_pilot_release_c_detail_recurring_ledger_grants',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ledger_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_pause_results(pause_digest),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_pause_results(operation_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36),
  continuation_digest TEXT NOT NULL CHECK(length(continuation_digest)=64 AND continuation_digest NOT GLOB ''*[^a-f0-9]*''),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  actor_digest TEXT NOT NULL CHECK(length(actor_digest)=64 AND actor_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_dispatch_token TEXT CHECK((mode=''DISPATCH'' AND observer_dispatch_token IS NULL) OR
    (mode=''OBSERVE'' AND observer_dispatch_token IS NOT NULL AND length(observer_dispatch_token)=36)),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_ledger_positive','serial_pilot_release_c_detail_recurring_ledger_positive',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ledger_positive AS
SELECT p.*,g.grant_digest AS detail_proof_grant_digest,g.external_fence_digest AS detail_proof_fence,
  g.worker_version AS detail_proof_worker,g.actor_digest AS detail_proof_actor,
  r.preimage_digest AS detail_preimage_digest,r.proof_digest AS detail_proof_digest,r.verified_at AS detail_proof_verified_at
FROM serial_pilot_release_c_detail_recurring_ledger_proofs r
JOIN serial_pilot_release_c_detail_recurring_ledger_spent p ON p.operation_token=r.operation_token AND p.ledger_prepare_token=r.prepare_token
  AND p.ledger_dispatch_token=r.dispatch_token AND p.ledger_request_digest=r.request_digest
  AND p.ledger_journal_rowid=r.journal_rowid AND p.ledger_state=''VERIFIED'' AND p.ledger_journal_updated_at=r.verified_at
JOIN serial_pilot_release_c_detail_recurring_ledger_grants g ON g.grant_digest=r.grant_digest AND g.mode=''OBSERVE''
  AND g.operation_token=p.operation_token AND g.round_id=p.round_id AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest
  AND g.continuation_digest=p.continuation_digest AND g.pause_digest=p.detail_pause_digest AND g.lease_token=p.lease_token
  AND g.stage_index=p.stage_index AND g.item_id=p.item_id AND g.observer_dispatch_token=r.dispatch_token
  AND p.ledger_started_at<=g.approved_at AND (p.ledger_grant_revoked_at<=g.approved_at OR p.ledger_grant_expires_at<=g.approved_at)
  AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=''EXPENSE''
  AND i.entity_id=p.ledger_entity_id AND i.projection=''DETAIL'' AND i.sheet_id=p.detail_sheet_id AND i.sheet_name=p.detail_sheet_name
  AND i.source_version=1 AND i.source_digest=p.c_source_digest AND i.preimage_width=26 AND i.preimage_digest=r.preimage_digest
  AND i.created_at=r.verified_at'),
 ('table','serial_pilot_release_c_detail_recurring_ledger_preparations','serial_pilot_release_c_detail_recurring_ledger_preparations',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ledger_preparations (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_pause_results(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ledger_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE CHECK(length(prepare_token)=36),
  spreadsheet_id TEXT NOT NULL CHECK(length(spreadsheet_id)>0),
  c_expense_id TEXT NOT NULL CHECK(length(c_expense_id)>0),
  c_source_digest TEXT NOT NULL CHECK(length(c_source_digest)=64 AND c_source_digest NOT GLOB ''*[^a-f0-9]*''),
  detail_sheet_id INTEGER NOT NULL CHECK(detail_sheet_id>=0),
  detail_sheet_name TEXT NOT NULL CHECK(length(detail_sheet_name)>0),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  entity_id TEXT GENERATED ALWAYS AS(c_expense_id||''|''||item_id) STORED,
  nonce TEXT NOT NULL UNIQUE CHECK(length(nonce)=32 AND nonce NOT GLOB ''*[^a-f0-9]*''),
  reservation_marker TEXT NOT NULL CHECK(length(reservation_marker) BETWEEN 43 AND 52),
  marker TEXT NOT NULL UNIQUE CHECK(marker=''LWC_''||nonce),
  target_row INTEGER NOT NULL CHECK(target_row BETWEEN 2 AND 5000),
  before_rows INTEGER NOT NULL CHECK(before_rows BETWEEN 2 AND 5000),
  write_mode TEXT NOT NULL CHECK((write_mode=''REPLACE'' AND target_row<=before_rows
      AND substr(reservation_marker,1,length(''MPL1_EMPTY_''||target_row||''_''))=''MPL1_EMPTY_''||target_row||''_''
      AND length(reservation_marker)=length(''MPL1_EMPTY_''||target_row||''_'')+32
      AND substr(reservation_marker,-32) NOT GLOB ''*[^a-f0-9]*'')
    OR (write_mode=''APPEND'' AND target_row=before_rows+1 AND reservation_marker=''MPL1_APPEND_''||nonce)),
  before_digest TEXT NOT NULL CHECK(length(before_digest)=64 AND before_digest NOT GLOB ''*[^a-f0-9]*''),
  grid_digest TEXT NOT NULL CHECK(length(grid_digest)=64 AND grid_digest NOT GLOB ''*[^a-f0-9]*''),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB ''*[^a-f0-9]*''),
  request_body TEXT NOT NULL CHECK(length(request_body)<=120000 AND json_valid(request_body) AND json_type(request_body,''$.requests'') IS ''array''
    AND json_array_length(request_body,''$.requests'')=1),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at),
  UNIQUE(round_id,stage_index)
) STRICT'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_prepare_apply','serial_pilot_release_c_detail_recurring_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_prepare_apply
AFTER INSERT ON serial_pilot_release_c_detail_recurring_ledger_preparations
BEGIN
  INSERT INTO atomic_daily_marker_reservations(spreadsheet_id,sheet_id,marker,entity_id,source_version,operation_token,created_at)
    VALUES(NEW.spreadsheet_id,NEW.detail_sheet_id,NEW.reservation_marker,NEW.entity_id,1,NEW.operation_token,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C recurring DETAIL marker unapplied'') END;
  INSERT INTO stable_projection_writes(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,operation_token,state,updated_at)
    VALUES(NEW.spreadsheet_id,''EXPENSE'',NEW.entity_id,''DETAIL'',NEW.detail_sheet_id,NEW.detail_sheet_name,1,
      NEW.c_source_digest,NEW.operation_token,''IN_FLIGHT'',NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C recurring DETAIL journal unapplied'') END;
  INSERT INTO continuous_ledger_write_evidence(spreadsheet_id,entity_id,projection,operation_kind,sheet_id,sheet_name,
    source_version,operation_token,marker,target_row,before_rows,write_mode,before_digest,payload_digest,created_at)
    VALUES(NEW.spreadsheet_id,NEW.entity_id,''DETAIL'',''CONFIRM'',NEW.detail_sheet_id,NEW.detail_sheet_name,1,NEW.operation_token,
      NEW.marker,NEW.target_row,NEW.before_rows,NEW.write_mode,NEW.before_digest,NEW.payload_digest,NEW.prepared_at);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C recurring DETAIL evidence unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_prepare_guard','serial_pilot_release_c_detail_recurring_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_prepare_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ledger_preparations
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d WHERE d.rowid=NEW.rowid OR d.operation_token=NEW.operation_token
   OR d.round_id=NEW.round_id AND d.stage_index=NEW.stage_index OR d.grant_digest=NEW.grant_digest
   OR d.prepare_token=NEW.prepare_token OR d.nonce=NEW.nonce OR d.marker=NEW.marker)

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT round_id,ledger_grant_digest,current_prepare_token,spreadsheet_id,c_expense_id,c_source_digest,
       lease_token,stage_index,item_id,detail_sheet_id,detail_sheet_name FROM serial_pilot_release_c_detail_recurring_ledger_authority
       WHERE operation_token=NEW.operation_token AND mode=''DISPATCH''
   )
   SELECT 1 FROM live p CROSS JOIN (SELECT CASE WHEN NEW.write_mode=''REPLACE'' THEN json_extract(NEW.request_body,''$.requests[0].findReplace.replacement'')
     ELSE json_extract(NEW.request_body,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'') END AS payload) body
   WHERE (p.round_id=NEW.round_id AND p.ledger_grant_digest=NEW.grant_digest AND p.current_prepare_token IS NULL
     AND NEW.spreadsheet_id=p.spreadsheet_id AND NEW.c_expense_id=p.c_expense_id AND NEW.c_source_digest=p.c_source_digest
     AND NEW.lease_token=p.lease_token AND NEW.stage_index=p.stage_index AND NEW.item_id=p.item_id
     AND NEW.detail_sheet_id=p.detail_sheet_id AND NEW.detail_sheet_name=p.detail_sheet_name)
     AND (typeof(body.payload)=''text'' AND substr(body.payload,-37)=''␟''||NEW.marker
       AND substr(body.payload,1,length(''MPL1␟DETAIL␟''||p.c_expense_id||''␟''||p.item_id||''␟1␟CONFIRMED␟␟␟s:''||p.item_id||''␟s:''||p.c_expense_id||''␟''))
         =''MPL1␟DETAIL␟''||p.c_expense_id||''␟''||p.item_id||''␟1␟CONFIRMED␟␟␟s:''||p.item_id||''␟s:''||p.c_expense_id||''␟'')
     AND ((NEW.write_mode=''REPLACE'' AND NEW.request_body=json_object(''requests'',json_array(
       json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.detail_sheet_id,''startRowIndex'',NEW.target_row-1,
         ''endRowIndex'',NEW.target_row,''startColumnIndex'',25,''endColumnIndex'',26),''find'',NEW.reservation_marker,''replacement'',body.payload,
         ''matchCase'',json(''true''),''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
       OR (NEW.write_mode=''APPEND'' AND NEW.request_body=json_set(''{"requests":[{"appendCells":{"sheetId":0,"rows":[{"values":[{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,9),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,10),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,11),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,12),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,13),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,14),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,15),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,16),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,16),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,17),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,18),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,19),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,20),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,21),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),2)=\"n:\",VALUE(MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,22),3,9999)),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,23),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,24),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,26),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,26),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,27),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,27),3,9999),\"\"),\"\"),\"\")"}},{"userEnteredValue":{"formulaValue":"=IF(LEFT(INDEX($Z:$Z,ROW()),5)=\"MPL1␟\",IFERROR(IF(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,6)=\"CANCELLED\",INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,8),IF(LEFT(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,28),2)=\"s:\",MID(INDEX(SPLIT(INDEX($Z:$Z,ROW()),\"␟\",FALSE,FALSE),1,28),3,9999),\"\")),\"\"),\"\")"}},{},{},{},{},{},{"userEnteredValue":{"stringValue":""}}]}],"fields":"userEnteredValue"}}]}'',
         ''$.requests[0].appendCells.sheetId'',p.detail_sheet_id,''$.requests[0].appendCells.rows[0].values[25].userEnteredValue.stringValue'',body.payload))))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger preparation unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_prepare_no_delete','serial_pilot_release_c_detail_recurring_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_prepare_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_prepare_no_update','serial_pilot_release_c_detail_recurring_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_prepare_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ledger_preparations
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_prepare_schema_guard','serial_pilot_release_c_detail_recurring_ledger_preparations',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_prepare_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ledger_preparations
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger schema unverified''); END'),
 ('view','serial_pilot_release_c_detail_recurring_ledger_prepared_rows','serial_pilot_release_c_detail_recurring_ledger_prepared_rows',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ledger_prepared_rows AS
SELECT d.*,m.rowid AS ledger_marker_rowid,j.rowid AS ledger_journal_rowid,e.rowid AS ledger_evidence_rowid,
  j.state AS ledger_state,j.updated_at AS ledger_journal_updated_at
FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
  AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
  AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
  AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
  AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token
  AND ((j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at) OR (j.state=''VERIFIED'' AND j.updated_at>=d.prepared_at))
JOIN continuous_ledger_write_evidence e ON e.spreadsheet_id=d.spreadsheet_id AND e.entity_id=d.entity_id
  AND e.projection=''DETAIL'' AND e.operation_kind=''CONFIRM'' AND e.sheet_id=d.detail_sheet_id AND e.sheet_name=d.detail_sheet_name
  AND e.source_version=1 AND e.operation_token=d.operation_token AND e.marker=d.marker AND e.target_row=d.target_row
  AND e.before_rows=d.before_rows AND e.write_mode=d.write_mode AND e.before_digest=d.before_digest
  AND e.payload_digest=d.payload_digest AND e.created_at=d.prepared_at'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_proof_apply','serial_pilot_release_c_detail_recurring_ledger_proofs',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_proof_apply
AFTER INSERT ON serial_pilot_release_c_detail_recurring_ledger_proofs
BEGIN
  UPDATE stable_projection_writes SET state=''VERIFIED'',updated_at=NEW.verified_at
    FROM serial_pilot_release_c_detail_recurring_ledger_preparations d WHERE d.operation_token=NEW.operation_token AND d.prepare_token=NEW.prepare_token
      AND stable_projection_writes.rowid=NEW.journal_rowid AND stable_projection_writes.spreadsheet_id=d.spreadsheet_id
      AND stable_projection_writes.entity_type=''EXPENSE'' AND stable_projection_writes.entity_id=d.entity_id
      AND stable_projection_writes.projection=''DETAIL'' AND stable_projection_writes.sheet_id=d.detail_sheet_id
      AND stable_projection_writes.sheet_name=d.detail_sheet_name AND stable_projection_writes.source_version=1
      AND stable_projection_writes.source_digest=d.c_source_digest AND stable_projection_writes.operation_token=d.operation_token
      AND stable_projection_writes.state=''IN_FLIGHT'' AND stable_projection_writes.updated_at=d.prepared_at;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C recurring DETAIL journal proof unapplied'') END;
  INSERT INTO stable_expense_projection_preimages(spreadsheet_id,entity_type,entity_id,projection,sheet_id,sheet_name,source_version,
    source_digest,preimage_width,preimage_digest,created_at)
    SELECT d.spreadsheet_id,''EXPENSE'',d.entity_id,''DETAIL'',d.detail_sheet_id,d.detail_sheet_name,1,d.c_source_digest,26,
      NEW.preimage_digest,NEW.verified_at FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
      WHERE d.operation_token=NEW.operation_token AND d.prepare_token=NEW.prepare_token;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,''release C recurring DETAIL preimage proof unapplied'') END;
END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_proof_guard','serial_pilot_release_c_detail_recurring_ledger_proofs',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_proof_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ledger_proofs
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_proofs r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR r.grant_digest=NEW.grant_digest OR r.prepare_token=NEW.prepare_token OR r.dispatch_token=NEW.dispatch_token
   OR r.journal_rowid=NEW.journal_rowid OR r.proof_digest=NEW.proof_digest)
 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT operation_token,ledger_grant_digest,current_prepare_token,observer_dispatch_token
     FROM serial_pilot_release_c_detail_recurring_ledger_authority WHERE operation_token=NEW.operation_token AND mode=''OBSERVE''
   )
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_recurring_ledger_prepared_rows d ON d.operation_token=p.operation_token
     AND d.prepare_token=p.current_prepare_token AND d.request_digest=NEW.request_digest AND d.ledger_state=''IN_FLIGHT''
     AND d.ledger_journal_rowid=NEW.journal_rowid
   JOIN serial_pilot_release_c_detail_recurring_ledger_spends s ON s.operation_token=p.operation_token AND s.prepare_token=d.prepare_token
     AND s.request_digest=d.request_digest AND s.dispatch_token=p.observer_dispatch_token
   WHERE p.ledger_grant_digest=NEW.grant_digest AND d.prepare_token=NEW.prepare_token AND s.dispatch_token=NEW.dispatch_token)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL proof unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_proof_no_delete','serial_pilot_release_c_detail_recurring_ledger_proofs',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_proof_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ledger_proofs
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL proof immutable''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_proof_no_update','serial_pilot_release_c_detail_recurring_ledger_proofs',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_proof_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ledger_proofs
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL proof immutable''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_proof_preimage_fence','stable_expense_projection_preimages',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_proof_preimage_fence
BEFORE INSERT ON stable_expense_projection_preimages
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
  WHERE (NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL'')
    OR EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.rowid=NEW.rowid AND i.spreadsheet_id=d.spreadsheet_id
      AND i.entity_type=''EXPENSE'' AND i.entity_id=d.entity_id AND i.projection=''DETAIL''))
 AND (EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.rowid=NEW.rowid OR
     (i.spreadsheet_id=NEW.spreadsheet_id AND i.entity_type=NEW.entity_type AND i.entity_id=NEW.entity_id AND i.projection=NEW.projection))
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_proofs r
   JOIN serial_pilot_release_c_detail_recurring_ledger_preparations d ON d.operation_token=r.operation_token AND d.prepare_token=r.prepare_token
   JOIN stable_projection_writes j ON j.rowid=r.journal_rowid AND j.operation_token=d.operation_token AND j.state=''VERIFIED'' AND j.updated_at=r.verified_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest
     AND NEW.preimage_width=26 AND NEW.preimage_digest=r.preimage_digest AND NEW.created_at=r.verified_at))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL preimage fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_proof_schema_guard','serial_pilot_release_c_detail_recurring_ledger_proofs',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_proof_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ledger_proofs
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger schema unverified''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ledger_proofs','serial_pilot_release_c_detail_recurring_ledger_proofs',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ledger_proofs (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ledger_spends(operation_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ledger_grants(grant_digest),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ledger_spends(dispatch_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  journal_rowid INTEGER NOT NULL UNIQUE CHECK(journal_rowid>0),
  preimage_digest TEXT NOT NULL CHECK(length(preimage_digest)=64 AND preimage_digest NOT GLOB ''*[^a-f0-9]*''),
  proof_digest TEXT NOT NULL UNIQUE CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_ledger_retained','serial_pilot_release_c_detail_recurring_ledger_retained',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ledger_retained AS
SELECT
  p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,
  p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.incident_fingerprint,p.posting_month,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,
  p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,
  p.reserved_at,p.ready_digest,p.raw_operation_token,p.raw_lease_token,p.raw_proof_digest,
  p.receipt_digest,p.plan_digest,p.plan_json,p.item_count,p.first_item_id,
  p.grant_digest,p.detail_fence,p.admission_token,p.first_operation_token,p.first_lease_token,
  p.c_claim_token,p.operation_token,p.lease_token,p.lease_until,p.stage_index,
  p.item_id,p.admitted_at,p.pacing_total_admissions,p.continuation_digest,p.prior_ready_digest,
  p.prior_proof_digest,p.prior_pause_digest,p.prior_operation_token,p.prior_lease_token,p.prior_stage_index,
  p.prior_item_id,p.base_ready_status,p.base_ready_stamp,p.prior_detail_preimage_digest,p.detail_pause_digest,
  p.detail_pause_verified_at,p.detail_pause_attempt_token,p.detail_pause_dispatch_token,p.detail_pause_stamp,p.detail_pause_request_body,
  p.detail_pause_request_digest,p.detail_pause_dispatch_grant_digest,p.detail_pause_dispatch_fence,p.detail_pause_observer_grant_digest,p.detail_pause_observer_fence,
  d.entity_id AS ledger_entity_id,d.grant_digest AS ledger_grant_digest,g.external_fence_digest AS ledger_fence,
  g.expires_at AS ledger_grant_expires_at,g.revoked_at AS ledger_grant_revoked_at,g.worker_version AS ledger_dispatch_worker,
  d.prepare_token AS ledger_prepare_token,d.nonce AS ledger_nonce,d.reservation_marker AS ledger_reservation_marker,
  d.marker AS ledger_marker,d.target_row AS ledger_target_row,d.before_rows AS ledger_before_rows,d.write_mode AS ledger_write_mode,
  d.before_digest AS ledger_before_digest,d.grid_digest,d.payload_digest AS ledger_payload_digest,d.request_body,
  d.request_digest AS ledger_request_digest,d.prepared_at AS ledger_prepared_at,d.ledger_state,d.ledger_journal_updated_at,
  d.ledger_marker_rowid,d.ledger_journal_rowid,d.ledger_evidence_rowid
FROM serial_pilot_release_c_detail_recurring_pause_positive p
JOIN serial_pilot_release_c_detail_recurring_ledger_prepared_rows d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name AND d.lease_token=p.lease_token
  AND d.stage_index=p.stage_index AND d.item_id=p.item_id
JOIN serial_pilot_release_c_detail_recurring_ledger_grants g ON g.grant_digest=d.grant_digest AND g.round_id=p.round_id
  AND g.mode=''DISPATCH'' AND g.continuation_digest=p.continuation_digest AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest
  AND g.operation_token=p.operation_token AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.item_id
  AND p.detail_pause_verified_at<=g.approved_at AND g.approved_at<=d.prepared_at AND d.prepared_at<g.expires_at AND g.expires_at<=p.lease_until
  AND (g.revoked_at IS NULL OR d.prepared_at<=g.revoked_at)'),
 ('view','serial_pilot_release_c_detail_recurring_ledger_scope','serial_pilot_release_c_detail_recurring_ledger_scope',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ledger_scope AS
WITH retired_prefix AS MATERIALIZED (SELECT round_id,spreadsheet_id,plan_digest,root_continuation_digest,c_source_digest,stage_index,operation_token,ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid FROM serial_pilot_release_c_detail_recurring_continuation_prefix),
held_pause AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_pause_attached)
SELECT p.*,d.prepare_token AS current_prepare_token,d.grant_digest AS current_prepare_grant
FROM held_pause p
LEFT JOIN serial_pilot_release_c_detail_recurring_ledger_prepared_rows d ON d.operation_token=p.operation_token
  AND d.round_id=p.round_id AND d.spreadsheet_id=p.spreadsheet_id AND d.c_expense_id=p.c_expense_id
  AND d.c_source_digest=p.c_source_digest AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
  AND d.lease_token=p.lease_token AND d.stage_index=p.stage_index AND d.item_id=p.item_id AND d.ledger_state=''IN_FLIGHT''
WHERE (EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
   AND (SELECT count(*) FROM retired_prefix f JOIN stable_recovery_operations o ON o.operation_token=f.operation_token
    AND o.epoch_id=p.c_epoch_id AND o.state=''VERIFIED'' AND o.verified_at IS NOT NULL
    WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1)=p.stage_index-1
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.operation_token)
    AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.operation_token=o.operation_token))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origins sealed
      JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=sealed.round_id
        AND reserved.c_job_id=sealed.c_job_id AND reserved.c_expense_id=p.c_expense_id
        AND reserved.c_claim_token=q.c_claim_token AND reserved.c_epoch_id=q.c_epoch_id
        AND reserved.c_source_revision=p.c_source_revision AND reserved.c_source_digest=p.c_source_digest
      JOIN serial_pilot_release_c_after_b_adoptions adopted ON adopted.round_id=reserved.round_id
        AND adopted.grant_digest=reserved.grant_digest AND adopted.c_job_id=reserved.c_job_id
        AND adopted.c_claim_token=reserved.c_claim_token AND adopted.c_epoch_id=reserved.c_epoch_id
        AND adopted.park_bridge_digest=reserved.park_bridge_digest AND adopted.adoption_digest=reserved.receipt_digest
      JOIN serial_pilot_release_c_park_bridges bridge ON bridge.round_id=reserved.round_id
        AND bridge.receipt_digest=adopted.park_bridge_digest AND bridge.grant_digest=adopted.grant_digest
      WHERE sealed.round_id=q.round_id AND sealed.c_job_id=q.c_job_id AND q.c_job_id=p.c_job_id
        AND q.c_claim_token=p.c_claim_token AND q.c_epoch_id=p.c_epoch_id AND q.c_expense_id=p.c_expense_id
        AND json_extract(sealed.lineage,''$.park_bridge_digest'')=bridge.receipt_digest
        AND json_extract(sealed.lineage,''$.c_claim_token'')=p.c_claim_token
        AND json_extract(sealed.lineage,''$.c_epoch_id'')=p.c_epoch_id
        AND json_extract(sealed.lineage,''$.c_source_digest'')=p.c_source_digest
        AND json_extract(sealed.lineage,''$.spreadsheet_id'')=p.spreadsheet_id))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_journal_rowid=q.rowid) AND q.rowid<>COALESCE(d.ledger_journal_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_evidence_rowid=q.rowid) AND q.rowid<>COALESCE(d.ledger_evidence_rowid,-1) AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM''
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_marker_rowid=q.rowid) AND q.rowid<>COALESCE(d.ledger_marker_rowid,-1)
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=''EXPENSE''
    AND i.entity_id=p.c_expense_id||''|''||p.item_id AND i.projection=''DETAIL'')
  AND (d.prepare_token IS NOT NULL OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations x
    WHERE x.operation_token=p.operation_token))'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_spend_guard','serial_pilot_release_c_detail_recurring_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ledger_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.prepare_token IN(NEW.prepare_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.prepare_token,NEW.dispatch_token))

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (
     SELECT operation_token,ledger_grant_digest FROM serial_pilot_release_c_detail_recurring_ledger_authority WHERE operation_token=NEW.operation_token AND mode=''DISPATCH''
   )
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_recurring_ledger_prepared_rows d
     ON d.operation_token=p.operation_token AND d.grant_digest=p.ledger_grant_digest
   WHERE d.prepare_token=NEW.prepare_token AND d.request_digest=NEW.request_digest AND d.ledger_state=''IN_FLIGHT''
     AND d.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger spend unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_spend_no_delete','serial_pilot_release_c_detail_recurring_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_spend_no_update','serial_pilot_release_c_detail_recurring_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ledger_spends
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ledger_spend_schema_guard','serial_pilot_release_c_detail_recurring_ledger_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ledger_spend_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ledger_spends
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL ledger schema unverified''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ledger_spends','serial_pilot_release_c_detail_recurring_ledger_spends',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ledger_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ledger_preparations(operation_token),
  prepare_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ledger_preparations(prepare_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>prepare_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_ledger_spent','serial_pilot_release_c_detail_recurring_ledger_spent',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ledger_spent AS
SELECT p.*,s.dispatch_token AS ledger_dispatch_token,s.started_at AS ledger_started_at
FROM serial_pilot_release_c_detail_recurring_ledger_retained p
JOIN serial_pilot_release_c_detail_recurring_ledger_spends s ON s.operation_token=p.operation_token AND s.prepare_token=p.ledger_prepare_token
  AND s.request_digest=p.ledger_request_digest AND p.ledger_prepared_at<=s.started_at
WHERE s.started_at<p.ledger_grant_expires_at AND (p.ledger_grant_revoked_at IS NULL OR s.started_at<=p.ledger_grant_revoked_at)'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.rowid=NEW.rowid AND x.operation_token=n.next_operation_token))
 AND (EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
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
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider projection fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations x WHERE x.rowid=NEW.rowid AND x.operation_token=n.next_operation_token))
 AND (EXISTS(SELECT 1 FROM atomic_daily_marker_reservations x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.detail_sheet_id AND NEW.marker=d.reservation_marker
     AND NEW.entity_id=d.entity_id AND NEW.source_version=1 AND NEW.operation_token=d.operation_token
     AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_ledger_marker_insert_fence','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_detail_ledger_marker_insert_fence
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN (EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_plans plan WHERE plan.operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations old WHERE old.rowid=NEW.rowid AND old.operation_token=plan.operation_token))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations origin
   WHERE substr(NEW.entity_id,1,length(origin.c_expense_id)+1)=origin.c_expense_id||''|'')
 )
 AND (EXISTS(SELECT 1 FROM atomic_daily_marker_reservations old WHERE old.rowid=NEW.rowid OR old.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_preparations d
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.detail_sheet_id AND NEW.marker=d.reservation_marker
     AND NEW.entity_id=d.entity_id AND NEW.source_version=1 AND NEW.operation_token=d.operation_token
     AND NEW.created_at=d.prepared_at) AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.detail_sheet_id AND NEW.marker=d.reservation_marker
     AND NEW.entity_id=d.entity_id AND NEW.source_version=1 AND NEW.operation_token=d.operation_token
     AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C DETAIL ledger marker fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.rowid=NEW.rowid AND x.operation_token=n.next_operation_token))
 AND (EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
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
 AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at)
BEGIN SELECT RAISE(ABORT,''release C provider evidence fenced''); END'),
 ('trigger','serial_pilot_release_c_daily_projection_update','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_daily_projection_update
BEFORE UPDATE ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_reservations a
  WHERE a.c_claim_token IN (OLD.operation_token,NEW.operation_token)
    OR (OLD.entity_type=''EXPENSE'' AND (OLD.entity_id=a.c_expense_id OR substr(OLD.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|''))
    OR (NEW.entity_type=''EXPENSE'' AND (NEW.entity_id=a.c_expense_id OR substr(NEW.entity_id,1,length(a.c_expense_id)+1)=a.c_expense_id||''|'')))
 AND NOT (NEW.rowid=OLD.rowid AND OLD.entity_type=''EXPENSE'' AND OLD.projection=''DAILY'' AND OLD.source_version=1
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proofs q
     JOIN serial_pilot_release_c_daily_dispatches s ON s.round_id=q.round_id AND s.dispatch_token=q.dispatch_token AND s.request_digest=q.request_digest
     JOIN serial_pilot_release_c_daily_preparations d ON d.round_id=s.round_id AND d.prepare_token=s.prepare_token
       AND d.request_digest=s.request_digest AND d.prepared_at=OLD.updated_at AND d.c_source_digest=OLD.source_digest
     JOIN serial_pilot_release_c_after_b_reservations a ON a.round_id=d.round_id AND a.c_claim_token=d.c_claim_token
     JOIN serial_pilot_release_b_reservations b ON b.round_id=a.round_id AND b.spreadsheet_id=OLD.spreadsheet_id
       AND b.daily_sheet_id=OLD.sheet_id
     WHERE q.journal_rowid=OLD.rowid AND q.verified_at=NEW.updated_at
       AND a.c_expense_id=OLD.entity_id AND a.c_claim_token=OLD.operation_token
       AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=OLD.spreadsheet_id
         AND i.entity_type=OLD.entity_type AND i.entity_id=OLD.entity_id AND i.projection=OLD.projection)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proofs r
     JOIN serial_pilot_release_c_raw_ledger_preparations d ON d.round_id=r.round_id AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_raw_ledger_spends s ON s.round_id=r.round_id AND s.prepare_token=r.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.c_expense_id AND OLD.projection=''EXPENSE_RAW'' AND OLD.sheet_id=d.raw_sheet_id AND OLD.sheet_name=d.raw_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.raw_operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_proofs r
     JOIN serial_pilot_release_c_detail_ledger_preparations d ON d.operation_token=r.operation_token AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_detail_ledger_spends s ON s.operation_token=d.operation_token AND s.prepare_token=d.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.entity_id AND OLD.projection=''DETAIL'' AND OLD.sheet_id=d.detail_sheet_id AND OLD.sheet_name=d.detail_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.entity_type=OLD.entity_type
   AND NEW.entity_id=OLD.entity_id AND NEW.projection=OLD.projection AND NEW.sheet_id=OLD.sheet_id AND NEW.sheet_name=OLD.sheet_name
   AND NEW.source_version=OLD.source_version AND NEW.source_digest=OLD.source_digest AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''IN_FLIGHT'' AND NEW.state=''VERIFIED''
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_proofs r
     JOIN serial_pilot_release_c_detail_recurring_ledger_preparations d ON d.operation_token=r.operation_token AND d.prepare_token=r.prepare_token
     JOIN serial_pilot_release_c_detail_recurring_ledger_spends s ON s.operation_token=d.operation_token AND s.prepare_token=d.prepare_token
       AND s.dispatch_token=r.dispatch_token AND s.request_digest=r.request_digest
     WHERE r.journal_rowid=OLD.rowid AND d.spreadsheet_id=OLD.spreadsheet_id AND OLD.entity_type=''EXPENSE''
       AND OLD.entity_id=d.entity_id AND OLD.projection=''DETAIL'' AND OLD.sheet_id=d.detail_sheet_id AND OLD.sheet_name=d.detail_sheet_name
       AND OLD.source_version=1 AND OLD.source_digest=d.c_source_digest AND OLD.operation_token=d.operation_token
       AND OLD.updated_at=d.prepared_at AND NEW.updated_at=r.verified_at))
BEGIN SELECT RAISE(ABORT,''release C projection journal fenced''); END')
)
SELECT verified FROM serial_pilot_release_c_detail_recurring_pause_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema a
  WHERE a.type=e.kind AND a.name=e.name AND a.tbl_name=e.subject AND a.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_recurring_ready_integrity;
CREATE VIEW serial_pilot_release_c_detail_recurring_ready_integrity AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('trigger','serial_pilot_release_c_detail_recurring_ready_attempt_guard','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_attempt_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_attempts
WHEN NEW.prepared_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_attempts a WHERE a.rowid=NEW.rowid OR a.operation_token=NEW.operation_token
   OR a.grant_digest=NEW.grant_digest OR a.attempt_token=NEW.attempt_token)

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status,detail_pause_stamp,notice_sheet_id
     FROM serial_pilot_release_c_detail_recurring_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p WHERE p.ready_grant_digest=NEW.grant_digest AND p.mode=''DISPATCH'' AND NEW.ready_status=p.next_ready_status
   AND NEW.ready_stamp>p.detail_pause_stamp AND unixepoch(NEW.prepared_at)-unixepoch(NEW.ready_stamp,''-7 hours'') BETWEEN 0 AND 5
   AND NEW.request_body=json_object(''requests'',json_array(
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',1,''endColumnIndex'',2),''find'',''พักแก้ไฟล์'',''replacement'',NEW.ready_status,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))),
     json_object(''findReplace'',json_object(''range'',json_object(''sheetId'',p.notice_sheet_id,''startRowIndex'',0,''endRowIndex'',1,
       ''startColumnIndex'',2,''endColumnIndex'',3),''find'',p.detail_pause_stamp,''replacement'',NEW.ready_stamp,''matchCase'',json(''true''),
       ''matchEntireCell'',json(''true''),''searchByRegex'',json(''false''),''includeFormulas'',json(''false''))))))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY attempt unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_attempt_no_delete','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_attempt_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_attempt_no_update','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_attempt_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_attempts
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_attempt_schema_guard','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_attempt_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_attempts
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY schema unverified''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ready_attempts','serial_pilot_release_c_detail_recurring_ready_attempts',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ready_attempts (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(operation_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_grants(grant_digest),
  attempt_token TEXT NOT NULL UNIQUE CHECK(length(attempt_token)=36),
  ready_status TEXT NOT NULL CHECK(ready_status IN (''พร้อมแก้ไข'',''พร้อมแก้ไข • มีรายการรอตรวจ'')),
  ready_stamp TEXT NOT NULL CHECK(strftime(''%Y-%m-%d %H:%M:%S'',ready_stamp) IS ready_stamp),
  request_body TEXT NOT NULL CHECK(json_valid(request_body) AND length(request_body)<=3000),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  prepared_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prepared_at) IS prepared_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_ready_authority','serial_pilot_release_c_detail_recurring_ready_authority',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_authority AS
WITH held AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_ready_hold)
SELECT p.*,g.grant_digest AS ready_grant_digest,g.worker_version AS ready_worker,g.reader_digest AS ready_reader,
  g.external_fence_digest AS ready_fence,g.mode,g.observer_attempt_token
FROM held p
JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.lease_token=p.lease_token AND g.stage_index=p.stage_index AND g.item_id=p.item_id
  AND g.continuation_digest=p.continuation_digest AND g.receipt_digest=p.receipt_digest AND g.plan_digest=p.plan_digest AND g.pause_digest=p.detail_pause_digest
  AND g.proof_digest=p.detail_proof_digest AND p.detail_proof_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'') AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at<=p.lease_until
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_results r WHERE r.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_grants other WHERE other.operation_token=g.operation_token
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_c_detail_recurring_ready_current','serial_pilot_release_c_detail_recurring_ready_current',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_current AS
SELECT p.*
FROM serial_pilot_release_c_detail_recurring_ready_positive p
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_hold h WHERE h.operation_token=p.operation_token
  AND h.lease_token=p.lease_token AND h.detail_proof_digest=p.detail_proof_digest AND h.detail_pause_stamp=p.detail_pause_stamp
  AND h.ledger_journal_rowid=p.ledger_journal_rowid AND h.next_ready_status=p.detail_ready_status
  AND h.next_stage=p.next_stage AND h.next_stage_index IS p.next_stage_index AND h.next_item_id IS p.next_item_id
  AND h.admitted_at=p.admitted_at AND h.pacing_total_admissions=p.pacing_total_admissions)'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_grant_guard','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_grant_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR (g.operation_token=NEW.operation_token AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_ready_hold WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p WHERE p.round_id=NEW.round_id AND p.lease_token=NEW.lease_token AND p.stage_index=NEW.stage_index
     AND p.item_id=NEW.item_id AND p.receipt_digest=NEW.receipt_digest AND p.plan_digest=NEW.plan_digest
     AND p.continuation_digest=NEW.continuation_digest AND NEW.expires_at<=p.lease_until AND p.detail_pause_digest=NEW.pause_digest AND p.detail_proof_digest=NEW.proof_digest AND p.detail_proof_verified_at<=NEW.approved_at
     AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_results WHERE operation_token=p.operation_token)
     AND ((NEW.mode=''DISPATCH'' AND NEW.expires_at<=p.lease_until
         AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_attempts WHERE operation_token=p.operation_token))
       OR (NEW.mode=''OBSERVE'' AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_spent s
         WHERE s.operation_token=p.operation_token AND s.attempt_token=NEW.observer_attempt_token
           AND s.started_at<=NEW.approved_at AND (s.dispatch_revoked_at<=NEW.approved_at OR s.dispatch_expires_at<=NEW.approved_at)))))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY grant unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_grant_no_delete','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_grant_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_grants
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY grant retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_grant_schema_guard','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_grant_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_grants
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY schema unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_grant_update','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_grant_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.round_id<>NEW.round_id OR OLD.proof_digest<>NEW.proof_digest
 OR OLD.lease_token<>NEW.lease_token OR OLD.stage_index<>NEW.stage_index OR OLD.item_id<>NEW.item_id
 OR OLD.continuation_digest<>NEW.continuation_digest OR OLD.receipt_digest<>NEW.receipt_digest OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest
 OR OLD.operation_token<>NEW.operation_token OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest OR OLD.mode<>NEW.mode
 OR OLD.observer_attempt_token IS NOT NEW.observer_attempt_token OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at
 OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY grant retained''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ready_grants','serial_pilot_release_c_detail_recurring_ready_grants',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ready_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(operation_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 6 AND 133 AND substr(item_id,1,5)=''item_'' AND substr(item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  continuation_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_continuations(continuation_digest),
  pause_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_pause_results(pause_digest),
  proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(proof_digest),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  mode TEXT NOT NULL CHECK(mode IN (''DISPATCH'',''OBSERVE'')),
  observer_attempt_token TEXT REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(attempt_token),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  CHECK((mode=''OBSERVE'')=(observer_attempt_token IS NOT NULL))
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_ready_hold','serial_pilot_release_c_detail_recurring_ready_hold',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_hold AS
WITH retired_prefix AS MATERIALIZED (SELECT round_id,spreadsheet_id,plan_digest,root_continuation_digest,c_source_digest,stage_index,operation_token,ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid FROM serial_pilot_release_c_detail_recurring_continuation_prefix),
proof AS MATERIALIZED (
  SELECT round_id,spreadsheet_id,c_job_id,c_expense_id,c_trace_id,c_epoch_id,c_source_revision,c_source_digest,posting_month,
    incident_fingerprint,receipt_digest,plan_digest,plan_json,item_count,continuation_digest,operation_token,lease_token,lease_until,
    stage_index,item_id,admitted_at,pacing_total_admissions,notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,
    raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,origin_notice_identity,notice_style_digest,reserved_at,
    raw_proof_digest,raw_operation_token,c_claim_token,prior_operation_token,prior_lease_token,prior_stage_index,prior_item_id,prior_proof_digest,
    detail_pause_digest,detail_pause_stamp,detail_pause_verified_at,detail_preimage_digest,detail_proof_digest,detail_proof_verified_at,
    ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid,ledger_request_digest
  FROM serial_pilot_release_c_detail_recurring_ledger_positive
)
SELECT p.*,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'') THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status,
  CASE WHEN p.stage_index=p.item_count THEN ''FINAL'' ELSE ''DETAIL'' END AS next_stage,
  CASE WHEN p.stage_index<p.item_count THEN p.stage_index+1 END AS next_stage_index,
  CASE WHEN p.stage_index<p.item_count THEN json_extract(p.plan_json,''$[''||p.stage_index||'']'') END AS next_item_id
FROM proof p
JOIN serial_pilot_release_c_detail_recurring_continuation_prefix d ON d.round_id=p.round_id AND d.root_continuation_digest=p.continuation_digest
  AND d.receipt_digest=p.receipt_digest AND d.plan_digest=p.plan_digest AND d.operation_token=p.prior_operation_token
  AND d.lease_token=p.prior_lease_token AND d.proof_digest=p.prior_proof_digest AND d.stage_index=p.prior_stage_index
  AND d.item_id=p.prior_item_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.c_expense_id=p.c_expense_id AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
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
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  AND (EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
   AND (SELECT count(*) FROM retired_prefix f JOIN stable_recovery_operations o ON o.operation_token=f.operation_token
    AND o.epoch_id=p.c_epoch_id AND o.state=''VERIFIED'' AND o.verified_at IS NOT NULL
    WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1)=p.stage_index-1
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.operation_token)
    AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.operation_token=o.operation_token))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origins sealed
      JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=sealed.round_id
        AND reserved.c_job_id=sealed.c_job_id AND reserved.c_expense_id=p.c_expense_id
        AND reserved.c_claim_token=q.c_claim_token AND reserved.c_epoch_id=q.c_epoch_id
        AND reserved.c_source_revision=p.c_source_revision AND reserved.c_source_digest=p.c_source_digest
      JOIN serial_pilot_release_c_after_b_adoptions adopted ON adopted.round_id=reserved.round_id
        AND adopted.grant_digest=reserved.grant_digest AND adopted.c_job_id=reserved.c_job_id
        AND adopted.c_claim_token=reserved.c_claim_token AND adopted.c_epoch_id=reserved.c_epoch_id
        AND adopted.park_bridge_digest=reserved.park_bridge_digest AND adopted.adoption_digest=reserved.receipt_digest
      JOIN serial_pilot_release_c_park_bridges bridge ON bridge.round_id=reserved.round_id
        AND bridge.receipt_digest=adopted.park_bridge_digest AND bridge.grant_digest=adopted.grant_digest
      WHERE sealed.round_id=q.round_id AND sealed.c_job_id=q.c_job_id AND q.c_job_id=p.c_job_id
        AND q.c_claim_token=p.c_claim_token AND q.c_epoch_id=p.c_epoch_id AND q.c_expense_id=p.c_expense_id
        AND json_extract(sealed.lineage,''$.park_bridge_digest'')=bridge.receipt_digest
        AND json_extract(sealed.lineage,''$.c_claim_token'')=p.c_claim_token
        AND json_extract(sealed.lineage,''$.c_epoch_id'')=p.c_epoch_id
        AND json_extract(sealed.lineage,''$.c_source_digest'')=p.c_source_digest
        AND json_extract(sealed.lineage,''$.spreadsheet_id'')=p.spreadsheet_id))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_journal_rowid=q.rowid) AND q.rowid<>d.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_evidence_rowid=q.rowid) AND q.rowid<>d.ledger_evidence_rowid AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM''
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_marker_rowid=q.rowid) AND q.rowid<>d.ledger_marker_rowid
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_detail_recurring_ready_positive','serial_pilot_release_c_detail_recurring_ready_positive',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_positive AS
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.receipt_digest,p.plan_digest,p.continuation_digest,p.detail_pause_digest,p.detail_pause_stamp,p.detail_proof_digest,p.detail_preimage_digest,
  p.operation_token,p.lease_token,p.stage_index,p.item_id,p.admitted_at,p.pacing_total_admissions,p.notice_sheet_id,
  p.origin_notice_identity,p.notice_style_digest,p.c_expense_id,p.item_count,
  p.detail_sheet_id,p.detail_sheet_name,p.ledger_journal_rowid,p.ledger_marker_rowid,p.ledger_evidence_rowid,p.ledger_entity_id,
  p.ledger_request_digest,p.ledger_target_row,p.ledger_marker,r.next_stage,r.next_stage_index,r.next_item_id,
  r.ready_digest AS detail_ready_digest,r.verified_at AS detail_ready_verified_at,
  s.attempt_token AS detail_ready_attempt_token,s.dispatch_token AS detail_ready_dispatch_token,s.ready_status AS detail_ready_status,
  s.ready_stamp AS detail_ready_stamp,s.request_body AS detail_ready_request_body,s.request_digest AS detail_ready_request_digest,
  s.dispatch_grant_digest AS detail_ready_dispatch_grant_digest,s.dispatch_fence AS detail_ready_dispatch_fence,
  s.dispatch_worker AS detail_ready_dispatch_worker,s.dispatch_reader AS detail_ready_dispatch_reader,
  g.grant_digest AS detail_ready_observer_grant_digest,g.external_fence_digest AS detail_ready_observer_fence,
  g.worker_version AS detail_ready_observer_worker,g.reader_digest AS detail_ready_observer_reader
FROM serial_pilot_release_c_detail_recurring_ready_results r
JOIN serial_pilot_release_c_detail_recurring_ready_spent s ON s.operation_token=r.operation_token AND s.attempt_token=r.attempt_token
  AND s.dispatch_token=r.dispatch_token AND s.started_at<=r.verified_at
JOIN serial_pilot_release_c_detail_recurring_ledger_positive p ON p.operation_token=s.operation_token AND p.round_id=s.round_id
  AND p.lease_token=s.lease_token AND p.stage_index=s.stage_index AND p.item_id=s.item_id
  AND p.continuation_digest=s.continuation_digest AND p.receipt_digest=s.receipt_digest AND p.plan_digest=s.plan_digest AND p.detail_pause_digest=s.pause_digest
  AND r.stage_index=p.stage_index AND p.detail_proof_digest=s.proof_digest AND p.detail_proof_verified_at<=s.prepared_at AND s.dispatch_expires_at<=p.lease_until
JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.grant_digest=r.observation_grant_digest AND g.operation_token=s.operation_token
  AND g.round_id=s.round_id AND g.lease_token=s.lease_token AND g.stage_index=s.stage_index AND g.item_id=s.item_id
  AND g.continuation_digest=s.continuation_digest AND g.receipt_digest=s.receipt_digest AND g.plan_digest=s.plan_digest AND g.pause_digest=s.pause_digest AND g.proof_digest=s.proof_digest
  AND g.mode=''OBSERVE'' AND g.observer_attempt_token=s.attempt_token AND g.grant_digest<>s.dispatch_grant_digest
  AND s.started_at<=g.approved_at AND (s.dispatch_revoked_at<=g.approved_at OR s.dispatch_expires_at<=g.approved_at)
  AND g.expires_at<=p.lease_until AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
WHERE (p.stage_index=p.item_count AND r.next_stage=''FINAL'' AND r.next_stage_index IS NULL AND r.next_item_id IS NULL)
  OR (p.stage_index<p.item_count AND r.next_stage=''DETAIL'' AND r.next_stage_index=p.stage_index+1
    AND r.next_item_id=json_extract(p.plan_json,''$[''||p.stage_index||'']''))'),
 ('view','serial_pilot_release_c_detail_recurring_ready_projection_receipts','serial_pilot_release_c_detail_recurring_ready_projection_receipts',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_projection_receipts AS
SELECT round_id,spreadsheet_id,c_job_id,c_expense_id,c_epoch_id,c_source_revision,c_source_digest,receipt_digest,plan_digest,
  continuation_digest,operation_token,lease_token,stage_index,item_id,detail_sheet_id,detail_sheet_name,
  ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid,ledger_entity_id,ledger_request_digest,ledger_target_row,ledger_marker,
  detail_preimage_digest,detail_proof_digest,detail_pause_digest,detail_ready_digest,detail_ready_status,detail_ready_stamp,
  detail_ready_verified_at,next_stage,next_stage_index,next_item_id
FROM serial_pilot_release_c_detail_recurring_ready_positive'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_result_guard','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_result_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_results
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_results r WHERE r.rowid=NEW.rowid OR r.operation_token=NEW.operation_token
   OR r.attempt_token=NEW.attempt_token OR r.dispatch_token=NEW.dispatch_token OR r.observation_grant_digest=NEW.observation_grant_digest
   OR r.ready_digest=NEW.ready_digest)

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status,observer_attempt_token,
     detail_proof_digest,detail_proof_verified_at,stage_index,next_stage,next_stage_index,next_item_id FROM serial_pilot_release_c_detail_recurring_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_recurring_ready_spent s ON s.operation_token=p.operation_token
     AND s.attempt_token=p.observer_attempt_token AND s.proof_digest=p.detail_proof_digest AND s.ready_status=p.next_ready_status
     AND s.prepared_at>=p.detail_proof_verified_at
   WHERE p.mode=''OBSERVE'' AND p.ready_grant_digest=NEW.observation_grant_digest AND s.attempt_token=NEW.attempt_token
     AND s.dispatch_token=NEW.dispatch_token AND s.started_at<=NEW.verified_at AND p.stage_index=NEW.stage_index
     AND p.next_stage=NEW.next_stage AND p.next_stage_index IS NEW.next_stage_index AND p.next_item_id IS NEW.next_item_id
     AND (s.dispatch_revoked_at<=NEW.verified_at OR s.dispatch_expires_at<=NEW.verified_at))
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY result unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_result_no_delete','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_result_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_results
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_result_no_update','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_result_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_results
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_result_schema_guard','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_result_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_results
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY schema unverified''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ready_results','serial_pilot_release_c_detail_recurring_ready_results',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ready_results (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ready_spends(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_spends(dispatch_token),
  observation_grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_grants(grant_digest),
  ready_digest TEXT NOT NULL UNIQUE CHECK(length(ready_digest)=64 AND ready_digest NOT GLOB ''*[^a-f0-9]*''),
  stage_index INTEGER NOT NULL CHECK(stage_index BETWEEN 2 AND 500),
  next_stage TEXT NOT NULL CHECK(next_stage IN (''DETAIL'',''FINAL'')),
  next_stage_index INTEGER CHECK(next_stage_index IS NULL OR (next_stage_index=stage_index+1 AND next_stage_index<=500)),
  next_item_id TEXT CHECK(next_item_id IS NULL OR (length(next_item_id) BETWEEN 6 AND 133 AND substr(next_item_id,1,5)=''item_''
    AND substr(next_item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*'')),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at),
  CHECK((next_stage=''FINAL'' AND next_stage_index IS NULL AND next_item_id IS NULL)
     OR (next_stage=''DETAIL'' AND next_stage_index IS NOT NULL AND next_item_id IS NOT NULL))
) STRICT'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_spend_guard','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_spend_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_spends
WHEN NEW.started_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_spends s WHERE s.rowid=NEW.rowid OR s.operation_token=NEW.operation_token
   OR s.attempt_token IN(NEW.attempt_token,NEW.dispatch_token) OR s.dispatch_token IN(NEW.attempt_token,NEW.dispatch_token))

 OR NOT EXISTS(
   WITH live AS MATERIALIZED (SELECT operation_token,ready_grant_digest,mode,next_ready_status
     FROM serial_pilot_release_c_detail_recurring_ready_authority WHERE operation_token=NEW.operation_token)
   SELECT 1 FROM live p JOIN serial_pilot_release_c_detail_recurring_ready_attempts a ON a.operation_token=p.operation_token AND a.grant_digest=p.ready_grant_digest
     AND a.ready_status=p.next_ready_status
   WHERE p.mode=''DISPATCH'' AND a.attempt_token=NEW.attempt_token
     AND a.request_digest=NEW.request_digest AND a.prepared_at<=NEW.started_at)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY spend unverified''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_spend_no_delete','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_spend_no_delete
BEFORE DELETE ON serial_pilot_release_c_detail_recurring_ready_spends
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_spend_no_update','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_spend_no_update
BEFORE UPDATE ON serial_pilot_release_c_detail_recurring_ready_spends
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY evidence retained''); END'),
 ('trigger','serial_pilot_release_c_detail_recurring_ready_spend_schema_guard','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TRIGGER serial_pilot_release_c_detail_recurring_ready_spend_schema_guard
BEFORE INSERT ON serial_pilot_release_c_detail_recurring_ready_spends
WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_integrity)
BEGIN SELECT RAISE(ABORT,''release C recurring DETAIL READY schema unverified''); END'),
 ('table','serial_pilot_release_c_detail_recurring_ready_spends','serial_pilot_release_c_detail_recurring_ready_spends',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_ready_spends (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(operation_token),
  attempt_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_attempts(attempt_token),
  dispatch_token TEXT NOT NULL UNIQUE CHECK(length(dispatch_token)=36 AND dispatch_token<>attempt_token),
  request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB ''*[^a-f0-9]*''),
  started_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',started_at) IS started_at)
) STRICT'),
 ('view','serial_pilot_release_c_detail_recurring_ready_spent','serial_pilot_release_c_detail_recurring_ready_spent',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_spent AS
SELECT t.operation_token,t.attempt_token,t.ready_status,t.ready_stamp,t.request_body,t.request_digest,t.prepared_at,
  s.dispatch_token,s.started_at,g.grant_digest AS dispatch_grant_digest,g.external_fence_digest AS dispatch_fence,
  g.worker_version AS dispatch_worker,g.reader_digest AS dispatch_reader,g.round_id,g.lease_token,g.stage_index,g.item_id,
  g.receipt_digest,g.plan_digest,g.continuation_digest,g.pause_digest,g.proof_digest,g.revoked_at AS dispatch_revoked_at,g.expires_at AS dispatch_expires_at
FROM serial_pilot_release_c_detail_recurring_ready_attempts t
JOIN serial_pilot_release_c_detail_recurring_ready_spends s ON s.operation_token=t.operation_token AND s.attempt_token=t.attempt_token
  AND s.request_digest=t.request_digest AND s.started_at>=t.prepared_at
JOIN serial_pilot_release_c_detail_recurring_ready_grants g ON g.grant_digest=t.grant_digest AND g.operation_token=t.operation_token
  AND g.mode=''DISPATCH'' AND g.approved_at<=t.prepared_at AND s.started_at<g.expires_at
  AND (g.revoked_at IS NULL OR s.started_at<=g.revoked_at)')
)
SELECT verified FROM serial_pilot_release_c_detail_recurring_ledger_integrity
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema a
  WHERE a.type=e.kind AND a.name=e.name AND a.tbl_name=e.subject AND a.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_recurring_continuation_schema_2;
CREATE VIEW serial_pilot_release_c_detail_recurring_continuation_schema_2 AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_c_detail_recurring_continuations','serial_pilot_release_c_detail_recurring_continuations',
  'CREATE TABLE serial_pilot_release_c_detail_recurring_continuations (
  admission_token TEXT PRIMARY KEY CHECK(length(admission_token)=36 AND admission_token NOT IN(prior_operation_token,prior_lease_token)),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(round_id),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_continuation_grants(grant_digest),
  prior_operation_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_c_detail_recurring_ready_results(operation_token),
  prior_lease_token TEXT NOT NULL CHECK(length(prior_lease_token)=36 AND prior_lease_token<>prior_operation_token),
  prior_stage_index INTEGER NOT NULL CHECK(prior_stage_index BETWEEN 2 AND 499),
  prior_item_id TEXT NOT NULL CHECK(length(prior_item_id) BETWEEN 6 AND 133 AND substr(prior_item_id,1,5)=''item_'' AND substr(prior_item_id,6) NOT GLOB ''*[^A-Za-z0-9_-]*''),
  prior_ready_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_ready_results(ready_digest),
  prior_proof_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_recurring_ledger_proofs(proof_digest),
  receipt_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(receipt_digest),
  plan_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_plans(plan_digest),
  root_continuation_digest TEXT NOT NULL REFERENCES serial_pilot_release_c_detail_continuations(continuation_digest),
  prior_admitted_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prior_admitted_at) IS prior_admitted_at),
  prior_lease_until TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',prior_admitted_at,''+15 minutes'') IS prior_lease_until),
  prior_pacing_total_admissions INTEGER NOT NULL CHECK(prior_pacing_total_admissions>0),
  disposition TEXT NOT NULL CHECK(disposition=''DETAIL''),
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
 ('view','serial_pilot_release_c_detail_recurring_lineage','serial_pilot_release_c_detail_recurring_lineage',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_lineage AS
WITH origin AS MATERIALIZED (
SELECT p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,p.c_epoch_id,p.c_source_revision,p.c_source_digest,
  p.incident_fingerprint,p.posting_month,p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,
  p.raw_sheet_id,p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,p.reserved_at,
  p.ready_digest,p.raw_operation_token,p.raw_lease_token,p.raw_proof_digest,p.receipt_digest,p.plan_digest,p.plan_json,p.item_count,
  p.first_item_id,p.grant_digest,p.detail_fence,p.admission_token,p.operation_token AS first_operation_token,p.lease_token AS first_lease_token,
  p.c_claim_token,n.next_operation_token AS operation_token,n.next_lease_token AS lease_token,n.next_lease_until AS lease_until,
  n.next_stage_index AS stage_index,n.next_item_id AS item_id,n.recorded_at AS admitted_at,
  n.prior_pacing_total_admissions+1 AS pacing_total_admissions,n.continuation_digest,
  n.prior_ready_digest,n.prior_proof_digest,origin_pause.pause_digest AS prior_pause_digest,n.prior_operation_token,n.prior_lease_token,n.prior_stage_index,n.prior_item_id,
  a.ready_status AS base_ready_status,a.ready_stamp AS base_ready_stamp,q.preimage_digest AS prior_detail_preimage_digest,
  d.ledger_journal_rowid,d.ledger_marker_rowid,d.ledger_evidence_rowid
FROM serial_pilot_release_c_detail_continuation_receipts n
JOIN serial_pilot_release_c_detail_pause_lineage p ON p.round_id=n.round_id AND p.spreadsheet_id=n.spreadsheet_id
  AND p.c_job_id=n.c_job_id AND p.c_epoch_id=n.c_epoch_id AND p.receipt_digest=n.receipt_digest AND p.plan_digest=n.plan_digest
  AND p.c_source_revision=n.c_source_revision AND p.c_source_digest=n.c_source_digest
  AND p.operation_token=n.prior_operation_token AND p.lease_token=n.prior_lease_token AND p.first_item_id=n.prior_item_id
JOIN serial_pilot_release_c_detail_pause_results origin_pause ON origin_pause.operation_token=p.operation_token
JOIN serial_pilot_release_c_detail_ready_results r ON r.operation_token=n.prior_operation_token AND r.ready_digest=n.prior_ready_digest
JOIN serial_pilot_release_c_detail_ready_attempts a ON a.operation_token=r.operation_token AND a.attempt_token=r.attempt_token
JOIN serial_pilot_release_c_detail_proofs q ON q.operation_token=n.prior_operation_token AND q.proof_digest=n.prior_proof_digest
JOIN serial_pilot_release_c_detail_ledger_prepared_rows d ON d.operation_token=q.operation_token AND d.prepare_token=q.prepare_token
  AND d.request_digest=q.request_digest AND d.ledger_journal_rowid=q.journal_rowid AND d.ledger_state=''VERIFIED''
  AND d.ledger_journal_updated_at=q.verified_at AND d.item_id=n.prior_item_id AND d.stage_index=n.prior_stage_index
  AND d.c_expense_id=p.c_expense_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=''EXPENSE'' AND i.entity_id=d.entity_id
  AND i.projection=''DETAIL'' AND i.sheet_id=p.detail_sheet_id AND i.sheet_name=p.detail_sheet_name AND i.source_version=1
  AND i.source_digest=p.c_source_digest AND i.preimage_width=26 AND i.preimage_digest=q.preimage_digest AND i.created_at=q.verified_at
WHERE n.disposition=''DETAIL'' AND n.prior_stage_index=1 AND n.next_stage_index=n.prior_stage_index+1
  AND n.next_stage_index BETWEEN 2 AND p.item_count AND n.next_item_id=json_extract(p.plan_json,''$[''||(n.next_stage_index-1)||'']'')
)
SELECT * FROM origin
UNION ALL
SELECT
  p.round_id,p.spreadsheet_id,p.c_job_id,p.c_expense_id,p.c_trace_id,
  p.c_epoch_id,p.c_source_revision,p.c_source_digest,p.incident_fingerprint,p.posting_month,
  p.notice_sheet_id,p.notice_sheet_name,p.daily_sheet_id,p.daily_sheet_name,p.raw_sheet_id,
  p.raw_sheet_name,p.detail_sheet_id,p.detail_sheet_name,p.origin_notice_identity,p.notice_style_digest,
  p.reserved_at,p.ready_digest,p.raw_operation_token,p.raw_lease_token,p.raw_proof_digest,
  p.receipt_digest,p.plan_digest,p.plan_json,p.item_count,p.first_item_id,
  p.grant_digest,p.detail_fence,p.admission_token,p.first_operation_token,p.first_lease_token,
  p.c_claim_token,n.next_operation_token,n.next_lease_token,n.next_lease_until,n.next_stage_index,
  n.next_item_id,n.recorded_at,n.prior_pacing_total_admissions+1,p.continuation_digest,n.prior_ready_digest,
  n.prior_proof_digest,h.pause_digest,n.prior_operation_token,n.prior_lease_token,n.prior_stage_index,
  n.prior_item_id,h.ready_status,h.ready_stamp,h.preimage_digest,h.ledger_journal_rowid,
  h.ledger_marker_rowid,h.ledger_evidence_rowid
FROM origin p
JOIN serial_pilot_release_c_detail_recurring_continuation_receipts n ON n.round_id=p.round_id AND n.root_continuation_digest=p.continuation_digest
  AND n.receipt_digest=p.receipt_digest AND n.plan_digest=p.plan_digest AND n.spreadsheet_id=p.spreadsheet_id
  AND n.c_job_id=p.c_job_id AND n.c_epoch_id=p.c_epoch_id AND n.c_source_revision=p.c_source_revision
  AND n.c_source_digest=p.c_source_digest AND n.next_stage_index BETWEEN 3 AND p.item_count
JOIN serial_pilot_release_c_detail_recurring_continuation_prefix h ON h.round_id=n.round_id AND h.operation_token=n.prior_operation_token AND h.lease_token=n.prior_lease_token
  AND h.stage_index=n.prior_stage_index AND h.item_id=n.prior_item_id AND h.proof_digest=n.prior_proof_digest
  AND h.ready_digest=n.prior_ready_digest AND h.root_continuation_digest=n.root_continuation_digest'),
 ('view','serial_pilot_release_c_detail_recurring_hold','serial_pilot_release_c_detail_recurring_hold',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_hold AS
WITH retired_prefix AS MATERIALIZED (SELECT round_id,spreadsheet_id,plan_digest,root_continuation_digest,c_source_digest,stage_index,operation_token,ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid FROM serial_pilot_release_c_detail_recurring_continuation_prefix)
SELECT p.*
FROM serial_pilot_release_c_detail_recurring_lineage p
WHERE (p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_release_round_scopes s ON s.round_id=r.round_id
    WHERE r.round_id=p.round_id AND r.state=''OPEN'' AND s.spreadsheet_id=p.spreadsheet_id
      AND s.fingerprint=p.incident_fingerprint AND s.source_revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM stable_source_revision rev WHERE rev.singleton=1 AND rev.revision=p.c_source_revision)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
  AND (EXISTS(SELECT 1 FROM stable_recovery_epochs e WHERE e.epoch_id=p.c_epoch_id AND e.spreadsheet_id=p.spreadsheet_id
    AND e.state=''ARMED'' AND e.target_type=''EXPENSE'' AND e.target_key=p.c_expense_id AND e.target_version=1)
  AND EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id AND o.operation_token=p.operation_token
    AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL)
   AND (SELECT count(*) FROM retired_prefix f JOIN stable_recovery_operations o ON o.operation_token=f.operation_token
    AND o.epoch_id=p.c_epoch_id AND o.state=''VERIFIED'' AND o.verified_at IS NOT NULL
    WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1)=p.stage_index-1
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.operation_token)
    AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.operation_token=o.operation_token))
  AND EXISTS(SELECT 1 FROM sync_jobs j WHERE j.job_id=p.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.c_expense_id
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=p.stage_index+2
    AND j.last_error IS NULL AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER)))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoptions normalized WHERE normalized.round_id=q.round_id
      AND normalized.park_bridge_digest IS NOT NULL))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_journal_rowid=q.rowid)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_evidence_rowid=q.rowid) AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM''
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_marker_rowid=q.rowid)
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('view','serial_pilot_release_c_detail_recurring_ledger_scope','serial_pilot_release_c_detail_recurring_ledger_scope',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ledger_scope AS
WITH retired_prefix AS MATERIALIZED (SELECT round_id,spreadsheet_id,plan_digest,root_continuation_digest,c_source_digest,stage_index,operation_token,ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid FROM serial_pilot_release_c_detail_recurring_continuation_prefix),
held_pause AS MATERIALIZED (SELECT * FROM serial_pilot_release_c_detail_recurring_pause_attached)
SELECT p.*,d.prepare_token AS current_prepare_token,d.grant_digest AS current_prepare_grant
FROM held_pause p
LEFT JOIN serial_pilot_release_c_detail_recurring_ledger_prepared_rows d ON d.operation_token=p.operation_token
  AND d.round_id=p.round_id AND d.spreadsheet_id=p.spreadsheet_id AND d.c_expense_id=p.c_expense_id
  AND d.c_source_digest=p.c_source_digest AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
  AND d.lease_token=p.lease_token AND d.stage_index=p.stage_index AND d.item_id=p.item_id AND d.ledger_state=''IN_FLIGHT''
WHERE (EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
   AND (SELECT count(*) FROM retired_prefix f JOIN stable_recovery_operations o ON o.operation_token=f.operation_token
    AND o.epoch_id=p.c_epoch_id AND o.state=''VERIFIED'' AND o.verified_at IS NOT NULL
    WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1)=p.stage_index-1
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.operation_token)
    AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.operation_token=o.operation_token))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origins sealed
      JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=sealed.round_id
        AND reserved.c_job_id=sealed.c_job_id AND reserved.c_expense_id=p.c_expense_id
        AND reserved.c_claim_token=q.c_claim_token AND reserved.c_epoch_id=q.c_epoch_id
        AND reserved.c_source_revision=p.c_source_revision AND reserved.c_source_digest=p.c_source_digest
      JOIN serial_pilot_release_c_after_b_adoptions adopted ON adopted.round_id=reserved.round_id
        AND adopted.grant_digest=reserved.grant_digest AND adopted.c_job_id=reserved.c_job_id
        AND adopted.c_claim_token=reserved.c_claim_token AND adopted.c_epoch_id=reserved.c_epoch_id
        AND adopted.park_bridge_digest=reserved.park_bridge_digest AND adopted.adoption_digest=reserved.receipt_digest
      JOIN serial_pilot_release_c_park_bridges bridge ON bridge.round_id=reserved.round_id
        AND bridge.receipt_digest=adopted.park_bridge_digest AND bridge.grant_digest=adopted.grant_digest
      WHERE sealed.round_id=q.round_id AND sealed.c_job_id=q.c_job_id AND q.c_job_id=p.c_job_id
        AND q.c_claim_token=p.c_claim_token AND q.c_epoch_id=p.c_epoch_id AND q.c_expense_id=p.c_expense_id
        AND json_extract(sealed.lineage,''$.park_bridge_digest'')=bridge.receipt_digest
        AND json_extract(sealed.lineage,''$.c_claim_token'')=p.c_claim_token
        AND json_extract(sealed.lineage,''$.c_epoch_id'')=p.c_epoch_id
        AND json_extract(sealed.lineage,''$.c_source_digest'')=p.c_source_digest
        AND json_extract(sealed.lineage,''$.spreadsheet_id'')=p.spreadsheet_id))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_journal_rowid=q.rowid) AND q.rowid<>COALESCE(d.ledger_journal_rowid,-1)
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_evidence_rowid=q.rowid) AND q.rowid<>COALESCE(d.ledger_evidence_rowid,-1) AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM''
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_marker_rowid=q.rowid) AND q.rowid<>COALESCE(d.ledger_marker_rowid,-1)
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages i WHERE i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=''EXPENSE''
    AND i.entity_id=p.c_expense_id||''|''||p.item_id AND i.projection=''DETAIL'')
  AND (d.prepare_token IS NOT NULL OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations x
    WHERE x.operation_token=p.operation_token))')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema a
  WHERE a.type=e.kind AND a.name=e.name AND a.tbl_name=e.subject AND a.sql=e.ddl));

DROP VIEW IF EXISTS serial_pilot_release_c_detail_recurring_continuation_schema_3;
CREATE VIEW serial_pilot_release_c_detail_recurring_continuation_schema_3 AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('view','serial_pilot_release_c_detail_recurring_ready_hold','serial_pilot_release_c_detail_recurring_ready_hold',
  'CREATE VIEW serial_pilot_release_c_detail_recurring_ready_hold AS
WITH retired_prefix AS MATERIALIZED (SELECT round_id,spreadsheet_id,plan_digest,root_continuation_digest,c_source_digest,stage_index,operation_token,ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid FROM serial_pilot_release_c_detail_recurring_continuation_prefix),
proof AS MATERIALIZED (
  SELECT round_id,spreadsheet_id,c_job_id,c_expense_id,c_trace_id,c_epoch_id,c_source_revision,c_source_digest,posting_month,
    incident_fingerprint,receipt_digest,plan_digest,plan_json,item_count,continuation_digest,operation_token,lease_token,lease_until,
    stage_index,item_id,admitted_at,pacing_total_admissions,notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,
    raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,origin_notice_identity,notice_style_digest,reserved_at,
    raw_proof_digest,raw_operation_token,c_claim_token,prior_operation_token,prior_lease_token,prior_stage_index,prior_item_id,prior_proof_digest,
    detail_pause_digest,detail_pause_stamp,detail_pause_verified_at,detail_preimage_digest,detail_proof_digest,detail_proof_verified_at,
    ledger_journal_rowid,ledger_marker_rowid,ledger_evidence_rowid,ledger_request_digest
  FROM serial_pilot_release_c_detail_recurring_ledger_positive
)
SELECT p.*,
  CASE WHEN EXISTS(SELECT 1 FROM sync_jobs WHERE status=''REVIEW'') THEN ''พร้อมแก้ไข • มีรายการรอตรวจ'' ELSE ''พร้อมแก้ไข'' END AS next_ready_status,
  CASE WHEN p.stage_index=p.item_count THEN ''FINAL'' ELSE ''DETAIL'' END AS next_stage,
  CASE WHEN p.stage_index<p.item_count THEN p.stage_index+1 END AS next_stage_index,
  CASE WHEN p.stage_index<p.item_count THEN json_extract(p.plan_json,''$[''||p.stage_index||'']'') END AS next_item_id
FROM proof p
JOIN serial_pilot_release_c_detail_recurring_continuation_prefix d ON d.round_id=p.round_id AND d.root_continuation_digest=p.continuation_digest
  AND d.receipt_digest=p.receipt_digest AND d.plan_digest=p.plan_digest AND d.operation_token=p.prior_operation_token
  AND d.lease_token=p.prior_lease_token AND d.proof_digest=p.prior_proof_digest AND d.stage_index=p.prior_stage_index
  AND d.item_id=p.prior_item_id AND d.c_source_digest=p.c_source_digest AND d.spreadsheet_id=p.spreadsheet_id
  AND d.c_expense_id=p.c_expense_id AND d.detail_sheet_id=p.detail_sheet_id AND d.detail_sheet_name=p.detail_sheet_name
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
    AND j.entity_version=1 AND j.trace_id=p.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL
    AND j.next_attempt_at IS NULL AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at)
  AND EXISTS(SELECT 1 FROM stable_sheet_pacing s WHERE s.spreadsheet_id=p.spreadsheet_id AND s.reserved_units=52
    AND s.total_admissions=p.pacing_total_admissions AND s.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER)
    AND s.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER))
  AND (EXISTS(SELECT 1 FROM serial_pilot_round_items m WHERE m.round_id=p.round_id AND m.ordinal=1 AND m.job_id=p.c_job_id)
  AND EXISTS(SELECT 1 FROM expense_events e WHERE e.expense_id=p.c_expense_id AND e.version=1 AND e.status=''CONFIRMED''
    AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month)
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.c_expense_id ORDER BY created_at,item_id LIMIT 501)))
  AND (EXISTS(SELECT 1 FROM stable_sync_cutover cut WHERE cut.singleton=1 AND cut.state=''ACTIVE'')
  AND EXISTS(SELECT 1 FROM continuous_daily_cutovers w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.state=''ACTIVE''
    AND w.legacy_sheet_id=p.notice_sheet_id AND w.legacy_sheet_name=p.notice_sheet_name
    AND w.continuous_sheet_id=p.daily_sheet_id AND w.continuous_sheet_name=p.daily_sheet_name
    AND w.raw_sheet_id=p.raw_sheet_id AND w.raw_sheet_name=p.raw_sheet_name
    AND w.detail_sheet_id=p.detail_sheet_id AND w.detail_sheet_name=p.detail_sheet_name)
  AND EXISTS(SELECT 1 FROM continuous_daily_post_cutover_expenses q WHERE q.expense_id=p.c_expense_id AND q.spreadsheet_id=p.spreadsheet_id))
   AND (SELECT count(*) FROM retired_prefix f JOIN stable_recovery_operations o ON o.operation_token=f.operation_token
    AND o.epoch_id=p.c_epoch_id AND o.state=''VERIFIED'' AND o.verified_at IS NOT NULL
    WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1)=p.stage_index-1
  AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations o WHERE o.epoch_id=p.c_epoch_id
    AND o.operation_token NOT IN(p.c_claim_token,p.raw_operation_token,p.operation_token)
    AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.operation_token=o.operation_token))
  AND (NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results q WHERE q.round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations q WHERE q.round_id=p.round_id
    AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_execution_origins sealed
      JOIN serial_pilot_release_c_after_b_reservations reserved ON reserved.round_id=sealed.round_id
        AND reserved.c_job_id=sealed.c_job_id AND reserved.c_expense_id=p.c_expense_id
        AND reserved.c_claim_token=q.c_claim_token AND reserved.c_epoch_id=q.c_epoch_id
        AND reserved.c_source_revision=p.c_source_revision AND reserved.c_source_digest=p.c_source_digest
      JOIN serial_pilot_release_c_after_b_adoptions adopted ON adopted.round_id=reserved.round_id
        AND adopted.grant_digest=reserved.grant_digest AND adopted.c_job_id=reserved.c_job_id
        AND adopted.c_claim_token=reserved.c_claim_token AND adopted.c_epoch_id=reserved.c_epoch_id
        AND adopted.park_bridge_digest=reserved.park_bridge_digest AND adopted.adoption_digest=reserved.receipt_digest
      JOIN serial_pilot_release_c_park_bridges bridge ON bridge.round_id=reserved.round_id
        AND bridge.receipt_digest=adopted.park_bridge_digest AND bridge.grant_digest=adopted.grant_digest
      WHERE sealed.round_id=q.round_id AND sealed.c_job_id=q.c_job_id AND q.c_job_id=p.c_job_id
        AND q.c_claim_token=p.c_claim_token AND q.c_epoch_id=p.c_epoch_id AND q.c_expense_id=p.c_expense_id
        AND json_extract(sealed.lineage,''$.park_bridge_digest'')=bridge.receipt_digest
        AND json_extract(sealed.lineage,''$.c_claim_token'')=p.c_claim_token
        AND json_extract(sealed.lineage,''$.c_epoch_id'')=p.c_epoch_id
        AND json_extract(sealed.lineage,''$.c_source_digest'')=p.c_source_digest
        AND json_extract(sealed.lineage,''$.spreadsheet_id'')=p.spreadsheet_id))
  AND NOT EXISTS(SELECT 1 FROM sync_jobs q WHERE (q.status=''PROCESSING'' AND q.job_id<>p.c_job_id)
    OR (q.entity_type=''EXPENSE'' AND q.entity_key=p.c_expense_id AND q.entity_version<>1))
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox q WHERE q.status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs'' AND f.job_key IN (''EXPENSE:''||p.c_expense_id||'':1'',''EXPENSE:''||p.c_expense_id||'':2''))
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources q WHERE q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id))
  AND (NOT EXISTS(SELECT 1 FROM stable_projection_writes q WHERE (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR (q.entity_type=''EXPENSE'' AND (q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
    AND q.rowid<>p.ledger_journal_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_journal_rowid=q.rowid) AND q.rowid<>d.ledger_journal_rowid
    AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_type=''EXPENSE'' AND q.entity_id=p.c_expense_id
      AND q.source_version=1 AND q.source_digest=p.c_source_digest AND q.state=''VERIFIED'' AND
      ((q.projection=''DAILY'' AND q.operation_token=p.c_claim_token AND q.sheet_id=p.daily_sheet_id AND q.sheet_name=p.daily_sheet_name)
        OR (q.projection=''EXPENSE_RAW'' AND q.operation_token=p.raw_operation_token AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name)),0))
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence q WHERE
    (q.operation_token IN (p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token) OR q.entity_id=p.c_expense_id
      OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
    AND q.rowid<>p.ledger_evidence_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_evidence_rowid=q.rowid) AND q.rowid<>d.ledger_evidence_rowid AND NOT COALESCE(q.spreadsheet_id=p.spreadsheet_id AND q.entity_id=p.c_expense_id
      AND q.operation_token=p.raw_operation_token AND q.source_version=1 AND q.projection=''EXPENSE_RAW'' AND q.operation_kind=''CONFIRM''
      AND q.sheet_id=p.raw_sheet_id AND q.sheet_name=p.raw_sheet_name,0))
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations q WHERE q.rowid<>p.ledger_marker_rowid AND NOT EXISTS(SELECT 1 FROM retired_prefix f WHERE f.round_id=p.round_id AND f.spreadsheet_id=p.spreadsheet_id AND f.plan_digest=p.plan_digest
      AND f.root_continuation_digest=p.continuation_digest AND f.c_source_digest=p.c_source_digest
      AND f.stage_index BETWEEN 1 AND p.stage_index-1 AND f.ledger_marker_rowid=q.rowid) AND q.rowid<>d.ledger_marker_rowid
    AND (q.operation_token IN(p.prior_operation_token,p.operation_token) OR (q.sheet_id=p.detail_sheet_id AND
      substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes q WHERE q.entity_type=''EXPENSE''
    AND (q.operation_token IN(p.c_claim_token,p.raw_operation_token,p.prior_operation_token,p.operation_token)
      OR q.entity_id=p.c_expense_id OR substr(q.entity_id,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')))
  AND (NOT EXISTS(SELECT 1 FROM sheet_row_index q WHERE q.entity_key=p.c_expense_id OR substr(q.entity_key,1,length(p.c_expense_id)+1)=p.c_expense_id||''|'')
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs q WHERE q.expense_id=p.c_expense_id OR q.epoch_id=p.c_epoch_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches q WHERE q.expense_id=p.c_expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents q WHERE q.entity_id=p.c_expense_id
    OR (q.spreadsheet_id=p.spreadsheet_id AND q.state IN (''IN_FLIGHT'',''REVIEW'')))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts q WHERE q.spreadsheet_id=p.spreadsheet_id
    AND q.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND q.state=''VERIFIED'')=3)'),
 ('trigger','serial_pilot_release_c_detail_continuation_claim_update','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_claim_update
BEFORE UPDATE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.disposition=''DETAIL''
  AND (n.next_operation_token IN (OLD.operation_token,NEW.operation_token)
    OR EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=n.next_operation_token AND c.rowid=NEW.rowid)))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND OLD.state=''HELD'' AND NEW.state=OLD.state
   AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL
   AND NEW.created_at=OLD.created_at AND NEW.notice_stamp IS NULL AND NEW.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents t
     JOIN sync_jobs j ON j.job_id=t.c_job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=t.c_expense_id AND j.entity_version=1
       AND j.trace_id=t.c_trace_id AND j.status=''PROCESSING'' AND j.attempt_count=t.next_stage_index+2
       AND j.updated_at=t.recorded_at AND j.lease_token=t.next_lease_token AND j.lease_until=t.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=t.c_epoch_id AND o.operation_token=t.prior_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=t.prior_admitted_at AND o.verified_at IS NULL
     WHERE t.disposition=''DETAIL'' AND t.spreadsheet_id=OLD.spreadsheet_id AND t.prior_operation_token=OLD.operation_token
       AND t.next_operation_token=NEW.operation_token AND t.reserved_at=OLD.created_at AND t.prior_pause_verified_at=OLD.updated_at
       AND t.recorded_at=NEW.updated_at AND t.prior_pause_stamp=OLD.notice_stamp AND t.origin_notice_identity=OLD.notice_identity))
 AND NOT (NEW.rowid=OLD.rowid AND NEW.spreadsheet_id=OLD.spreadsheet_id AND NEW.operation_token=OLD.operation_token
   AND OLD.state=''HELD'' AND NEW.state=OLD.state AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND NEW.phase=OLD.phase
   AND OLD.review_reason IS NULL AND NEW.review_reason IS NULL AND NEW.created_at=OLD.created_at
   AND OLD.notice_stamp IS NULL AND OLD.notice_identity IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n
     JOIN serial_pilot_release_c_detail_recurring_pause_results r ON r.operation_token=n.next_operation_token
     JOIN serial_pilot_release_c_detail_recurring_pause_attempts a ON a.operation_token=r.operation_token AND a.attempt_token=r.attempt_token
     JOIN sync_jobs j ON j.job_id=n.c_job_id AND j.status=''PROCESSING'' AND j.attempt_count=n.next_stage_index+2
       AND j.updated_at=n.recorded_at AND j.lease_token=n.next_lease_token AND j.lease_until=n.next_lease_until
     JOIN stable_recovery_operations o ON o.epoch_id=n.c_epoch_id AND o.operation_token=n.next_operation_token
       AND o.state=''ADMITTED'' AND o.admitted_at=n.recorded_at AND o.verified_at IS NULL
     WHERE n.disposition=''DETAIL'' AND OLD.spreadsheet_id=n.spreadsheet_id AND OLD.operation_token=n.next_operation_token
       AND OLD.updated_at=n.recorded_at AND OLD.created_at=n.reserved_at AND NEW.updated_at=r.verified_at
       AND NEW.notice_stamp=a.pause_stamp AND NEW.notice_identity=n.origin_notice_identity))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_claim_insert','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_claim_insert
BEFORE INSERT ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.disposition=''DETAIL''
  AND (NEW.operation_token=n.next_operation_token OR EXISTS(SELECT 1 FROM stable_workbook_claims c
    WHERE c.operation_token=n.next_operation_token AND (c.rowid=NEW.rowid OR c.spreadsheet_id=NEW.spreadsheet_id))))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_claim_delete','stable_workbook_claims',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_claim_delete
BEFORE DELETE ON stable_workbook_claims
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=OLD.operation_token)
 AND NOT (OLD.state=''HELD'' AND OLD.phase=''SERIAL_PILOT_ADOPTED'' AND OLD.review_reason IS NULL
   AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_intents d
     JOIN stable_recovery_epochs e ON e.epoch_id=d.c_epoch_id AND e.state=''COMPLETE'' AND e.updated_at=d.verified_at
     JOIN stable_recovery_operations o ON o.operation_token=d.operation_token AND o.epoch_id=e.epoch_id
       AND o.state=''VERIFIED'' AND o.verified_at=d.verified_at
     JOIN sync_jobs j ON j.job_id=d.c_job_id AND j.status=''COMPLETED'' AND j.updated_at=d.verified_at
       AND j.entity_type=''EXPENSE'' AND j.entity_key=d.c_expense_id AND j.entity_version=1 AND j.trace_id=d.c_trace_id
       AND j.lease_token IS NULL AND j.lease_until IS NULL
     WHERE d.operation_token=OLD.operation_token AND d.spreadsheet_id=OLD.spreadsheet_id AND d.reserved_at=OLD.created_at
       AND d.claim_updated_at=OLD.updated_at AND d.pause_stamp=OLD.notice_stamp AND d.origin_notice_identity=OLD.notice_identity))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL claim fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_publication','continuous_publication_intents',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_publication
BEFORE INSERT ON continuous_publication_intents
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=NEW.claim_token)
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_projection','stable_projection_writes',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_projection
BEFORE INSERT ON stable_projection_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.rowid=NEW.rowid AND x.operation_token=n.next_operation_token))
 AND (EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.sheet_id=d.detail_sheet_id
     AND m.marker=d.reservation_marker AND m.entity_id=d.entity_id AND m.source_version=1
     AND m.operation_token=d.operation_token AND m.created_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_type=''EXPENSE'' AND NEW.entity_id=d.entity_id
     AND NEW.projection=''DETAIL'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.source_digest=d.c_source_digest AND NEW.operation_token=d.operation_token
     AND NEW.state=''IN_FLIGHT'' AND NEW.updated_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_marker','atomic_daily_marker_reservations',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_marker
BEFORE INSERT ON atomic_daily_marker_reservations
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM atomic_daily_marker_reservations x WHERE x.rowid=NEW.rowid AND x.operation_token=n.next_operation_token))
 AND (EXISTS(SELECT 1 FROM atomic_daily_marker_reservations x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.sheet_id=d.detail_sheet_id AND NEW.marker=d.reservation_marker
     AND NEW.entity_id=d.entity_id AND NEW.source_version=1 AND NEW.operation_token=d.operation_token
     AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_ledger_evidence','continuous_ledger_write_evidence',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_ledger_evidence
BEFORE INSERT ON continuous_ledger_write_evidence
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=NEW.operation_token
  OR EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.rowid=NEW.rowid AND x.operation_token=n.next_operation_token))
 AND (EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.rowid=NEW.rowid OR x.operation_token=NEW.operation_token)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_preparations d
   JOIN stable_projection_writes j ON j.spreadsheet_id=d.spreadsheet_id AND j.entity_type=''EXPENSE'' AND j.entity_id=d.entity_id
     AND j.projection=''DETAIL'' AND j.sheet_id=d.detail_sheet_id AND j.sheet_name=d.detail_sheet_name AND j.source_version=1
     AND j.source_digest=d.c_source_digest AND j.operation_token=d.operation_token AND j.state=''IN_FLIGHT'' AND j.updated_at=d.prepared_at
   WHERE NEW.spreadsheet_id=d.spreadsheet_id AND NEW.entity_id=d.entity_id AND NEW.projection=''DETAIL''
     AND NEW.operation_kind=''CONFIRM'' AND NEW.sheet_id=d.detail_sheet_id AND NEW.sheet_name=d.detail_sheet_name
     AND NEW.source_version=1 AND NEW.operation_token=d.operation_token AND NEW.marker=d.marker AND NEW.target_row=d.target_row
     AND NEW.before_rows=d.before_rows AND NEW.write_mode=d.write_mode AND NEW.before_digest=d.before_digest
     AND NEW.payload_digest=d.payload_digest AND NEW.created_at=d.prepared_at))
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_cancellation','stable_expense_cancellation_writes',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_cancellation
BEFORE INSERT ON stable_expense_cancellation_writes
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END'),
 ('trigger','serial_pilot_release_c_detail_continuation_no_notice','continuous_notice_dispatches',
  'CREATE TRIGGER serial_pilot_release_c_detail_continuation_no_notice
BEFORE INSERT ON continuous_notice_dispatches
WHEN EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_all_intents n WHERE n.next_operation_token=NEW.operation_token)
BEGIN SELECT RAISE(ABORT,''release C next DETAIL provider fenced''); END')
)
SELECT 1 AS verified WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema a
  WHERE a.type=e.kind AND a.name=e.name AND a.tbl_name=e.subject AND a.sql=e.ddl));
