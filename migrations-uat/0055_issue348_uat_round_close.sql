-- UAT result history is independent of the canonical draft close gates.
-- A close seals the observation and new reservations while retaining claims.
-- Current classifications are shared by the Worker read and the insert guard.
CREATE VIEW IF NOT EXISTS issue348_uat_round_member_evidence AS
WITH transfer AS (
      SELECT t.round_id,b.job_id AS predecessor,c.job_id AS successor,t.proof_sha256 AS parked_proof,b.source_revision
      FROM issue348_uat_parked_b_transfers t
      JOIN issue348_uat_parked_b_transfer_grants permit ON permit.grant_id=t.grant_id
      JOIN issue348_uat_binding_guard guard ON guard.singleton=1 AND guard.binding_sha256=permit.binding_sha256
      JOIN serial_pilot_reservation_snapshots b ON b.audit_id=t.b_audit_id AND b.round_id=t.round_id
      JOIN serial_pilot_reservation_snapshots c ON c.audit_id=t.c_audit_id AND c.round_id=t.round_id
      JOIN stable_recovery_epochs prior ON prior.epoch_id=b.epoch_id AND prior.state='CLOSED'
      JOIN sync_jobs j ON j.job_id=b.job_id AND j.status='REVIEW' AND j.last_error='SERIAL_PILOT_B_REVIEW'
        AND j.attempt_count=0 AND j.serial_lease_generation=0 AND j.lease_token IS NULL AND j.lease_until IS NULL
      UNION ALL
      SELECT r.round_id,permit.predecessor_job_id,c.job_id,NULL,NULL
      FROM issue348_uat_c_reservations r
      JOIN issue348_uat_c_reservation_grants permit ON permit.grant_id=r.grant_id
      JOIN issue348_uat_binding_guard guard ON guard.singleton=1 AND guard.binding_sha256=permit.binding_sha256
      JOIN serial_pilot_reservation_snapshots c ON c.audit_id=r.successor_audit_id AND c.round_id=r.round_id AND c.job_id=permit.successor_job_id
    ), final AS (
      SELECT born.round_id,born.job_id,step.epoch_id,receipt.operation_token,receipt.proof_sha256,approval.worker_version,proof.source_revision
      FROM issue348_uat_b_final_closes receipt
      JOIN issue348_uat_b_final_close_grants grant ON grant.grant_id=receipt.grant_id
      JOIN issue348_uat_binding_guard guard ON guard.singleton=1 AND guard.binding_sha256=grant.binding_sha256
      JOIN issue348_uat_b_final_proofs proof ON proof.grant_id=grant.proof_grant_id
        AND proof.operation_token=receipt.operation_token AND proof.proof_sha256=receipt.proof_sha256
      JOIN issue348_uat_b_final_proof_grants approval ON approval.grant_id=proof.grant_id AND approval.binding_sha256=grant.binding_sha256
      JOIN issue348_uat_b_projection_steps step ON step.operation_token=receipt.operation_token
      JOIN issue348_uat_b_adoption_receipts born ON born.claim_token=step.daily_token AND born.epoch_id=step.epoch_id
      WHERE receipt.verified_at IS NOT NULL
      UNION ALL
      SELECT born.round_id,born.job_id,step.epoch_id,receipt.operation_token,receipt.proof_sha256,approval.worker_version,proof.source_revision
      FROM issue348_uat_c_final_closes receipt
      JOIN issue348_uat_c_final_close_grants grant ON grant.grant_id=receipt.grant_id
      JOIN issue348_uat_binding_guard guard ON guard.singleton=1 AND guard.binding_sha256=grant.binding_sha256
      JOIN issue348_uat_c_final_proofs proof ON proof.grant_id=grant.proof_grant_id
        AND proof.operation_token=receipt.operation_token AND proof.proof_sha256=receipt.proof_sha256
      JOIN issue348_uat_c_final_proof_grants approval ON approval.grant_id=proof.grant_id AND approval.binding_sha256=grant.binding_sha256
      JOIN issue348_uat_c_projection_steps step ON step.operation_token=receipt.operation_token
      JOIN issue348_uat_c_projection_roots born ON born.daily_token=step.daily_token AND born.epoch_id=step.epoch_id
        AND born.binding_sha256=grant.binding_sha256
      WHERE receipt.verified_at IS NOT NULL
    ), matched AS (
    SELECT i.round_id,i.ordinal,b.spreadsheet_id,b.fingerprint,guard.binding_sha256,
      j.entity_key AS expense_id,substr(e.transaction_date,1,7) AS fixture_month,
      i.job_id,j.status AS job_state,
      CASE WHEN transfer.source_revision=rev.revision THEN transfer.parked_proof END AS parked_proof,
      (j.lease_token IS NOT NULL OR j.lease_until IS NOT NULL) AS lease_present,
      CASE WHEN j.status='COMPLETED' AND j.last_error IS NULL AND epoch.state='COMPLETE' AND op.state='VERIFIED' AND final.source_revision=rev.revision AND j.lease_token IS NULL
        AND j.lease_until IS NULL AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.operation_token=final.operation_token)
        THEN final.proof_sha256 END AS final_proof,final.worker_version AS final_worker,
      transfer.successor,substr(s.transaction_date,1,7) AS reservation_month,
      (SELECT count(*) FROM serial_pilot_reservation_snapshots other WHERE other.round_id=i.round_id AND other.job_id=i.job_id) AS audit_count,
      rev.revision AS source_revision,
      s.epoch_id,
      (SELECT count(*) FROM stable_workbook_claims c WHERE c.spreadsheet_id=b.spreadsheet_id) AS claim_count,
      (SELECT json_array(c.operation_token,c.state,c.phase,c.notice_stamp,c.notice_identity,c.updated_at,c.review_reason)
       FROM stable_workbook_claims c WHERE c.spreadsheet_id=b.spreadsheet_id) AS claim_identity,
      EXISTS(SELECT 1 FROM admin_audit a WHERE a.id=s.audit_id AND a.action='ISSUE296_PAUSED_NOTICE_HANDOVER') AS b_reserved,
      (SELECT p.projection FROM stable_projection_writes p
       JOIN stable_recovery_operations operation ON operation.operation_token=p.operation_token AND operation.epoch_id=s.epoch_id
       WHERE p.spreadsheet_id=b.spreadsheet_id AND p.entity_type='EXPENSE' AND (p.entity_id=j.entity_key OR
         substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|') AND p.state<>'VERIFIED'
       ORDER BY p.updated_at DESC,p.projection,p.entity_id LIMIT 1) AS uncertain_projection,
      (j.status='PENDING' AND j.attempt_count=0 AND j.serial_provenance_version=1 AND j.serial_lease_generation=0
       AND j.lease_token IS NULL AND j.lease_until IS NULL AND s.audit_id IS NULL
       AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs other WHERE other.target_type=j.entity_type AND other.target_key=j.entity_key)
       AND NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type=j.entity_type AND
         (p.entity_id=j.entity_key OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))
       AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p WHERE p.entity_type=j.entity_type AND
         (p.entity_id=j.entity_key OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))
       AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations p WHERE
         p.entity_id=j.entity_key OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|')
       AND NOT EXISTS(SELECT 1 FROM sheet_row_index p WHERE
         p.entity_key=j.entity_key OR substr(p.entity_key,1,length(j.entity_key)+1)=j.entity_key||'|')
       AND NOT EXISTS(SELECT 1 FROM admin_audit a WHERE a.entity_key IN (j.job_id,j.entity_key))
       AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key='EXPENSE:'||j.entity_key||':1')
       AND NOT EXISTS(SELECT 1 FROM stable_expense_projection_preimages p WHERE p.entity_type=j.entity_type AND
         (p.entity_id=j.entity_key OR substr(p.entity_id,1,length(j.entity_key)+1)=j.entity_key||'|'))) AS fresh
    FROM serial_pilot_round_items i
    JOIN serial_pilot_rounds r ON r.round_id=i.round_id AND r.state='OPEN' AND r.recovery_of IS NULL
    JOIN serial_pilot_round_bindings b ON b.round_id=i.round_id
    JOIN issue348_uat_binding_guard guard ON guard.singleton=1
    JOIN stable_source_revision rev ON rev.singleton=1
    JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_version=1

    JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.status='CONFIRMED'
    LEFT JOIN serial_pilot_reservation_snapshots s ON s.round_id=i.round_id AND s.job_id=i.job_id AND s.spreadsheet_id=b.spreadsheet_id
    LEFT JOIN transfer ON transfer.round_id=i.round_id AND transfer.predecessor=i.job_id
    LEFT JOIN final ON final.round_id=i.round_id AND final.job_id=i.job_id AND final.epoch_id=s.epoch_id
    LEFT JOIN stable_recovery_epochs epoch ON epoch.epoch_id=s.epoch_id AND epoch.spreadsheet_id=b.spreadsheet_id
      AND epoch.target_type=j.entity_type AND epoch.target_key=j.entity_key AND epoch.target_version=j.entity_version
    LEFT JOIN stable_recovery_operations op ON op.operation_token=final.operation_token AND op.epoch_id=epoch.epoch_id
    )
    SELECT matched.*,
      CASE WHEN final_proof IS NOT NULL THEN 'VERIFIED'
           WHEN parked_proof IS NOT NULL THEN 'PARKED'
           WHEN fresh=1 THEN 'NOT_STARTED'
           ELSE 'RECONCILE' END AS category
    FROM matched;

CREATE TABLE IF NOT EXISTS issue348_uat_round_closes (
  round_id TEXT PRIMARY KEY NOT NULL REFERENCES issue348_uat_round_identity(round_id)
    REFERENCES serial_pilot_rounds(round_id),
  spreadsheet_id TEXT NOT NULL,
  binding_sha256 TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  fixture_month TEXT NOT NULL,
  member_expenses TEXT NOT NULL CHECK(json_valid(member_expenses)),
  evidence TEXT NOT NULL CHECK(json_valid(evidence)),
  closed_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_close_insert
BEFORE INSERT ON issue348_uat_round_closes
WHEN (SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN (
    'issue348_uat_round_close_insert','issue348_uat_round_close_no_update',
    'issue348_uat_round_close_no_delete','issue348_uat_round_close_no_reservation'))<>4
  OR EXISTS(SELECT 1 FROM issue348_uat_round_closes WHERE round_id=NEW.round_id OR rowid=NEW.rowid)
  OR NEW.closed_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now')
  -- SQLite and the Worker must interpret the same member and category values.
  OR EXISTS(SELECT 1 FROM json_tree(NEW.evidence) WHERE typeof(key)='text'
    GROUP BY parent,key HAVING count(*)>1)
  OR json_extract(NEW.evidence,'$.state') IS NOT 'CLOSED'
  OR json_extract(NEW.evidence,'$.roundId') IS NOT NEW.round_id
  OR NOT EXISTS(
    SELECT 1 FROM serial_pilot_rounds r
    JOIN serial_pilot_round_bindings b ON b.round_id=r.round_id
      AND b.spreadsheet_id=NEW.spreadsheet_id AND b.fingerprint=NEW.fingerprint
    JOIN issue348_uat_binding_guard g ON g.singleton=1 AND g.binding_sha256=NEW.binding_sha256
    JOIN issue348_uat_round_identity identity ON identity.round_id=r.round_id
    WHERE r.round_id=NEW.round_id AND r.state='OPEN' AND r.recovery_of IS NULL AND r.selected_count>0
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_results x WHERE x.round_id=r.round_id)
      AND json_extract(NEW.evidence,'$.selected') IS r.selected_count
      AND json_type(NEW.evidence,'$.members') IS 'array'
      AND json_array_length(NEW.evidence,'$.members')=r.selected_count
      AND json_type(NEW.member_expenses) IS 'array' AND json_array_length(NEW.member_expenses)=r.selected_count
  )
  OR EXISTS(
    SELECT 1 FROM json_each(NEW.evidence,'$.members') m
    LEFT JOIN serial_pilot_round_items i ON i.round_id=NEW.round_id AND i.ordinal=m.key
    LEFT JOIN issue348_uat_round_member_evidence current_member ON current_member.round_id=NEW.round_id
      AND current_member.ordinal=i.ordinal AND current_member.spreadsheet_id=NEW.spreadsheet_id
      AND current_member.expense_id=json_extract(NEW.member_expenses,'$['||m.key||']')
      AND current_member.fixture_month=NEW.fixture_month
    WHERE i.job_id IS NULL OR current_member.job_id IS NULL
      OR json_extract(m.value,'$.jobId') IS NOT i.job_id
      OR json_extract(m.value,'$.ordinal') IS NOT i.ordinal
      OR json_extract(m.value,'$.category') IS NOT current_member.category
      OR json_extract(m.value,'$.closedCategory') IS NOT current_member.category
      OR json_extract(m.value,'$.proofSha256') IS NOT coalesce(current_member.final_proof,current_member.parked_proof)
      OR json_extract(m.value,'$.proofWorkerVersion') IS NOT
        CASE WHEN current_member.category='VERIFIED' THEN current_member.final_worker END
      OR current_member.lease_present<>0
      OR (current_member.category='RECONCILE' AND (current_member.job_state<>'REVIEW' OR
        (current_member.audit_count<>0 AND NOT EXISTS(
          SELECT 1 FROM stable_workbook_claims claim JOIN stable_recovery_operations op
            ON op.operation_token=claim.operation_token AND op.epoch_id=current_member.epoch_id
          WHERE claim.spreadsheet_id=NEW.spreadsheet_id AND claim.state='REVIEW'
        ))))
      OR json_extract(m.value,'$.successorJobId') IS NOT (
        SELECT a.entity_key FROM admin_audit a WHERE a.action='ISSUE296_SERIAL_EXPENSE_HANDOVER'
          AND json_extract(a.before_json,'$.predecessorJobId')=i.job_id
          AND json_extract(a.after_json,'$.roundId')=NEW.round_id
      )
  )
  OR EXISTS(
    SELECT 1 FROM stable_workbook_claims claim
    WHERE claim.spreadsheet_id=NEW.spreadsheet_id AND (claim.state<>'REVIEW' OR NOT EXISTS(
      SELECT 1 FROM issue348_uat_round_member_evidence member
      JOIN stable_recovery_operations op ON op.epoch_id=member.epoch_id AND op.operation_token=claim.operation_token
      WHERE member.round_id=NEW.round_id AND member.spreadsheet_id=NEW.spreadsheet_id
    ))
  )
  OR EXISTS(
    SELECT 1 FROM json_each('["VERIFIED","PARKED","RECONCILE","NOT_STARTED"]') category
    WHERE json_extract(NEW.evidence,'$.counts.'||category.value) IS NOT (
      SELECT count(*) FROM json_each(NEW.evidence,'$.members') m
      WHERE json_extract(m.value,'$.category')=category.value
    )
  )
BEGIN SELECT RAISE(ABORT,'UAT round close scope or membership changed'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_close_no_update
BEFORE UPDATE ON issue348_uat_round_closes
BEGIN SELECT RAISE(ABORT,'UAT round close immutable'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_close_no_delete
BEFORE DELETE ON issue348_uat_round_closes
BEGIN SELECT RAISE(ABORT,'UAT round close retained'); END;

CREATE TRIGGER IF NOT EXISTS issue348_uat_round_close_no_reservation
BEFORE INSERT ON admin_audit
WHEN NEW.action IN ('ISSUE296_PAUSED_NOTICE_HANDOVER','ISSUE296_SERIAL_EXPENSE_HANDOVER')
  AND EXISTS(SELECT 1 FROM issue348_uat_round_closes c WHERE c.round_id=json_extract(NEW.after_json,'$.roundId'))
BEGIN SELECT RAISE(ABORT,'UAT round is closed to reservations'); END;

CREATE VIEW IF NOT EXISTS issue348_uat_round_results AS
SELECT c.round_id, json_extract(m.value,'$.jobId') AS job_id, CAST(m.key AS INTEGER) AS ordinal,
  json_extract(m.value,'$.category') AS category,
  coalesce(json_extract(m.value,'$.proofSha256'),json_extract(m.value,'$.missing')) AS evidence,
  json_extract(m.value,'$.successorJobId') AS successor_job_id
FROM issue348_uat_round_closes c, json_each(c.evidence,'$.members') m;
