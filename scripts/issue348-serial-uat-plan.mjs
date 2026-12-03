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
  ['cross-month', { B: 'VERIFIED', C: 'NOT_STARTED' }],
  ['worker-replaced', verified],
  ['worker-replaced-unreadable', held],
  ['many-detail', verified],
  ['four-statuses', { B: 'PARKED', C: 'VERIFIED', D: 'RECONCILE', E: 'NOT_STARTED' }],
]);

export const serialUatNamespace = 'malipang-issue348-serial-uat-v1';

export async function serialUatDigest(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function buildSerialUatFixture({ caseId, runId, month }) {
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
  const expenses = await Promise.all(['A', ...selectedRoles].map(async (role, index) => {
    const fixtureKey = `issue348_${(await serialUatDigest([schema, runId, caseId, month, role])).slice(0, 24)}`;
    const transactionDate = rollover ? closingDay : `${month}-15`;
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
  }));

  // Expected results describe the scenario. The provider supplies all actual receipts.
  const plan = {
    schema, runId, caseId, month, selectedRoles, expenses, expectedCategories: { ...categories },
    expectedSuccessorReservations: categories.C === 'VERIFIED' ? 1 : 0,
    ...(rollover ? { readbackMonth: firstNextMonth.slice(0, 7) } : {}),
  };
  return { planSha256: await serialUatDigest(plan), plan };
}
