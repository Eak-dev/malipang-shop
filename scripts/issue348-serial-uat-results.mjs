import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function unverified() {
  throw Error('ISSUE348_UAT_RESULT_UNVERIFIED');
}

export function checkSerialUatResults(snapshot, expected) {
  const { round, items, results, audit, predecessorJobId, expectedSuccessorJobId, expectedByJob } = snapshot ?? {};
  const { roundId, successorReservations } = expected ?? {};
  const selected = round?.selected_count;
  if (!uuid.test(roundId ?? '') || round?.round_id !== roundId || ![0, 1].includes(successorReservations) ||
      round.state !== 'CLOSED' || !Number.isInteger(selected) ||
      selected < 2 || selected > 100 || !Array.isArray(items) || items.length !== selected ||
      !Array.isArray(results) || results.length !== selected || !Array.isArray(audit) || audit.length >= selected ||
      !expectedByJob || typeof expectedByJob !== 'object' || Object.keys(expectedByJob).length !== selected) unverified();

  const selectedOrdinals = new Map();
  const ordinals = new Set();
  for (const item of items) {
    if (item?.round_id !== roundId || !uuid.test(item.job_id ?? '') || !Number.isInteger(item.ordinal) ||
        item.ordinal < 0 || item.ordinal >= selected || selectedOrdinals.has(item.job_id) || ordinals.has(item.ordinal)) unverified();
    selectedOrdinals.set(item.job_id, item.ordinal);
    ordinals.add(item.ordinal);
  }
  if (!selectedOrdinals.has(predecessorJobId) || !selectedOrdinals.has(expectedSuccessorJobId) ||
      selectedOrdinals.get(expectedSuccessorJobId) !== selectedOrdinals.get(predecessorJobId) + 1) unverified();

  const edges = new Map();
  for (const row of audit) {
    if (row?.round_id !== roundId || !selectedOrdinals.has(row.predecessor_job_id) || !selectedOrdinals.has(row.successor_job_id) ||
        selectedOrdinals.get(row.successor_job_id) !== selectedOrdinals.get(row.predecessor_job_id) + 1 ||
        edges.has(row.predecessor_job_id)) unverified();
    edges.set(row.predecessor_job_id, row.successor_job_id);
  }

  const counts = { VERIFIED: 0, PARKED: 0, RECONCILE: 0, NOT_STARTED: 0 };
  const counted = new Map();
  const reserved = new Set(edges.values());
  for (const row of results) {
    if (row?.round_id !== roundId || !selectedOrdinals.has(row.job_id) || counted.has(row.job_id) ||
        !Object.hasOwn(counts, row.category) || !Object.hasOwn(expectedByJob, row.job_id) || row.category !== expectedByJob[row.job_id] ||
        typeof row.evidence !== 'string' || !row.evidence.trim()) unverified();
    const auditedSuccessor = edges.get(row.job_id) ?? null;
    if (row.successor_job_id !== auditedSuccessor || (row.category === 'PARKED' && auditedSuccessor === null) ||
        (row.category === 'NOT_STARTED' && (reserved.has(row.job_id) || auditedSuccessor !== null))) unverified();
    counts[row.category]++;
    counted.set(row.job_id, row.category);
  }

  const observedSuccessorReservations = edges.has(predecessorJobId) ? 1 : 0;
  if (observedSuccessorReservations !== successorReservations ||
      (counted.get(expectedSuccessorJobId) === 'VERIFIED' && observedSuccessorReservations !== 1)) unverified();
  return {
    scope: 'D1_ROUND_COUNTS', selected, counts,
    predecessorCategory: counted.get(predecessorJobId), observedSuccessorReservations,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const [roundId, count, snapshotPath, ...extra] = process.argv.slice(2);
    if (!snapshotPath || extra.length || !['0', '1'].includes(count)) unverified();
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
    console.log(JSON.stringify(checkSerialUatResults(snapshot, { roundId, successorReservations: Number(count) })));
  } catch {
    console.error('ISSUE348_UAT_RESULT_UNVERIFIED');
    process.exitCode = 1;
  }
}
