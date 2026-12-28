-- The shared round records do not grant a Sheets write or a #296 reservation.
CREATE TABLE IF NOT EXISTS serial_pilot_rounds (
  round_id TEXT PRIMARY KEY,
  recovery_of TEXT REFERENCES serial_pilot_rounds(round_id),
  selected_count INTEGER NOT NULL CHECK(selected_count >= 0),
  state TEXT NOT NULL CHECK(state IN ('PREPARING', 'OPEN', 'CLOSED')),
  created_at TEXT NOT NULL,
  closed_at TEXT,
  reason TEXT,
  CHECK((state IN ('PREPARING', 'OPEN') AND closed_at IS NULL AND reason IS NULL) OR
        (state = 'CLOSED' AND closed_at IS NOT NULL AND reason IS NOT NULL AND length(reason) > 0))
);

CREATE TABLE IF NOT EXISTS serial_pilot_round_items (
  round_id TEXT NOT NULL REFERENCES serial_pilot_rounds(round_id),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  job_id TEXT NOT NULL,
  PRIMARY KEY(round_id, job_id), UNIQUE(round_id, ordinal)
);

CREATE TABLE IF NOT EXISTS serial_pilot_round_bindings (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_rounds(round_id),
  spreadsheet_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL CHECK(length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*')
);

CREATE TABLE IF NOT EXISTS serial_pilot_round_results (
  round_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('VERIFIED', 'PARKED', 'RECONCILE', 'NOT_STARTED')),
  evidence TEXT NOT NULL CHECK(length(evidence) > 0),
  successor_job_id TEXT,
  PRIMARY KEY(round_id, job_id),
  FOREIGN KEY(round_id, job_id) REFERENCES serial_pilot_round_items(round_id, job_id)
);

CREATE TRIGGER IF NOT EXISTS serial_pilot_round_insert BEFORE INSERT ON serial_pilot_rounds
 WHEN NEW.state <> 'PREPARING' OR EXISTS(SELECT 1 FROM serial_pilot_rounds WHERE rowid = NEW.rowid OR round_id = NEW.round_id)
   OR (NEW.recovery_of IS NOT NULL AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds WHERE round_id = NEW.recovery_of AND state = 'CLOSED'))
 BEGIN SELECT RAISE(ABORT, 'invalid round creation'); END;

-- The draft layer adds its own proof checks without replacing these transitions.
CREATE TRIGGER IF NOT EXISTS serial_pilot_round_members_sealed BEFORE UPDATE ON serial_pilot_rounds
 WHEN NEW.round_id IS NOT OLD.round_id OR NEW.recovery_of IS NOT OLD.recovery_of
   OR NEW.selected_count IS NOT OLD.selected_count OR NEW.created_at IS NOT OLD.created_at
   OR NOT ((OLD.state = 'PREPARING' AND NEW.state = 'OPEN' AND
            (SELECT count(*) FROM serial_pilot_round_items WHERE round_id = OLD.round_id) = OLD.selected_count)
        OR (OLD.state = 'OPEN' AND NEW.state = 'CLOSED' AND
            (SELECT count(*) FROM serial_pilot_round_results WHERE round_id = OLD.round_id) = OLD.selected_count))
 BEGIN SELECT RAISE(ABORT, 'invalid round transition'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_round_no_delete BEFORE DELETE ON serial_pilot_rounds
 BEGIN SELECT RAISE(ABORT, 'round retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_items_insert BEFORE INSERT ON serial_pilot_round_items
 WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_rounds WHERE round_id = NEW.round_id AND state = 'PREPARING' AND NEW.ordinal < selected_count)
   OR EXISTS(SELECT 1 FROM serial_pilot_round_items WHERE rowid = NEW.rowid OR (round_id = NEW.round_id AND (job_id = NEW.job_id OR ordinal = NEW.ordinal)))
 BEGIN SELECT RAISE(ABORT, 'invalid round item'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_items_no_update BEFORE UPDATE ON serial_pilot_round_items
 BEGIN SELECT RAISE(ABORT, 'round items immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_items_no_delete BEFORE DELETE ON serial_pilot_round_items
 BEGIN SELECT RAISE(ABORT, 'round items retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_bindings_insert BEFORE INSERT ON serial_pilot_round_bindings
 WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_rounds WHERE round_id = NEW.round_id AND state = 'PREPARING')
   OR EXISTS(SELECT 1 FROM serial_pilot_round_bindings WHERE rowid = NEW.rowid OR round_id = NEW.round_id)
 BEGIN SELECT RAISE(ABORT, 'invalid round binding'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_bindings_no_update BEFORE UPDATE ON serial_pilot_round_bindings
 BEGIN SELECT RAISE(ABORT, 'binding immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_bindings_no_delete BEFORE DELETE ON serial_pilot_round_bindings
 BEGIN SELECT RAISE(ABORT, 'binding retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_results_insert BEFORE INSERT ON serial_pilot_round_results
 WHEN NOT EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_round_items i ON i.round_id = r.round_id
                 WHERE r.round_id = NEW.round_id AND i.job_id = NEW.job_id AND r.state = 'OPEN')
   OR EXISTS(SELECT 1 FROM serial_pilot_round_results WHERE rowid = NEW.rowid OR (round_id = NEW.round_id AND job_id = NEW.job_id))
 BEGIN SELECT RAISE(ABORT, 'invalid round result'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_results_no_update BEFORE UPDATE ON serial_pilot_round_results
 BEGIN SELECT RAISE(ABORT, 'round results immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_results_no_delete BEFORE DELETE ON serial_pilot_round_results
 BEGIN SELECT RAISE(ABORT, 'round results retained'); END;

-- A release scope must be recorded before opening. Existing draft and #296
-- rows have no scope and are outside the release predicates below.
CREATE TABLE IF NOT EXISTS serial_pilot_release_round_scopes (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_round_bindings(round_id),
  spreadsheet_id TEXT NOT NULL CHECK(length(spreadsheet_id) BETWEEN 1 AND 256),
  fingerprint TEXT NOT NULL CHECK(length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
  source_revision INTEGER NOT NULL CHECK(source_revision >= 0)
);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_scope_insert BEFORE INSERT ON serial_pilot_release_round_scopes
 WHEN EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes WHERE rowid = NEW.rowid OR round_id = NEW.round_id)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_rounds r JOIN serial_pilot_round_bindings b ON b.round_id = r.round_id
                 JOIN stable_source_revision v ON v.singleton = 1
                 WHERE r.round_id = NEW.round_id AND r.state = 'PREPARING' AND r.selected_count <= 100
                   AND b.spreadsheet_id = NEW.spreadsheet_id AND b.fingerprint = NEW.fingerprint AND v.revision = NEW.source_revision)
 BEGIN SELECT RAISE(ABORT, 'invalid release round scope'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_scope_no_update BEFORE UPDATE ON serial_pilot_release_round_scopes
 BEGIN SELECT RAISE(ABORT, 'release round scope immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_scope_no_delete BEFORE DELETE ON serial_pilot_release_round_scopes
 BEGIN SELECT RAISE(ABORT, 'release round scope retained'); END;

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_integrity AS
 SELECT 1 AS verified WHERE (SELECT count(*) FROM sqlite_schema WHERE type = 'trigger' AND (
   (tbl_name = 'serial_pilot_rounds' AND name IN ('serial_pilot_round_insert', 'serial_pilot_round_members_sealed',
     'serial_pilot_round_no_delete', 'serial_pilot_release_close_guard'))
   OR (tbl_name = 'serial_pilot_round_items' AND name IN ('serial_pilot_items_insert', 'serial_pilot_items_no_update', 'serial_pilot_items_no_delete'))
   OR (tbl_name = 'serial_pilot_round_bindings' AND name IN ('serial_pilot_bindings_insert', 'serial_pilot_bindings_no_update', 'serial_pilot_bindings_no_delete'))
   OR (tbl_name = 'serial_pilot_round_results' AND name IN ('serial_pilot_results_insert', 'serial_pilot_results_no_update',
     'serial_pilot_results_no_delete', 'serial_pilot_release_reconcile_result'))
   OR (tbl_name = 'serial_pilot_release_round_scopes' AND name IN ('serial_pilot_release_scope_insert', 'serial_pilot_release_scope_no_update',
     'serial_pilot_release_scope_no_delete'))
   OR (tbl_name = 'serial_pilot_release_round_closes' AND name IN ('serial_pilot_release_receipt_insert', 'serial_pilot_release_receipt_no_update',
     'serial_pilot_release_receipt_no_delete', 'serial_pilot_release_receipt_seal'))
   OR (tbl_name = 'admin_audit' AND name = 'serial_pilot_release_late_reservation')
 )) = 22;

CREATE VIEW IF NOT EXISTS serial_pilot_release_round_ready AS
 SELECT s.round_id, s.spreadsheet_id, s.fingerprint, v.revision
 FROM serial_pilot_release_round_scopes s JOIN serial_pilot_rounds r ON r.round_id = s.round_id
 JOIN stable_source_revision v ON v.singleton = 1 AND v.revision >= s.source_revision
 WHERE r.state = 'OPEN'
   AND EXISTS(SELECT 1 FROM serial_pilot_release_round_integrity)
   AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id = s.spreadsheet_id)
   AND NOT EXISTS(SELECT 1 FROM serial_pilot_round_items i
     LEFT JOIN sync_jobs j ON j.job_id = i.job_id AND j.entity_type = 'EXPENSE' AND j.status = 'REVIEW'
       AND j.lease_token IS NULL AND j.lease_until IS NULL
     LEFT JOIN expense_events e ON e.expense_id = j.entity_key AND e.version = j.entity_version AND e.status = 'CONFIRMED'
     WHERE i.round_id = s.round_id AND (e.expense_id IS NULL OR EXISTS(SELECT 1 FROM stable_recovery_epochs ep
       WHERE ep.spreadsheet_id = s.spreadsheet_id AND ep.target_type = j.entity_type
         AND ep.target_key = j.entity_key AND ep.target_version = j.entity_version AND ep.state IN ('ARMED', 'REVIEW'))))
   AND NOT EXISTS(SELECT 1 FROM admin_audit a
     WHERE a.action IN ('ISSUE296_PAUSED_NOTICE_HANDOVER', 'ISSUE296_SERIAL_EXPENSE_HANDOVER')
       AND (CASE WHEN json_valid(a.after_json) THEN json_extract(a.after_json, '$.roundId') END = s.round_id
         OR (a.reason = s.fingerprint
             AND CASE WHEN json_valid(a.before_json) THEN json_extract(a.before_json, '$.book') END = s.spreadsheet_id
             AND EXISTS(SELECT 1 FROM serial_pilot_round_items i WHERE i.round_id = s.round_id
               AND (i.job_id = a.entity_key OR i.job_id = CASE WHEN json_valid(a.before_json) THEN json_extract(a.before_json, '$.predecessorJobId') END)))));

-- Inserting the close receipt generates all results and seals the round in the
-- same SQLite statement. An open round never persists a partial result set.
CREATE TABLE IF NOT EXISTS serial_pilot_release_round_closes (
  round_id TEXT PRIMARY KEY REFERENCES serial_pilot_release_round_scopes(round_id),
  source_revision INTEGER NOT NULL CHECK(source_revision >= 0),
  closed_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', closed_at) IS closed_at)
);

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_receipt_insert BEFORE INSERT ON serial_pilot_release_round_closes
 WHEN EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE rowid = NEW.rowid OR round_id = NEW.round_id)
   OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_ready WHERE round_id = NEW.round_id AND revision = NEW.source_revision)
 BEGIN SELECT RAISE(ABORT, 'release round close unverified'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_receipt_no_update BEFORE UPDATE ON serial_pilot_release_round_closes
 BEGIN SELECT RAISE(ABORT, 'release round close immutable'); END;
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_receipt_no_delete BEFORE DELETE ON serial_pilot_release_round_closes
 BEGIN SELECT RAISE(ABORT, 'release round close retained'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_reconcile_result BEFORE INSERT ON serial_pilot_round_results
 WHEN EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes WHERE round_id = NEW.round_id)
   AND (NEW.category <> 'RECONCILE' OR NEW.evidence <> 'UNVERIFIED' OR NEW.successor_job_id IS NOT NULL
        OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id = NEW.round_id))
 BEGIN SELECT RAISE(ABORT, 'release round result unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_close_guard BEFORE UPDATE OF state ON serial_pilot_rounds
 WHEN NEW.state = 'CLOSED' AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes WHERE round_id = OLD.round_id)
   AND (NEW.reason IS NOT (CASE WHEN OLD.selected_count = 0 THEN 'EMPTY_SELECTION' ELSE 'EVIDENCE_REQUIRED' END)
        OR NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_closes WHERE round_id = OLD.round_id AND closed_at = NEW.closed_at))
 BEGIN SELECT RAISE(ABORT, 'release round close unverified'); END;

CREATE TRIGGER IF NOT EXISTS serial_pilot_release_receipt_seal AFTER INSERT ON serial_pilot_release_round_closes
 BEGIN
   INSERT INTO serial_pilot_round_results(round_id, job_id, category, evidence, successor_job_id)
     SELECT round_id, job_id, 'RECONCILE', 'UNVERIFIED', NULL FROM serial_pilot_round_items WHERE round_id = NEW.round_id;
   UPDATE serial_pilot_rounds SET state = 'CLOSED', closed_at = NEW.closed_at,
     reason = CASE WHEN selected_count = 0 THEN 'EMPTY_SELECTION' ELSE 'EVIDENCE_REQUIRED' END
     WHERE round_id = NEW.round_id AND state = 'OPEN';
   SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'release round close unverified') END;
 END;

-- Legacy reservation evidence can omit roundId. Its workbook, fingerprint and
-- target or predecessor identify the same incident. Historical actions use separate types.
CREATE TRIGGER IF NOT EXISTS serial_pilot_release_late_reservation BEFORE INSERT ON admin_audit
 WHEN NEW.action IN ('ISSUE296_PAUSED_NOTICE_HANDOVER', 'ISSUE296_SERIAL_EXPENSE_HANDOVER')
   AND EXISTS(SELECT 1 FROM serial_pilot_release_round_scopes s JOIN serial_pilot_rounds r ON r.round_id = s.round_id
     WHERE r.state = 'CLOSED'
       AND (CASE WHEN json_valid(NEW.after_json) THEN json_extract(NEW.after_json, '$.roundId') END = s.round_id
         OR (NEW.reason = s.fingerprint
             AND CASE WHEN json_valid(NEW.before_json) THEN json_extract(NEW.before_json, '$.book') END = s.spreadsheet_id
             AND EXISTS(SELECT 1 FROM serial_pilot_round_items i WHERE i.round_id = s.round_id
               AND (i.job_id = NEW.entity_key OR i.job_id = CASE WHEN json_valid(NEW.before_json) THEN json_extract(NEW.before_json, '$.predecessorJobId') END)))))
 BEGIN SELECT RAISE(ABORT, 'release round is closed'); END;
