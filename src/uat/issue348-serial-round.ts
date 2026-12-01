import type { SerialUatExpense } from '../../scripts/issue348-serial-uat-plan.mjs';
import { readFailedDailyIncidentEvidence } from '../admin/exact-daily-proof-evidence';
import { verifiedHeldDailyGuard } from '../admin/exact-daily-settlement';
import { pilotUuid } from '../admin/serial-pilot-identity';
import { openSerialRound, readSerialRound, serialSelectionGuard } from '../admin/serial-round-store';
import { confirmedUatExpenseGuard, serialUatExpenseIdentity, serialUatExpenseProof } from './issue348-serial-seed';

interface FixtureRound {
  db: D1Database;
  workbook: string;
  namespace: string;
  roundId: string;
  expenses: SerialUatExpense[];
  fingerprint: string;
  preimageDigest: string | null;
}

interface Member {
  role: string;
  expenseId: string;
  jobId: string;
}

interface OpenReceipt {
  state: 'OPEN' | 'CLOSED';
  roundId: string;
  members: Member[];
}

export async function controlUatFixtureRound(input: FixtureRound, readiness?: D1PreparedStatement
): Promise<{ receipt: OpenReceipt } | { error: string }> {
  const { db, workbook, namespace, roundId, expenses, fingerprint, preimageDigest } = input;
  const fixture = await Promise.all(expenses.map(async expense => ({
    role: expense.role, ...await serialUatExpenseIdentity(namespace, roundId, expense),
  })));
  // Resolve the original immutable outbox IDs whether the round is starting
  // now or being observed after a process or Worker has been replaced.
  const mappingSql = `SELECT json_extract(f.value,'$.role') AS role, p.expense_id AS expenseId, j.job_id AS jobId
    FROM json_each(?) f JOIN continuous_daily_post_cutover_expenses p
      ON p.spreadsheet_id=? AND p.expense_id=json_extract(f.value,'$.expenseId')
    JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_key=p.expense_id AND j.entity_version=1
      AND j.trace_id=json_extract(f.value,'$.traceId') AND j.serial_provenance_version=1
    ORDER BY f.key`;
  const args = [JSON.stringify(fixture), workbook];
  const mapping = await db.prepare(mappingSql).bind(...args).all<Member>();
  const members = mapping.results;
  if (!mapping.success || !members || members.length !== fixture.length || members[0]?.role !== 'A' ||
      members.some(({ role, expenseId, jobId }, i) => !pilotUuid.test(jobId) || fixture[i]?.role !== role || fixture[i]?.expenseId !== expenseId) ||
      new Set(members.map(row => row.jobId)).size !== members.length) return { error: 'FIXTURE_UNVERIFIED' };
  const [origin, ...selected] = members;
  if (!origin || !selected.length) return { error: 'FIXTURE_UNVERIFIED' };
  if (preimageDigest !== null) {
    const pin = await db.prepare(`SELECT preimage_digest FROM stable_expense_projection_preimages
      WHERE spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection='DAILY' AND source_version=1`)
      .bind(workbook, origin.expenseId).first<{ preimage_digest: string }>();
    if (pin?.preimage_digest !== preimageDigest) return { error: 'ORIGIN_UNVERIFIED' };
  }
  const jobs = selected.map(row => row.jobId);
  const matchingReceipt = async (snap: Awaited<ReturnType<typeof readSerialRound>>): Promise<OpenReceipt | null> => {
    if (!snap || (snap.round.state !== 'OPEN' && snap.round.state !== 'CLOSED') || snap.round.recovery_of !== null ||
        snap.binding?.spreadsheet_id !== workbook || snap.binding.fingerprint !== fingerprint ||
        snap.round.selected_count !== jobs.length || snap.items.length !== jobs.length ||
        snap.items.some((item, index) => item.ordinal !== index || item.job_id !== jobs[index])) return null;
    // The isolated close retains its own result ledger so the canonical draft
    // barriers still apply. Older UAT schemas have no close ledger.
    const closeInstalled = snap.round.state === 'OPEN' && await db.prepare(
      "SELECT 1 AS installed FROM sqlite_schema WHERE type='table' AND name='issue348_uat_round_closes'",
    ).first();
    const closed = closeInstalled && await db.prepare(`SELECT 1 AS closed FROM issue348_uat_round_closes
      WHERE round_id=? AND spreadsheet_id=? AND fingerprint=? AND member_expenses=json(?)`)
      .bind(roundId, workbook, fingerprint, JSON.stringify(selected.map(member => member.expenseId))).first();
    return { state: closed ? 'CLOSED' : snap.round.state, roundId, members: selected };
  };

  const previous = await readSerialRound(db, roundId);
  if (previous || !readiness) {
    const receipt = await matchingReceipt(previous);
    return receipt ? { receipt } : { error: 'OPEN_UNVERIFIED' };
  }

  const evidence = await readFailedDailyIncidentEvidence({ DB: db, GOOGLE_SPREADSHEET_ID: workbook }, fingerprint);
  if (!preimageDigest || evidence?.projection_state !== 'VERIFIED' || evidence.job_id !== origin.jobId || evidence.entity_id !== origin.expenseId) {
    return { error: 'ORIGIN_UNVERIFIED' };
  }
  const proof = verifiedHeldDailyGuard(evidence, preimageDigest);
  const held = db.prepare(`SELECT CASE WHEN ${proof.sql} THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...proof.args);
  const sameMapping = db.prepare(`SELECT CASE WHEN (SELECT json_group_array(jobId) FROM (${mappingSql}))=?
    THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args, JSON.stringify(members.map(row => row.jobId)));
  const sameSources = fixture.map((identity, i) => confirmedUatExpenseGuard(db,
    serialUatExpenseProof(workbook, namespace, expenses[i]!, identity)));
  const opened = await openSerialRound(db, roundId, null, new Date().toISOString(), jobs, { spreadsheetId: workbook, fingerprint },
    undefined, [readiness, held, sameMapping, ...sameSources, serialSelectionGuard(db, workbook, jobs)]);
  if (opened) return { receipt: { state: 'OPEN', roundId, members: selected } };
  // Only the sealed snapshot can resolve an ambiguous batch acknowledgement.
  const receipt = await matchingReceipt(await readSerialRound(db, roundId));
  return receipt ? { receipt } : { error: 'OPEN_UNVERIFIED' };
}
