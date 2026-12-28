-- Positive FINAL proof seals the original operation without advancing it.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_proof_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_pause_results(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^a-f0-9]*'),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB '*[^a-f0-9]*'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT;

CREATE TABLE IF NOT EXISTS serial_pilot_release_b_final_proofs (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_pause_results(operation_token),
  round_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_admissions(round_id),
  admission_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_proof_grants(grant_digest),
  seal_token TEXT NOT NULL UNIQUE CHECK(length(seal_token)=36 AND seal_token<>operation_token AND seal_token<>admission_token),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB '*[^a-f0-9]*'),
  projection_manifest TEXT NOT NULL CHECK(length(projection_manifest)<=524288 AND json_valid(projection_manifest)
    AND json_type(projection_manifest)='array' AND json_array_length(projection_manifest) BETWEEN 2 AND 502),
  manifest_digest TEXT NOT NULL CHECK(length(manifest_digest)=64 AND manifest_digest NOT GLOB '*[^a-f0-9]*'),
  provider_digest TEXT NOT NULL CHECK(length(provider_digest)=64 AND provider_digest NOT GLOB '*[^a-f0-9]*'),
  proof_digest TEXT NOT NULL UNIQUE CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB '*[^a-f0-9]*'),
  verified_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',verified_at) IS verified_at)
) STRICT;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_proof_projection_members AS
SELECT p.round_id,0 AS ordinal,p.spreadsheet_id,p.expense_id AS entity_id,'DAILY' AS projection,p.daily_sheet_id AS sheet_id,
  p.daily_sheet_name AS sheet_name,p.source_version,p.source_revision,p.source_digest,p.claim_token AS operation_token,
  p.target_row,p.before_rows,p.before_columns AS width,p.marker,p.payload_digest,p.prepare_token,p.dispatch_token,p.request_digest,
  r.preimage_digest,r.proof_digest,r.verified_at
FROM serial_pilot_release_b_daily_proof_intents p
JOIN serial_pilot_release_b_daily_proofs r ON r.round_id=p.round_id AND r.dispatch_token=p.dispatch_token
  AND r.verified_at=p.projection_updated_at
JOIN serial_pilot_release_b_daily_verification_grants g ON g.grant_digest=r.grant_digest AND g.round_id=p.round_id
  AND g.dispatch_token=p.dispatch_token AND g.request_digest=p.request_digest
  AND p.prepared_at<=r.verified_at AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type='EXPENSE' AND i.entity_id=p.expense_id
  AND i.projection='DAILY' AND i.sheet_id=p.daily_sheet_id AND i.sheet_name=p.daily_sheet_name AND i.source_version=p.source_version
  AND i.source_digest=p.source_digest AND i.preimage_width=p.before_columns AND i.preimage_digest=r.preimage_digest AND i.created_at=r.verified_at
WHERE p.projection_state='VERIFIED'
UNION ALL
SELECT p.round_id,1,p.spreadsheet_id,p.expense_id,'EXPENSE_RAW',p.raw_sheet_id,p.raw_sheet_name,p.source_version,p.source_revision,
  p.source_digest,p.raw_operation_token,d.target_row,d.before_rows,26,d.marker,d.payload_digest,d.prepare_token,s.dispatch_token,
  d.request_digest,r.preimage_digest,r.proof_digest,r.verified_at
FROM serial_pilot_release_b_final_admission_plans p
JOIN serial_pilot_release_b_raw_proofs r ON r.round_id=p.round_id AND r.proof_digest=p.raw_proof_digest
JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id AND d.prepare_token=r.prepare_token AND d.request_digest=r.request_digest
JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=p.round_id AND s.prepare_token=d.prepare_token AND s.dispatch_token=r.dispatch_token
  AND s.request_digest=r.request_digest AND d.prepared_at<=s.started_at AND s.started_at<=r.verified_at
JOIN continuous_ledger_write_evidence w ON w.spreadsheet_id=p.spreadsheet_id AND w.entity_id=p.expense_id AND w.projection='EXPENSE_RAW'
  AND w.operation_kind='CONFIRM' AND w.sheet_id=p.raw_sheet_id AND w.sheet_name=p.raw_sheet_name AND w.source_version=p.source_version
  AND w.operation_token=p.raw_operation_token AND w.marker=d.marker AND w.target_row=d.target_row AND w.before_rows=d.before_rows
  AND w.write_mode=d.write_mode AND w.before_digest=d.before_digest AND w.payload_digest=d.payload_digest AND w.created_at=d.prepared_at
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.raw_sheet_id AND m.entity_id=p.expense_id
  AND m.source_version=p.source_version AND m.operation_token=p.raw_operation_token AND m.marker=d.reservation_marker AND m.created_at=d.prepared_at
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type='EXPENSE' AND i.entity_id=p.expense_id
  AND i.projection='EXPENSE_RAW' AND i.sheet_id=p.raw_sheet_id AND i.sheet_name=p.raw_sheet_name AND i.source_version=p.source_version
  AND i.source_digest=p.source_digest AND i.preimage_width=26 AND i.preimage_digest=r.preimage_digest AND i.created_at=r.verified_at
UNION ALL
SELECT p.round_id,p.stage_index+1,p.spreadsheet_id,p.expense_id||'|'||p.item_id,'DETAIL',p.detail_sheet_id,p.detail_sheet_name,
  p.source_version,p.source_revision,p.source_digest,p.operation_token,d.target_row,d.before_rows,26,d.marker,d.payload_digest,
  d.prepare_token,r.dispatch_token,d.request_digest,r.preimage_digest,r.proof_digest,r.verified_at
FROM serial_pilot_release_b_final_admission_detail_witnesses p
JOIN serial_pilot_release_b_detail_proofs r ON r.operation_token=p.operation_token AND r.round_id=p.round_id
  AND r.stage_index=p.stage_index AND r.item_id=p.item_id AND r.proof_digest=p.proof_digest
JOIN serial_pilot_release_b_detail_ledger_preparations d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.stage_index=p.stage_index AND d.prepare_token=r.prepare_token AND d.request_digest=r.request_digest;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_proof_manifests AS
SELECT n.round_id,n.operation_token,
  (SELECT json_group_array(json_array(m.ordinal,m.entity_id,m.projection,m.sheet_id,m.sheet_name,m.source_version,m.source_revision,
       m.source_digest,m.operation_token,m.target_row,m.before_rows,m.width,m.marker,m.payload_digest,m.prepare_token,
       m.dispatch_token,m.request_digest,m.preimage_digest,m.proof_digest) ORDER BY m.ordinal)
   FROM serial_pilot_release_b_final_proof_projection_members m
   WHERE m.round_id=n.round_id AND m.spreadsheet_id=b.spreadsheet_id
     AND m.source_version=b.source_version AND m.source_revision=b.source_revision
   HAVING count(*)=n.item_count+2 AND count(DISTINCT m.ordinal)=count(*) AND min(m.ordinal)=0
     AND max(m.ordinal)=n.stage_index AND max(m.verified_at)<=n.admitted_at) AS projection_manifest
FROM serial_pilot_release_b_final_admissions n JOIN serial_pilot_release_b_reservations b ON b.round_id=n.round_id;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_proof_scope AS
SELECT p.*
FROM serial_pilot_release_b_final_pause_positive p
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state='OPEN'
JOIN serial_pilot_release_round_scopes round_scope ON round_scope.round_id=p.round_id AND round_scope.spreadsheet_id=p.spreadsheet_id
  AND round_scope.fingerprint=p.incident_fingerprint AND round_scope.source_revision=p.source_revision
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=p.source_revision
JOIN stable_sync_cutover source_cutover ON source_cutover.singleton=1 AND source_cutover.state='ACTIVE'
JOIN expense_events e ON e.expense_id=p.expense_id AND e.version=1 AND e.status='CONFIRMED'
  AND date(e.transaction_date,'+0 days')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=p.spreadsheet_id AND post.expense_id=p.expense_id
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=p.spreadsheet_id AND cut.state='ACTIVE'
  AND cut.legacy_sheet_id=p.notice_sheet_id AND cut.legacy_sheet_name=p.notice_sheet_name
  AND cut.continuous_sheet_id=p.daily_sheet_id AND cut.continuous_sheet_name=p.daily_sheet_name
  AND cut.raw_sheet_id=p.raw_sheet_id AND cut.raw_sheet_name=p.raw_sheet_name
  AND cut.detail_sheet_id=p.detail_sheet_id AND cut.detail_sheet_name=p.detail_sheet_name
JOIN stable_recovery_epochs ep ON ep.epoch_id=p.epoch_id AND ep.spreadsheet_id=p.spreadsheet_id AND ep.state='ARMED'
  AND ep.target_type='EXPENSE' AND ep.target_key=p.expense_id AND ep.target_version=p.source_version
JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type='EXPENSE' AND j.entity_key=p.expense_id AND j.entity_version=p.source_version
  AND j.trace_id=p.trace_id AND j.status='PROCESSING' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
  AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
  AND c.state='HELD' AND c.phase='SERIAL_PILOT_ADOPTED' AND c.review_reason IS NULL
  AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=p.admitted_at
JOIN stable_recovery_operations o ON o.epoch_id=p.epoch_id AND o.operation_token=p.operation_token
  AND o.state='ADMITTED' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=p.spreadsheet_id
  AND pace.last_admission_ms=CAST(round(unixepoch(p.admitted_at,'subsec')*1000) AS INTEGER)
  AND pace.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER) AND pace.reserved_units BETWEEN 52 AND p.pacing_limit
WHERE p.source_version=1 AND p.posting_month=strftime('%Y-%m','now','+7 hours')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type='EXPENSE' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||p.expense_id||':1','EXPENSE:'||p.expense_id||':2'))
  AND (SELECT count(*) FROM stable_projection_writes w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.entity_type='EXPENSE'
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))=p.item_count+2
  AND (SELECT count(*) FROM continuous_ledger_write_evidence e WHERE e.spreadsheet_id=p.spreadsheet_id
    AND (e.entity_id=p.expense_id OR substr(e.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))=p.item_count+1
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.status='PROCESSING' AND other.job_id<>p.job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||'|'))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN ('VIEWS','DAILY_J','REPORTS') AND report.state='VERIFIED')=3;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_proof_authority AS
SELECT p.*,g.grant_digest AS final_proof_grant_digest,g.worker_version AS final_proof_worker,
  g.reader_digest AS final_proof_reader,g.external_fence_digest AS final_proof_fence
FROM serial_pilot_release_b_final_proof_scope p
JOIN serial_pilot_release_b_final_proof_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.admission_token=p.admission_token
  AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest
  AND p.pause_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_grants other
    WHERE (other.operation_token=g.operation_token OR other.round_id=g.round_id)
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_proof_lineage AS
SELECT p.*,q.seal_token,q.projection_manifest,q.manifest_digest,q.provider_digest,q.proof_digest,q.verified_at AS final_verified_at,
  g.grant_digest AS final_proof_grant_digest,g.worker_version AS final_proof_worker,
  g.reader_digest AS final_proof_reader,g.external_fence_digest AS final_proof_fence
FROM serial_pilot_release_b_final_pause_positive p
JOIN serial_pilot_release_b_final_proofs q ON q.operation_token=p.operation_token AND q.round_id=p.round_id
  AND q.admission_token=p.admission_token AND q.pause_digest=p.pause_digest
JOIN serial_pilot_release_b_final_proof_grants g ON g.grant_digest=q.grant_digest AND g.operation_token=p.operation_token
  AND g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest AND g.admission_token=p.admission_token
  AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest
  AND p.pause_verified_at<=g.approved_at AND g.approved_at<=q.verified_at AND q.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR q.verified_at<=g.revoked_at);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_proof_grant_guard
BEFORE INSERT ON serial_pilot_release_b_final_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR NEW.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR g.round_id=NEW.round_id)
     AND g.revoked_at IS NULL AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs q WHERE q.operation_token=NEW.operation_token OR q.round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_scope p WHERE p.operation_token=NEW.operation_token AND p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.admission_token=NEW.admission_token
   AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest AND p.pause_digest=NEW.pause_digest
   AND p.pause_verified_at<=NEW.approved_at)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_manifests m WHERE m.round_id=NEW.round_id AND m.operation_token=NEW.operation_token
   AND length(m.projection_manifest)<=524288)
BEGIN SELECT RAISE(ABORT,'release B FINAL proof grant unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_proof_grant_update
BEFORE UPDATE ON serial_pilot_release_b_final_proof_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.operation_token<>NEW.operation_token OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.admission_token<>NEW.admission_token OR OLD.lease_token<>NEW.lease_token
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B FINAL proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_proof_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_proof_grants
BEGIN SELECT RAISE(ABORT,'release B FINAL proof grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_proof_guard
BEFORE INSERT ON serial_pilot_release_b_final_proofs
WHEN NEW.verified_at<>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs q WHERE q.rowid=NEW.rowid OR q.operation_token=NEW.operation_token
   OR q.round_id=NEW.round_id OR q.admission_token=NEW.admission_token OR q.grant_digest=NEW.grant_digest
   OR q.seal_token=NEW.seal_token OR q.proof_digest=NEW.proof_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_authority p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.admission_token=NEW.admission_token AND p.pause_digest=NEW.pause_digest
   AND p.final_proof_grant_digest=NEW.grant_digest AND p.item_count+2=json_array_length(NEW.projection_manifest))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_manifests m WHERE m.round_id=NEW.round_id
   AND m.operation_token=NEW.operation_token AND m.projection_manifest=NEW.projection_manifest)
BEGIN SELECT RAISE(ABORT,'release B FINAL proof unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_proof_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_proofs
BEGIN SELECT RAISE(ABORT,'release B FINAL proof immutable'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_final_proof_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_proofs
BEGIN SELECT RAISE(ABORT,'release B FINAL proof retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_proof_catalogue AS
WITH expected(kind,name,subject,ddl) AS (VALUES
 ('table','serial_pilot_release_b_final_proof_grants','serial_pilot_release_b_final_proof_grants',
  'CREATE TABLE serial_pilot_release_b_final_proof_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB ''*[^a-f0-9]*''),
  operation_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_pause_results(operation_token),
  round_id TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(round_id),
  owner_grant_digest TEXT NOT NULL REFERENCES serial_pilot_release_b_writer_grants(grant_digest),
  admission_token TEXT NOT NULL REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  lease_token TEXT NOT NULL CHECK(length(lease_token)=36 AND lease_token<>operation_token),
  plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB ''*[^a-f0-9]*''),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB ''*[^a-f0-9]*''),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  reader_digest TEXT NOT NULL CHECK(length(reader_digest)=64 AND reader_digest NOT GLOB ''*[^a-f0-9]*''),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB ''*[^a-f0-9]*''),
  approved_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',expires_at) IS expires_at AND expires_at>approved_at
    AND unixepoch(expires_at)-unixepoch(approved_at)<=900),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime(''%Y-%m-%dT%H:%M:%fZ'',revoked_at) IS revoked_at AND revoked_at>=approved_at))
) STRICT'),
 ('table','serial_pilot_release_b_final_proofs','serial_pilot_release_b_final_proofs',
  'CREATE TABLE serial_pilot_release_b_final_proofs (
  operation_token TEXT PRIMARY KEY REFERENCES serial_pilot_release_b_final_pause_results(operation_token),
  round_id TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_admissions(round_id),
  admission_token TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_admissions(admission_token),
  grant_digest TEXT NOT NULL UNIQUE REFERENCES serial_pilot_release_b_final_proof_grants(grant_digest),
  seal_token TEXT NOT NULL UNIQUE CHECK(length(seal_token)=36 AND seal_token<>operation_token AND seal_token<>admission_token),
  pause_digest TEXT NOT NULL CHECK(length(pause_digest)=64 AND pause_digest NOT GLOB ''*[^a-f0-9]*''),
  projection_manifest TEXT NOT NULL CHECK(length(projection_manifest)<=524288 AND json_valid(projection_manifest)
    AND json_type(projection_manifest)=''array'' AND json_array_length(projection_manifest) BETWEEN 2 AND 502),
  manifest_digest TEXT NOT NULL CHECK(length(manifest_digest)=64 AND manifest_digest NOT GLOB ''*[^a-f0-9]*''),
  provider_digest TEXT NOT NULL CHECK(length(provider_digest)=64 AND provider_digest NOT GLOB ''*[^a-f0-9]*''),
  proof_digest TEXT NOT NULL UNIQUE CHECK(length(proof_digest)=64 AND proof_digest NOT GLOB ''*[^a-f0-9]*''),
  verified_at TEXT NOT NULL CHECK(strftime(''%Y-%m-%dT%H:%M:%fZ'',verified_at) IS verified_at)
) STRICT'),
 ('view','serial_pilot_release_b_final_proof_projection_members','serial_pilot_release_b_final_proof_projection_members',
  'CREATE VIEW serial_pilot_release_b_final_proof_projection_members AS
SELECT p.round_id,0 AS ordinal,p.spreadsheet_id,p.expense_id AS entity_id,''DAILY'' AS projection,p.daily_sheet_id AS sheet_id,
  p.daily_sheet_name AS sheet_name,p.source_version,p.source_revision,p.source_digest,p.claim_token AS operation_token,
  p.target_row,p.before_rows,p.before_columns AS width,p.marker,p.payload_digest,p.prepare_token,p.dispatch_token,p.request_digest,
  r.preimage_digest,r.proof_digest,r.verified_at
FROM serial_pilot_release_b_daily_proof_intents p
JOIN serial_pilot_release_b_daily_proofs r ON r.round_id=p.round_id AND r.dispatch_token=p.dispatch_token
  AND r.verified_at=p.projection_updated_at
JOIN serial_pilot_release_b_daily_verification_grants g ON g.grant_digest=r.grant_digest AND g.round_id=p.round_id
  AND g.dispatch_token=p.dispatch_token AND g.request_digest=p.request_digest
  AND p.prepared_at<=r.verified_at AND g.approved_at<=r.verified_at AND r.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR r.verified_at<=g.revoked_at)
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=''EXPENSE'' AND i.entity_id=p.expense_id
  AND i.projection=''DAILY'' AND i.sheet_id=p.daily_sheet_id AND i.sheet_name=p.daily_sheet_name AND i.source_version=p.source_version
  AND i.source_digest=p.source_digest AND i.preimage_width=p.before_columns AND i.preimage_digest=r.preimage_digest AND i.created_at=r.verified_at
WHERE p.projection_state=''VERIFIED''
UNION ALL
SELECT p.round_id,1,p.spreadsheet_id,p.expense_id,''EXPENSE_RAW'',p.raw_sheet_id,p.raw_sheet_name,p.source_version,p.source_revision,
  p.source_digest,p.raw_operation_token,d.target_row,d.before_rows,26,d.marker,d.payload_digest,d.prepare_token,s.dispatch_token,
  d.request_digest,r.preimage_digest,r.proof_digest,r.verified_at
FROM serial_pilot_release_b_final_admission_plans p
JOIN serial_pilot_release_b_raw_proofs r ON r.round_id=p.round_id AND r.proof_digest=p.raw_proof_digest
JOIN serial_pilot_release_b_raw_ledger_preparations d ON d.round_id=p.round_id AND d.prepare_token=r.prepare_token AND d.request_digest=r.request_digest
JOIN serial_pilot_release_b_raw_ledger_spends s ON s.round_id=p.round_id AND s.prepare_token=d.prepare_token AND s.dispatch_token=r.dispatch_token
  AND s.request_digest=r.request_digest AND d.prepared_at<=s.started_at AND s.started_at<=r.verified_at
JOIN continuous_ledger_write_evidence w ON w.spreadsheet_id=p.spreadsheet_id AND w.entity_id=p.expense_id AND w.projection=''EXPENSE_RAW''
  AND w.operation_kind=''CONFIRM'' AND w.sheet_id=p.raw_sheet_id AND w.sheet_name=p.raw_sheet_name AND w.source_version=p.source_version
  AND w.operation_token=p.raw_operation_token AND w.marker=d.marker AND w.target_row=d.target_row AND w.before_rows=d.before_rows
  AND w.write_mode=d.write_mode AND w.before_digest=d.before_digest AND w.payload_digest=d.payload_digest AND w.created_at=d.prepared_at
JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.sheet_id=p.raw_sheet_id AND m.entity_id=p.expense_id
  AND m.source_version=p.source_version AND m.operation_token=p.raw_operation_token AND m.marker=d.reservation_marker AND m.created_at=d.prepared_at
JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=''EXPENSE'' AND i.entity_id=p.expense_id
  AND i.projection=''EXPENSE_RAW'' AND i.sheet_id=p.raw_sheet_id AND i.sheet_name=p.raw_sheet_name AND i.source_version=p.source_version
  AND i.source_digest=p.source_digest AND i.preimage_width=26 AND i.preimage_digest=r.preimage_digest AND i.created_at=r.verified_at
UNION ALL
SELECT p.round_id,p.stage_index+1,p.spreadsheet_id,p.expense_id||''|''||p.item_id,''DETAIL'',p.detail_sheet_id,p.detail_sheet_name,
  p.source_version,p.source_revision,p.source_digest,p.operation_token,d.target_row,d.before_rows,26,d.marker,d.payload_digest,
  d.prepare_token,r.dispatch_token,d.request_digest,r.preimage_digest,r.proof_digest,r.verified_at
FROM serial_pilot_release_b_final_admission_detail_witnesses p
JOIN serial_pilot_release_b_detail_proofs r ON r.operation_token=p.operation_token AND r.round_id=p.round_id
  AND r.stage_index=p.stage_index AND r.item_id=p.item_id AND r.proof_digest=p.proof_digest
JOIN serial_pilot_release_b_detail_ledger_preparations d ON d.operation_token=p.operation_token AND d.round_id=p.round_id
  AND d.stage_index=p.stage_index AND d.prepare_token=r.prepare_token AND d.request_digest=r.request_digest'),
 ('view','serial_pilot_release_b_final_proof_manifests','serial_pilot_release_b_final_proof_manifests',
  'CREATE VIEW serial_pilot_release_b_final_proof_manifests AS
SELECT n.round_id,n.operation_token,
  (SELECT json_group_array(json_array(m.ordinal,m.entity_id,m.projection,m.sheet_id,m.sheet_name,m.source_version,m.source_revision,
       m.source_digest,m.operation_token,m.target_row,m.before_rows,m.width,m.marker,m.payload_digest,m.prepare_token,
       m.dispatch_token,m.request_digest,m.preimage_digest,m.proof_digest) ORDER BY m.ordinal)
   FROM serial_pilot_release_b_final_proof_projection_members m
   WHERE m.round_id=n.round_id AND m.spreadsheet_id=b.spreadsheet_id
     AND m.source_version=b.source_version AND m.source_revision=b.source_revision
   HAVING count(*)=n.item_count+2 AND count(DISTINCT m.ordinal)=count(*) AND min(m.ordinal)=0
     AND max(m.ordinal)=n.stage_index AND max(m.verified_at)<=n.admitted_at) AS projection_manifest
FROM serial_pilot_release_b_final_admissions n JOIN serial_pilot_release_b_reservations b ON b.round_id=n.round_id'),
 ('view','serial_pilot_release_b_final_proof_scope','serial_pilot_release_b_final_proof_scope',
  'CREATE VIEW serial_pilot_release_b_final_proof_scope AS
SELECT p.*
FROM serial_pilot_release_b_final_pause_positive p
JOIN serial_pilot_rounds r ON r.round_id=p.round_id AND r.state=''OPEN''
JOIN serial_pilot_release_round_scopes round_scope ON round_scope.round_id=p.round_id AND round_scope.spreadsheet_id=p.spreadsheet_id
  AND round_scope.fingerprint=p.incident_fingerprint AND round_scope.source_revision=p.source_revision
JOIN stable_source_revision rev ON rev.singleton=1 AND rev.revision=p.source_revision
JOIN stable_sync_cutover source_cutover ON source_cutover.singleton=1 AND source_cutover.state=''ACTIVE''
JOIN expense_events e ON e.expense_id=p.expense_id AND e.version=1 AND e.status=''CONFIRMED''
  AND date(e.transaction_date,''+0 days'')=e.transaction_date AND substr(e.transaction_date,1,7)=p.posting_month
JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=p.spreadsheet_id AND post.expense_id=p.expense_id
JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=p.spreadsheet_id AND cut.state=''ACTIVE''
  AND cut.legacy_sheet_id=p.notice_sheet_id AND cut.legacy_sheet_name=p.notice_sheet_name
  AND cut.continuous_sheet_id=p.daily_sheet_id AND cut.continuous_sheet_name=p.daily_sheet_name
  AND cut.raw_sheet_id=p.raw_sheet_id AND cut.raw_sheet_name=p.raw_sheet_name
  AND cut.detail_sheet_id=p.detail_sheet_id AND cut.detail_sheet_name=p.detail_sheet_name
JOIN stable_recovery_epochs ep ON ep.epoch_id=p.epoch_id AND ep.spreadsheet_id=p.spreadsheet_id AND ep.state=''ARMED''
  AND ep.target_type=''EXPENSE'' AND ep.target_key=p.expense_id AND ep.target_version=p.source_version
JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=''EXPENSE'' AND j.entity_key=p.expense_id AND j.entity_version=p.source_version
  AND j.trace_id=p.trace_id AND j.status=''PROCESSING'' AND j.attempt_count=p.stage_index+2 AND j.last_error IS NULL AND j.next_attempt_at IS NULL
  AND j.lease_token=p.lease_token AND j.lease_until=p.lease_until AND j.updated_at=p.admitted_at
JOIN stable_workbook_claims c ON c.spreadsheet_id=p.spreadsheet_id AND c.operation_token=p.operation_token
  AND c.state=''HELD'' AND c.phase=''SERIAL_PILOT_ADOPTED'' AND c.review_reason IS NULL
  AND c.notice_stamp IS NULL AND c.notice_identity IS NULL AND c.updated_at=p.admitted_at
JOIN stable_recovery_operations o ON o.epoch_id=p.epoch_id AND o.operation_token=p.operation_token
  AND o.state=''ADMITTED'' AND o.admitted_at=p.admitted_at AND o.verified_at IS NULL
JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=p.spreadsheet_id
  AND pace.last_admission_ms=CAST(round(unixepoch(p.admitted_at,''subsec'')*1000) AS INTEGER)
  AND pace.window_minute=CAST(unixepoch(p.admitted_at)/60 AS INTEGER) AND pace.reserved_units BETWEEN 52 AND p.pacing_limit
WHERE p.source_version=1 AND p.posting_month=strftime(''%Y-%m'',''now'',''+7 hours'')
  AND p.plan_json=(SELECT json_group_array(item_id) FROM
    (SELECT item_id FROM expense_document_items WHERE expense_id=p.expense_id ORDER BY created_at,item_id LIMIT 501))
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_park_reservations WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=p.round_id)
  AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources pre WHERE pre.entity_type=''EXPENSE'' AND pre.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type=''EXPENSE'' AND other.entity_key=p.expense_id AND other.entity_version<>1)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name=''malipang-jobs''
    AND f.job_key IN (''EXPENSE:''||p.expense_id||'':1'',''EXPENSE:''||p.expense_id||'':2''))
  AND (SELECT count(*) FROM stable_projection_writes w WHERE w.spreadsheet_id=p.spreadsheet_id AND w.entity_type=''EXPENSE''
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))=p.item_count+2
  AND (SELECT count(*) FROM continuous_ledger_write_evidence e WHERE e.spreadsheet_id=p.spreadsheet_id
    AND (e.entity_id=p.expense_id OR substr(e.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))=p.item_count+1
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.status=''PROCESSING'' AND other.job_id<>p.job_id)
  AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status=''PROCESSING'')
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations w WHERE w.operation_token=p.operation_token)
  AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents w WHERE w.claim_token=p.operation_token OR w.entity_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_normal_notice_handoffs h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_final_notice_evidence h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches h WHERE h.spreadsheet_id=p.spreadsheet_id AND h.expense_id=p.expense_id)
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type=''EXPENSE''
    AND (w.entity_id=p.expense_id OR substr(w.entity_id,1,length(p.expense_id)+1)=p.expense_id||''|''))
  AND (SELECT count(*) FROM continuous_report_cutover_attempts report WHERE report.spreadsheet_id=p.spreadsheet_id
    AND report.stage IN (''VIEWS'',''DAILY_J'',''REPORTS'') AND report.state=''VERIFIED'')=3'),
 ('view','serial_pilot_release_b_final_proof_authority','serial_pilot_release_b_final_proof_authority',
  'CREATE VIEW serial_pilot_release_b_final_proof_authority AS
SELECT p.*,g.grant_digest AS final_proof_grant_digest,g.worker_version AS final_proof_worker,
  g.reader_digest AS final_proof_reader,g.external_fence_digest AS final_proof_fence
FROM serial_pilot_release_b_final_proof_scope p
JOIN serial_pilot_release_b_final_proof_grants g ON g.operation_token=p.operation_token AND g.round_id=p.round_id
  AND g.owner_grant_digest=p.owner_grant_digest AND g.admission_token=p.admission_token
  AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest
  AND p.pause_verified_at<=g.approved_at
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_grants other
    WHERE (other.operation_token=g.operation_token OR other.round_id=g.round_id)
    AND other.grant_digest<>g.grant_digest AND other.revoked_at IS NULL AND other.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now''))'),
 ('view','serial_pilot_release_b_final_proof_lineage','serial_pilot_release_b_final_proof_lineage',
  'CREATE VIEW serial_pilot_release_b_final_proof_lineage AS
SELECT p.*,q.seal_token,q.projection_manifest,q.manifest_digest,q.provider_digest,q.proof_digest,q.verified_at AS final_verified_at,
  g.grant_digest AS final_proof_grant_digest,g.worker_version AS final_proof_worker,
  g.reader_digest AS final_proof_reader,g.external_fence_digest AS final_proof_fence
FROM serial_pilot_release_b_final_pause_positive p
JOIN serial_pilot_release_b_final_proofs q ON q.operation_token=p.operation_token AND q.round_id=p.round_id
  AND q.admission_token=p.admission_token AND q.pause_digest=p.pause_digest
JOIN serial_pilot_release_b_final_proof_grants g ON g.grant_digest=q.grant_digest AND g.operation_token=p.operation_token
  AND g.round_id=p.round_id AND g.owner_grant_digest=p.owner_grant_digest AND g.admission_token=p.admission_token
  AND g.lease_token=p.lease_token AND g.plan_digest=p.plan_digest AND g.pause_digest=p.pause_digest
  AND p.pause_verified_at<=g.approved_at AND g.approved_at<=q.verified_at AND q.verified_at<g.expires_at
  AND (g.revoked_at IS NULL OR q.verified_at<=g.revoked_at)'),
 ('trigger','serial_pilot_release_b_final_proof_grant_guard','serial_pilot_release_b_final_proof_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_proof_grant_guard
BEFORE INSERT ON serial_pilot_release_b_final_proof_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR NEW.expires_at<=strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest
   OR ((g.operation_token=NEW.operation_token OR g.round_id=NEW.round_id)
     AND g.revoked_at IS NULL AND g.expires_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')))
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs q WHERE q.operation_token=NEW.operation_token OR q.round_id=NEW.round_id)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_scope p WHERE p.operation_token=NEW.operation_token AND p.round_id=NEW.round_id
   AND p.owner_grant_digest=NEW.owner_grant_digest AND p.admission_token=NEW.admission_token
   AND p.lease_token=NEW.lease_token AND p.plan_digest=NEW.plan_digest AND p.pause_digest=NEW.pause_digest
   AND p.pause_verified_at<=NEW.approved_at)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_manifests m WHERE m.round_id=NEW.round_id AND m.operation_token=NEW.operation_token
   AND length(m.projection_manifest)<=524288)
BEGIN SELECT RAISE(ABORT,''release B FINAL proof grant unverified''); END'),
 ('trigger','serial_pilot_release_b_final_proof_grant_update','serial_pilot_release_b_final_proof_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_proof_grant_update
BEFORE UPDATE ON serial_pilot_release_b_final_proof_grants
WHEN OLD.rowid<>NEW.rowid OR OLD.grant_digest<>NEW.grant_digest OR OLD.operation_token<>NEW.operation_token OR OLD.round_id<>NEW.round_id
 OR OLD.owner_grant_digest<>NEW.owner_grant_digest OR OLD.admission_token<>NEW.admission_token OR OLD.lease_token<>NEW.lease_token
 OR OLD.plan_digest<>NEW.plan_digest OR OLD.pause_digest<>NEW.pause_digest OR OLD.worker_version<>NEW.worker_version
 OR OLD.reader_digest<>NEW.reader_digest OR OLD.external_fence_digest<>NEW.external_fence_digest
 OR OLD.approved_at<>NEW.approved_at OR OLD.expires_at<>NEW.expires_at OR OLD.revoked_at IS NOT NULL
 OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
BEGIN SELECT RAISE(ABORT,''release B FINAL proof grant retained''); END'),
 ('trigger','serial_pilot_release_b_final_proof_grant_no_delete','serial_pilot_release_b_final_proof_grants',
  'CREATE TRIGGER serial_pilot_release_b_final_proof_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_proof_grants
BEGIN SELECT RAISE(ABORT,''release B FINAL proof grant retained''); END'),
 ('trigger','serial_pilot_release_b_final_proof_guard','serial_pilot_release_b_final_proofs',
  'CREATE TRIGGER serial_pilot_release_b_final_proof_guard
BEFORE INSERT ON serial_pilot_release_b_final_proofs
WHEN NEW.verified_at<>strftime(''%Y-%m-%dT%H:%M:%fZ'',''now'')
 OR EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs q WHERE q.rowid=NEW.rowid OR q.operation_token=NEW.operation_token
   OR q.round_id=NEW.round_id OR q.admission_token=NEW.admission_token OR q.grant_digest=NEW.grant_digest
   OR q.seal_token=NEW.seal_token OR q.proof_digest=NEW.proof_digest)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_integrity)
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_authority p WHERE p.operation_token=NEW.operation_token
   AND p.round_id=NEW.round_id AND p.admission_token=NEW.admission_token AND p.pause_digest=NEW.pause_digest
   AND p.final_proof_grant_digest=NEW.grant_digest AND p.item_count+2=json_array_length(NEW.projection_manifest))
 OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_manifests m WHERE m.round_id=NEW.round_id
   AND m.operation_token=NEW.operation_token AND m.projection_manifest=NEW.projection_manifest)
BEGIN SELECT RAISE(ABORT,''release B FINAL proof unverified''); END'),
 ('trigger','serial_pilot_release_b_final_proof_no_update','serial_pilot_release_b_final_proofs',
  'CREATE TRIGGER serial_pilot_release_b_final_proof_no_update
BEFORE UPDATE ON serial_pilot_release_b_final_proofs
BEGIN SELECT RAISE(ABORT,''release B FINAL proof immutable''); END'),
 ('trigger','serial_pilot_release_b_final_proof_no_delete','serial_pilot_release_b_final_proofs',
  'CREATE TRIGGER serial_pilot_release_b_final_proof_no_delete
BEFORE DELETE ON serial_pilot_release_b_final_proofs
BEGIN SELECT RAISE(ABORT,''release B FINAL proof retained''); END')
)
SELECT 1 AS verified
WHERE NOT EXISTS(SELECT 1 FROM expected e WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema s
  WHERE s.type=e.kind AND s.name=e.name AND s.tbl_name=e.subject AND s.sql=e.ddl));

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_final_proof_integrity AS
SELECT verified FROM serial_pilot_release_b_final_pause_integrity
WHERE EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_catalogue);
