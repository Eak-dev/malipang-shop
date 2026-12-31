// Runs the whole suite on the release schema alone (migrations/, what Production
// applies) and compares the failing tests with a reviewed list. Any failure not on
// the list, or a listed test that now passes, fails the check: nothing is skipped.
import {spawnSync} from 'node:child_process';
import {closeSync,mkdirSync,openSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const LIST=new URL('../tests/release-schema-expected-failures.json',import.meta.url);

const NOT_OK=/^\s*not ok \d+ - (.+?)(?: # (?:TODO|SKIP).*)?$/;
/** Names of every failing test or subtest in a TAP stream. */
export function failingNames(tap){
  const names=new Set();
  for(const line of tap.split('\n')){const m=NOT_OK.exec(line);if(m)names.add(m[1]);}
  return names;
}

/** Compares failures with the reviewed list; returns the problems found. */
export function compare(failing,expected){
  const unexpected=[...failing].filter(name=>!Object.hasOwn(expected,name)).sort();
  const stale=Object.keys(expected).filter(name=>!failing.has(name)).sort();
  return{unexpected,stale};
}


const TOTALS=['tests','pass','fail','cancelled','skipped','todo'];
/**
 * Decides a finished child run. The runner itself must have finished normally (no
 * spawn error, no signal, the exit status node --test gives for this failure count)
 * and printed complete, consistent totals before failure names are compared.
 */
export function judge({error,signal,status,tap},expected){
  const problems=[],totals={};
  if(error)problems.push('RUNNER_ERROR');
  if(signal)problems.push('RUNNER_SIGNAL');
  for(const key of TOTALS){
    const found=[...tap.matchAll(new RegExp(`^# ${key} (\\d+)$`,'gm'))];
    if(found.length!==1){problems.push('TOTALS_MISSING');break;}
    totals[key]=Number(found[0][1]);
  }
  if(!problems.includes('TOTALS_MISSING')){
    if(totals.pass+totals.fail+totals.cancelled+totals.skipped+totals.todo!==totals.tests)problems.push('TOTALS_INCONSISTENT');
    if(totals.cancelled!==0)problems.push('CANCELLED');
    if(totals.fail!==tap.split('\n').filter(line=>NOT_OK.test(line)).length)problems.push('FAIL_COUNT_MISMATCH');
    if(status!==(totals.fail>0?1:0))problems.push('EXIT_STATUS_UNEXPECTED');
  }
  const {unexpected,stale}=compare(failingNames(tap),expected);
  if(unexpected.length)problems.push('UNEXPECTED_FAILURES');
  if(stale.length)problems.push('STALE_EXPECTED_FAILURES');
  return{problems,totals,unexpected,stale};
}

const roundParts = [
  'b-daily-raw', 'b-detail-close', 'c-handoff-raw', 'c-detail', 'c-recurring', 'c-final',
  'protected-c-raw-detail', 'protected-c-recurring-final',
];
const parts = [...roundParts, 'other'];
const roundFiles = new Map(roundParts.map(part => [part, `tests/issue348-round-${part}.test.mjs`]));

export function partitionFiles(files, part) {
  if (!parts.includes(part)) throw Error('unknown test part: ' + part);
  const remaining = new Set(files);
  for (const file of roundFiles.values()) {
    if (!remaining.delete(file)) throw Error('missing round test file: ' + file);
  }
  const selected = part === 'other' ? [...remaining] : [roundFiles.get(part)];
  if (!selected.length) throw Error('empty test part: ' + part);
  return selected;
}

function combine({suite, files, directory, identity, expected}) {
  const observed = new Set();
  for (const part of parts) {
    const report = JSON.parse(readFileSync(join(directory, `${suite}-${part}.json`), 'utf8'));
    if (report.part !== part || report.suite !== suite || report.identity !== identity ||
        JSON.stringify(report.files) !== JSON.stringify(partitionFiles(files, part)) ||
        !Number.isSafeInteger(report.tests) || report.tests < 1 || !Array.isArray(report.failures)) {
      throw Error('incomplete ' + suite + ' report: ' + part);
    }
    for (const name of report.failures) observed.add(name);
  }
  const {unexpected, stale} = compare(observed, expected);
  if (unexpected.length || stale.length) throw Error(JSON.stringify({unexpected, stale}));
  console.log(`${suite}: ${parts.length} parts, ${files.length} files, ${observed.size} reviewed expected failures`);
}

function runPart({suite, files, directory, identity, expected}, part) {
  const selected = part ? partitionFiles(files, part) : files;
  const label = `${suite}-${part ?? 'all'}`;
  const report = join(directory, label + '.json');
  const log = join(directory, label + '.tap');
  mkdirSync(directory, {recursive:true});
  rmSync(report, {force:true});
  console.log(`Running ${label}: ${selected.length} file(s). TAP log: ${log}`);
  const fd = openSync(log, 'w', 0o600);
  const env = {...process.env};
  if (suite === 'release-schema') env.MALIPANG_TEST_SCHEMA = 'release';
  else delete env.MALIPANG_TEST_SCHEMA;
  let run;
  try {
    run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...selected], {
      env, stdio:['ignore', fd, 'inherit'],
    });
  } finally {
    closeSync(fd);
  }
  const tap = readFileSync(log, 'utf8');
  const failures = [...failingNames(tap)];
  // Only the combined result can tell that an expected failure disappeared.
  const required = part ? Object.fromEntries(failures.filter(name => Object.hasOwn(expected, name))
    .map(name => [name, expected[name]])) : expected;
  const result = judge({...run, tap}, required);
  if (!result.totals.tests) result.problems.push('EMPTY_RUN');
  console.log(TOTALS.map(key => `# ${key} ${result.totals[key] ?? '?'}`).join('\n'));
  if (result.problems.length) {
    for (const name of result.unexpected) console.error('UNEXPECTED failure: ' + name);
    for (const name of result.stale) console.error('STALE expected failure: ' + name);
    throw Error(label + ': ' + result.problems.join(', '));
  }
  if (part) {
    const temporary = report + '.' + process.pid + '.tmp';
    writeFileSync(temporary, JSON.stringify({suite, part, identity, files:selected, tests:result.totals.tests, failures}));
    renameSync(temporary, report);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const unit = args[0] === '--unit';
  if (unit) args.shift();
  const suite = unit ? 'unit' : 'release-schema';
  const [mode, part] = args;
  if (args.length === 1 && mode === '--list-parts') {
    console.log(JSON.stringify(parts));
  } else {
    if (args.length && !(mode === '--combine' && args.length === 1) &&
        !(mode === '--part' && args.length === 2 && (parts.includes(part) || part === 'round'))) {
      throw Error('use --list-parts, --combine, --part <name>, or no arguments');
    }
    const files = readdirSync(new URL('../tests/', import.meta.url)).filter(n => n.endsWith('.test.mjs'))
      .sort().map(n => 'tests/' + n);
    const expected = suite === 'unit' ? {} : JSON.parse(readFileSync(LIST, 'utf8')).failures;
    for (const [name, reason] of Object.entries(expected)) {
      if (typeof reason !== 'string' || reason.length < 10) throw Error('reason required for: ' + name);
    }
    let identity;
    if (process.env.GITHUB_RUN_ID) {
      if (!process.env.GITHUB_SHA) throw Error('GITHUB_SHA required for CI reports');
      identity = `${process.env.GITHUB_RUN_ID}/${process.env.GITHUB_SHA}`;
    } else {
      const revision = spawnSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'});
      if (revision.status !== 0) throw Error('cannot identify the revision for test results');
      identity = revision.stdout.trim();
    }
    const context = {
      suite, files, expected, identity,
      directory:process.env.TEST_PART_RESULTS || join('.wrangler', 'test-parts', identity),
    };
    if (mode === '--combine') combine(context);
    else if (part === 'round') for (const name of roundParts) runPart(context, name);
    else runPart(context, part);
  }
}
