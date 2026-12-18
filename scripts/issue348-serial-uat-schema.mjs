import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const barriers = [
  'serial_classification_not_ready',
  'serial_continuation_authorization_not_ready',
  'serial_continuation_completion_not_ready',
  'serial_continuation_permit_not_ready',
  'serial_continuation_session_not_ready',
  'serial_final_completion_not_ready',
  'serial_final_receipt_not_ready',
  'serial_job_provenance_not_ready',
  'serial_ledger_stage_not_ready',
  'serial_pilot_attested_handoff_not_ready',
  'serial_pilot_fence_not_ready',
  'serial_pilot_hold_not_ready',
  'serial_pilot_notice_release_not_ready',
  'serial_pilot_oracle_fence_not_ready',
  'serial_pilot_oracle_revoke_not_ready',
  'serial_pilot_verified_close_not_ready',
  'serial_source_provenance_not_ready',
];

function checkSchema() {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON');
    const applyLayer = directory => {
      const base = new URL(`../${directory}/`, import.meta.url);
      const files = readdirSync(base).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort();
      if (!files.length) throw Error(`ISSUE348_UAT_SCHEMA_EMPTY_LAYER ${directory}`);
      for (const file of files) db.exec(readFileSync(new URL(file, base), 'utf8'));
      return files.length;
    };

    const releaseMigrations = applyLayer('migrations');
    const draftMigrations = applyLayer('migrations-draft');
    const uatMigrations = applyLayer('migrations-uat');
    const getTrigger = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?");
    for (const barrier of barriers) {
      const statement = getTrigger.get(barrier)?.sql;
      if (!statement || !/\bRAISE\s*\(\s*ABORT\b/i.test(statement)) {
        throw Error(`ISSUE348_UAT_SCHEMA_BARRIER_MISSING ${barrier}`);
      }
    }

    const integrityRows = db.prepare('PRAGMA integrity_check').all();
    const foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all().length;
    if (integrityRows.length !== 1 || integrityRows[0].integrity_check !== 'ok' || foreignKeyViolations) {
      throw Error('ISSUE348_UAT_SCHEMA_INTEGRITY_FAILED');
    }
    return {
      releaseMigrations, draftMigrations, uatMigrations,
      closedBarriers: barriers.length, integrity: 'ok', foreignKeyViolations,
    };
  } finally {
    db.close();
  }
}

try {
  if (process.argv.length !== 2) throw Error('ISSUE348_UAT_SCHEMA_ARGUMENTS_UNSUPPORTED');
  console.log(JSON.stringify(checkSchema()));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
