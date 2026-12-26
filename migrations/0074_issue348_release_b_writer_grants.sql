-- The release B reservation is bound to an expiring exact owner grant.
-- Queue and abort/recovery integration are separate prerequisites for exposing
-- the write action. This migration does not remove 0073's provider fence.
CREATE TABLE IF NOT EXISTS serial_pilot_release_b_writer_grants (
  grant_digest TEXT PRIMARY KEY CHECK(length(grant_digest)=64 AND grant_digest NOT GLOB '*[^a-f0-9]*'),
  round_id TEXT NOT NULL,
  spreadsheet_id TEXT NOT NULL,
  incident_fingerprint TEXT NOT NULL CHECK(length(incident_fingerprint)=64 AND incident_fingerprint NOT GLOB '*[^a-f0-9]*'),
  origin_job_id TEXT NOT NULL,
  origin_claim_token TEXT NOT NULL,
  preimage_digest TEXT NOT NULL CHECK(length(preimage_digest)=64 AND preimage_digest NOT GLOB '*[^a-f0-9]*'),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  job_id TEXT NOT NULL,
  expense_id TEXT NOT NULL,
  source_version INTEGER NOT NULL CHECK(source_version=1),
  trace_id TEXT NOT NULL,
  posting_month TEXT NOT NULL CHECK(posting_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  worker_version TEXT NOT NULL CHECK(length(worker_version)=36),
  notice_sheet_id INTEGER NOT NULL CHECK(notice_sheet_id BETWEEN 0 AND 2147483647),
  notice_sheet_name TEXT NOT NULL CHECK(length(notice_sheet_name)>0 AND trim(notice_sheet_name)=notice_sheet_name),
  daily_sheet_id INTEGER NOT NULL CHECK(daily_sheet_id BETWEEN 0 AND 2147483647),
  daily_sheet_name TEXT NOT NULL CHECK(length(daily_sheet_name)>0 AND trim(daily_sheet_name)=daily_sheet_name),
  raw_sheet_id INTEGER NOT NULL CHECK(raw_sheet_id BETWEEN 0 AND 2147483647),
  raw_sheet_name TEXT NOT NULL CHECK(length(raw_sheet_name)>0 AND trim(raw_sheet_name)=raw_sheet_name),
  detail_sheet_id INTEGER NOT NULL CHECK(detail_sheet_id BETWEEN 0 AND 2147483647),
  detail_sheet_name TEXT NOT NULL CHECK(length(detail_sheet_name)>0 AND trim(detail_sheet_name)=detail_sheet_name),
  writer_digest TEXT NOT NULL CHECK(length(writer_digest)=64 AND writer_digest NOT GLOB '*[^a-f0-9]*'),
  external_fence_digest TEXT NOT NULL CHECK(length(external_fence_digest)=64 AND external_fence_digest NOT GLOB '*[^a-f0-9]*'),
  provider_proof_digest TEXT NOT NULL CHECK(length(provider_proof_digest)=64 AND provider_proof_digest NOT GLOB '*[^a-f0-9]*'),
  notice_style_digest TEXT NOT NULL CHECK(length(notice_style_digest)=64 AND notice_style_digest NOT GLOB '*[^a-f0-9]*'),
  approved_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',approved_at) IS approved_at),
  expires_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) IS expires_at AND expires_at>approved_at),
  revoked_at TEXT CHECK(revoked_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ',revoked_at) IS revoked_at AND revoked_at>=approved_at)),
  FOREIGN KEY(round_id,job_id) REFERENCES serial_pilot_round_items(round_id,job_id)
) STRICT;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_grant_insert
BEFORE INSERT ON serial_pilot_release_b_writer_grants
WHEN NEW.revoked_at IS NOT NULL OR NEW.approved_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  OR EXISTS(SELECT 1 FROM serial_pilot_release_b_writer_grants g WHERE g.rowid=NEW.rowid OR g.grant_digest=NEW.grant_digest)
BEGIN SELECT RAISE(ABORT,'release B writer grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_grant_immutable
BEFORE UPDATE OF rowid,_rowid_,oid,grant_digest,round_id,spreadsheet_id,incident_fingerprint,origin_job_id,origin_claim_token,
  preimage_digest,source_revision,job_id,expense_id,source_version,trace_id,posting_month,worker_version,
  notice_sheet_id,notice_sheet_name,daily_sheet_id,daily_sheet_name,raw_sheet_id,raw_sheet_name,detail_sheet_id,detail_sheet_name,
  writer_digest,external_fence_digest,provider_proof_digest,notice_style_digest,approved_at,expires_at
ON serial_pilot_release_b_writer_grants
BEGIN SELECT RAISE(ABORT,'release B writer grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_grant_revoke
BEFORE UPDATE OF revoked_at ON serial_pilot_release_b_writer_grants
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'release B writer grant retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_grant_no_delete
BEFORE DELETE ON serial_pilot_release_b_writer_grants
BEGIN SELECT RAISE(ABORT,'release B writer grant retained'); END;

-- A grant by itself grants nothing. Recheck the currently held A, sealed B
-- position, source/lease and named cutover tabs on every authority lookup.
CREATE VIEW IF NOT EXISTS serial_pilot_release_b_live_writer_grants AS
SELECT g.* FROM serial_pilot_release_b_writer_grants g
JOIN serial_pilot_release_round_held_origin a ON a.round_id=g.round_id AND a.state='OPEN'
  AND a.spreadsheet_id=g.spreadsheet_id AND a.fingerprint=g.incident_fingerprint
  AND a.incident_job_id=g.origin_job_id AND a.incident_token=g.origin_claim_token
  AND a.preimage_digest=g.preimage_digest AND a.revision=g.source_revision
JOIN serial_pilot_release_round_scopes scope ON scope.round_id=g.round_id AND scope.source_revision=g.source_revision
JOIN serial_pilot_round_items i ON i.round_id=a.round_id AND i.ordinal=0 AND i.job_id=g.job_id
JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_key=g.expense_id
  AND j.entity_version=g.source_version AND j.trace_id=g.trace_id AND j.status='PENDING' AND j.attempt_count=0
  AND j.last_error IS NULL AND j.lease_token IS NULL AND j.lease_until IS NULL
  AND (j.next_attempt_at IS NULL OR j.next_attempt_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status='CONFIRMED'
  AND length(e.transaction_date)=10 AND date(e.transaction_date,'+0 days')=e.transaction_date
  AND substr(e.transaction_date,1,7)=g.posting_month AND g.posting_month=strftime('%Y-%m','now','+7 hours')
JOIN continuous_daily_post_cutover_expenses p ON p.spreadsheet_id=a.spreadsheet_id AND p.expense_id=e.expense_id
JOIN continuous_daily_cutovers c ON c.spreadsheet_id=a.spreadsheet_id AND c.state='ACTIVE'
  AND c.legacy_sheet_id=g.notice_sheet_id AND c.legacy_sheet_name=g.notice_sheet_name
  AND c.continuous_sheet_id=g.daily_sheet_id AND c.continuous_sheet_name=g.daily_sheet_name
  AND c.raw_sheet_id=g.raw_sheet_id AND c.raw_sheet_name=g.raw_sheet_name
  AND c.detail_sheet_id=g.detail_sheet_id AND c.detail_sheet_name=g.detail_sheet_name
WHERE g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND a.incident_expense_id<>g.expense_id
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id=g.round_id)
  AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_retirements WHERE round_id=g.round_id)
  AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=g.expense_id
    AND other.entity_version<>g.source_version)
  AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs'
    AND f.job_key IN ('EXPENSE:'||g.expense_id||':1','EXPENSE:'||g.expense_id||':2'))
  AND NOT EXISTS(SELECT 1 FROM stable_projection_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=g.expense_id OR substr(w.entity_id,1,length(g.expense_id)+1)=g.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w WHERE w.entity_type='EXPENSE'
    AND (w.entity_id=g.expense_id OR substr(w.entity_id,1,length(g.expense_id)+1)=g.expense_id||'|'))
  AND NOT EXISTS(SELECT 1 FROM sheet_row_index si
    WHERE si.entity_key=g.expense_id OR substr(si.entity_key,1,length(g.expense_id)+1)=g.expense_id||'|')
  AND EXISTS(SELECT 1 FROM serial_pilot_release_b_grant_integrity);

-- Covers direct SQL and the runtime's checked INSERT within the 0073
-- transaction. Revocation or expiry winning the writer lock leaves A held.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_require_writer_grant
BEFORE INSERT ON serial_pilot_release_b_reservations
WHEN NOT EXISTS(
  SELECT 1 FROM serial_pilot_release_b_live_writer_grants g
  WHERE g.grant_digest=NEW.owner_grant_digest AND g.round_id=NEW.round_id AND g.spreadsheet_id=NEW.spreadsheet_id
    AND g.incident_fingerprint=NEW.incident_fingerprint AND g.origin_job_id=NEW.origin_job_id
    AND g.origin_claim_token=NEW.origin_claim_token AND g.preimage_digest=NEW.preimage_digest
    AND g.source_revision=NEW.source_revision AND g.job_id=NEW.job_id AND g.expense_id=NEW.expense_id
    AND g.source_version=NEW.source_version AND g.trace_id=NEW.trace_id AND g.posting_month=NEW.posting_month
    AND g.worker_version=NEW.worker_version AND g.notice_sheet_id=NEW.notice_sheet_id AND g.daily_sheet_id=NEW.daily_sheet_id
    AND g.raw_sheet_id=NEW.raw_sheet_id AND g.detail_sheet_id=NEW.detail_sheet_id AND g.writer_digest=NEW.writer_digest
    AND g.provider_proof_digest=NEW.provider_proof_digest AND g.notice_style_digest=NEW.notice_style_digest
)
BEGIN SELECT RAISE(ABORT,'release B reservation unverified'); END;

-- After the claim swap, use the immutable receipt as the grant's scope.
-- The live pre-swap authority view intentionally stops matching once A is gone.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_b_first_lease_writer_grant
BEFORE INSERT ON serial_pilot_release_b_first_leases
WHEN NOT EXISTS(
  SELECT 1 FROM serial_pilot_release_b_reservations b
  JOIN serial_pilot_release_b_writer_grants g ON g.grant_digest=b.owner_grant_digest
    AND g.round_id=b.round_id AND g.spreadsheet_id=b.spreadsheet_id AND g.job_id=b.job_id
    AND g.worker_version=b.worker_version AND g.writer_digest=b.writer_digest AND g.provider_proof_digest=b.provider_proof_digest
  WHERE b.round_id=NEW.round_id AND b.job_id=NEW.job_id AND b.epoch_id=NEW.epoch_id
    AND g.grant_digest=NEW.owner_grant_digest AND g.worker_version=NEW.worker_version AND g.writer_digest=NEW.writer_digest
    AND g.revoked_at IS NULL AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND EXISTS(SELECT 1 FROM serial_pilot_release_b_grant_integrity)
)
BEGIN SELECT RAISE(ABORT,'release B first lease writer grant unverified'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_b_grant_integrity AS
SELECT verified FROM serial_pilot_release_b_integrity
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND
  ((tbl_name='serial_pilot_release_b_writer_grants' AND name IN (
    'serial_pilot_release_b_grant_insert','serial_pilot_release_b_grant_immutable',
    'serial_pilot_release_b_grant_revoke','serial_pilot_release_b_grant_no_delete'))
   OR (tbl_name='serial_pilot_release_b_reservations' AND name='serial_pilot_release_b_require_writer_grant')
   OR (tbl_name='serial_pilot_release_b_first_leases' AND name='serial_pilot_release_b_first_lease_writer_grant')))=6;
