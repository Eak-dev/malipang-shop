import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let bundle;
export function workerBundle() {
  if (bundle) return bundle;
  const output = mkdtempSync(join(tmpdir(), 'issue348-worker-'));
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('../../node_modules/wrangler/bin/wrangler.js', import.meta.url)),
      'deploy', '--dry-run', '--config', fileURLToPath(new URL('../../wrangler.issue348-serial-uat.example.jsonc', import.meta.url)),
      '--outdir', output], { timeout: 20000, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
    bundle = readFileSync(join(output, 'issue348-serial-uat.js'), 'utf8');
    return bundle;
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}
