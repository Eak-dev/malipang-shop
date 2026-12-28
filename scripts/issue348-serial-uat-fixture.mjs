import { pathToFileURL } from 'node:url';
import { buildSerialUatFixture } from './issue348-serial-uat-plan.mjs';

export { buildSerialUatFixture };

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const [runId, caseId, month, ...extra] = process.argv.slice(2);
    if (extra.length) throw Error('ISSUE348_UAT_FIXTURE_INPUT_INVALID');
    console.log(JSON.stringify(await buildSerialUatFixture({ caseId, runId, month }), null, 2));
  } catch {
    console.error('ISSUE348_UAT_FIXTURE_INPUT_INVALID');
    process.exitCode = 1;
  }
}
