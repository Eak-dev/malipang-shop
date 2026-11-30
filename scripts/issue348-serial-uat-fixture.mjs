import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const schema = 'MALIPANG_ISSUE348_SERIAL_UAT_FIXTURE_V1';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const verified = { B: 'VERIFIED', C: 'VERIFIED' };
const held = { B: 'RECONCILE', C: 'NOT_STARTED' };
const cases = new Map([
  ['success', verified],
  ['safe-hold', { B: 'PARKED', C: 'VERIFIED' }],
  ['google-ack-lost', verified],
  ['google-ack-stays-unknown', held],
  ['runner-stops-after-b', verified],
  ['runner-stops-after-c', verified],
  ['successor-race', verified],
  ['cross-month', verified],
  ['worker-replaced', verified],
  ['worker-replaced-unreadable', held],
  ['many-detail', verified],
  ['four-statuses', { B: 'PARKED', C: 'VERIFIED', D: 'RECONCILE', E: 'NOT_STARTED' }],
]);

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function buildSerialUatFixture({ caseId, runId, month }) {
  const monthParts = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month ?? '');
  const year = Number(monthParts?.[1]);
  const monthNumber = Number(monthParts?.[2]);
  const categories = cases.get(caseId);
  if (!categories || !uuid.test(runId ?? '') || !monthParts || year < 1900 || year > 9998) {
    throw Error('ISSUE348_UAT_FIXTURE_INPUT_INVALID');
  }

  const rollover = caseId === 'cross-month';
  const closingDay = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  const firstNextMonth = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const selectedRoles = Object.keys(categories);
  const expenses = ['A', ...selectedRoles].map((role, index) => {
    const fixtureKey = `issue348_${fingerprint([schema, runId, caseId, month, role]).slice(0, 24)}`;
    const transactionDate = rollover ? (role === 'C' ? firstNextMonth : closingDay) : `${month}-15`;
    const detailCount = caseId === 'many-detail' ? ({ B: 12, C: 2 }[role] ?? 0) : 0;
    const details = Array.from({ length: detailCount }, (_, detailIndex) => {
      const amount = 1000 + 25 * detailIndex;
      return {
        fixtureKey: `${fixtureKey}_detail_${detailIndex + 1}`,
        description: `Synthetic #348 ${role} detail ${detailIndex + 1}`,
        quantity: 1,
        unit: 'item',
        unitPriceSatang: amount,
        lineTotalSatang: amount,
      };
    });
    return {
      role, fixtureKey, transactionDate,
      description: `Synthetic #348 expense ${role}`,
      amountSatang: details.length ? details.reduce((total, row) => total + row.lineTotalSatang, 0) : 1234 + index,
      paymentKey: 'transfer',
      sourceWallet: 'SHOP_BANK',
      category: 'ingredients',
      details,
    };
  });

  // Future UAT seeders can confirm these inputs via the normal producer. The
  // fixture describes expected results without manufacturing receipt evidence.
  const plan = {
    schema, runId, caseId, month, selectedRoles, expenses, expectedCategories: { ...categories },
    expectedSuccessorReservations: categories.C === 'VERIFIED' ? 1 : 0,
  };
  return { planSha256: fingerprint(plan), plan };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const [runId, caseId, month, ...extra] = process.argv.slice(2);
    if (extra.length) throw Error('ISSUE348_UAT_FIXTURE_INPUT_INVALID');
    console.log(JSON.stringify(buildSerialUatFixture({ caseId, runId, month }), null, 2));
  } catch {
    console.error('ISSUE348_UAT_FIXTURE_INPUT_INVALID');
    process.exitCode = 1;
  }
}
