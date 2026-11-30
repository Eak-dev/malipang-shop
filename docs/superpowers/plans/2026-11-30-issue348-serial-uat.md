# Issue #348 serial UAT implementation plan

> **For agentic workers:** Use Superpowers executing-plans and test-driven-development. Check each item against its evidence before marking it complete.

**Goal:** Run the five B → C acceptance cases in an isolated Worker, D1 and Google workbook using synthetic records, with a separately reproducible read-only review.

**Architecture:** Reuse the serial evidence, normal pilot and Sheets writer paths where their contracts match. Give UAT a dedicated Worker entry point and permanent run identities in D1 before allowing UAT mutations. Keep the draft barriers enabled until an explicitly isolated UAT protocol can prove the conditions each barrier protects.

**Tech stack:** Node.js 22, Wrangler, TypeScript, Workers, D1, Google Sheets API.

**Spec:** [Issue #348](https://github.com/Eak-dev/malipang-shop/issues/348) and [acceptance audit](../../ISSUE348_ACCEPTANCE_AUDIT_TH.md).

## Global constraints

- `DEV_OWNED` for changes to code and tests. The owner approved synthetic UAT resources and tests for #348. Production release and issue closure have separate gates.
- High risk for changes to write authority. Keep release migrations, Production deploy profiles and localhost mock gates outside the change. Use dedicated UAT bindings and credentials.
- Start from `9c79d9077c0d60e7d068836be1a7a0c93cbc6493` on `codex/issue348-serial-uat`, targeting `main`. Record actual source SHA for each UAT deployment.
- Read the system-flow overview, pages 3–8 and sequence 3–6. Update the affected flow, published diagrams, project context and operator documentation in the same change when runtime behavior changes.
- Keep local and live UAT evidence distinct. Do not store credentials, private resource IDs, real expense records or provider payloads in the repo.

## Review focus

- Unknown claim result or two runners with the same run key → one durable identity and no replay of SETTLE or OPEN.
- A different scope for an existing run key, Worker drift or changed binding → stop before any write and read the existing record.
- A Sheets mutation whose response cannot be recovered → retain the B claim and leave C unreserved until positive evidence is available.
- Many confirmed DETAIL stages, cross-month read and Worker replacement → distinguish progress from a stuck run and make the surviving identity recoverable.
- A duplicated/missing member, unexpected successor or incomplete evidence → independent result reconciliation fails closed.

### 1. Verify and extend the closed-barrier schema locally

- [x] Add `tests/issue348-serial-uat-schema.test.mjs` covering release-only separation, applying all draft layers to a clean release-shaped database, reapplying the UAT identity layer, preserving draft barriers, integrity and foreign keys, and immutable identity.
- [x] Add `migrations-uat/0001_issue348_serial_uat_round_identity.sql` with immutable `issue348_uat_round_identity(run_key, scope_sha256, round_id)` and collision guards. The run key and scope are lowercase SHA-256 strings. The Worker creates a UUID when it claims a new run key.
- [x] Add `scripts/issue348-serial-uat-schema.mjs` as the local schema check. Apply release, draft and identity layers in order to in-memory SQLite and report only counts plus integrity. Reject extra CLI arguments and any absent draft barrier. This command runs on SQLite in memory.
- [x] Verify the new suite and repo checks. Local full check passed 2,850 with six skipped and zero failures. Default and UAT Worker dry runs passed. Record the implications in the #348 acceptance audit.

### 2. Wire the isolated Worker and runner

- [x] Add the UAT identity entry point and a disabled Wrangler example with only a dedicated D1 binding. Test the default route and binding restrictions.
- [x] Implement atomic identity claim and read through the UAT Worker using `issue348_uat_round_identity`, including one-winner and lost-response tests.
- [x] Define the stable run key and case scope in `scripts/issue348-serial-uat-runner.mjs`. Test scope drift, lost response and the same identity across two runner processes. Keep Worker version and credentials out of the identity key.
- [x] Install only the independent identity table and its immutable triggers on the confirmed synthetic D1 UAT. Read back the exact columns and keep the release ledger and initial source counts intact.
- [x] Add an immutable D1 marker for the exact workbook and database, independent of the Worker version. Require its digest on identity reads and claims and reject an incorrectly bound or uninitialized D1 before writing.
- [x] Provision the workbook binding marker on the approved D1 UAT. Verify one matching marker, zero identity claims, and an unchanged release ledger and source row counts.
- [x] Install the twelve canonical serial draft migrations on the approved, empty D1 UAT. Check the binding and take a Time Travel bookmark before applying DDL. Read back all seventeen closed barriers, unchanged release and business counts, and zero activation or round rows. Leave all activation gates closed.
- [ ] Verify bindings and the restricted invoking path before deploying. Pin the deployed Worker separately on each serial mutating call.
- [ ] Wire the runner to the actual Worker stages and D1-backed round identity. Test replay after an uncertain SETTLE, OPEN, reservation or close. Preserve the existing mock-only and Production entry points.
  - [x] Wire and verify `SEED_FIXTURE` locally. Pin the Worker version for each role. Rebuild the known fixture from run UUID, case, and month. Match the claim, plan digest and physical binding before any insert and recheck them in the D1 batches. Require positive source provenance in the draft batch and positive outbox provenance in the confirmation batch. Retain exact identities on retry. Keep real provider guards closed until their separate UAT verification.
  - [x] Wire and verify `OPEN_ROUND` and `RECOVER_OPEN` on the isolated Worker locally. Link the retained A job to the fixture, verify its held DAILY preimage, and compare the complete ordered candidate list with the fixture's B-through-end mapping inside the opening transaction. Resolve an ambiguous open by reading the same snapshot. An empty observation never sends another mutating request.
  - [x] Set the `cross-month` fixture to one eligible Bangkok transaction month and specify a following readback month. For actual UAT, seal and reserve B in the original month, cross the boundary before readback and prove the read uses the reserved month. C is expected `NOT_STARTED` when it falls outside the current-month reservation gate. Test the timing and durable end-state on the real services.
  - [x] Wire and verify local `INSPECT_ORIGIN`, `PROBE_ORIGIN`, `SETTLE_ORIGIN` and `RECOVER_SETTLE`. Use the canonical provider proof and require an unrevoked approval for the exact Worker version, UAT binding and service principal. Check D1 UTC before provider reads and in the settlement batch. Resolve a lost settlement acknowledgement with a read pinned to the original round, fingerprint and preimage.
  - [x] Install the empty UAT-only Worker approval table on the exact isolated D1. Grant a real approval only after independent review of the deployed version, its bindings and the evidence of writer isolation. A read or operator-supplied boolean does not establish writer isolation.
- [ ] Determine which guards need UAT-only activation by mapping their evidence requirements to the isolated provider protocol. Prove positive and negative cases before switching any guard. Cover the writer gate, in-flight ambiguity, safe hold, completion and result classification.
  - The current `CLOSE_MOCK_PARKED` path is limited to `APP_ENV=test` with mock classification enabled. The actual four-status case needs a separate evidence-backed close path for PARKED, VERIFIED, RECONCILE and NOT_STARTED. Test each positive predicate and ensure the real path rejects mock attestations.

### 3. Prepare the workbook and verify actual-service acceptance

- [x] Generate repeatable case inputs in `scripts/issue348-serial-uat-fixture.mjs`. Test separate acknowledged/unresolved outcomes, calendar rollover, B with twelve details, the four expected categories and stable SHA-256 for the same input.
- [x] Provide an offline D1 count checker in `scripts/issue348-serial-uat-results.mjs`. Reject missing, duplicate or unexpected outcomes and multiple edges from B. Document the separate Sheets evidence the reviewer must inspect.
- [x] Initialize DAILY helper formulas, month openings and the RAW/DETAIL carrier formulas in the approved UAT workbook. Verify the sheet time zone, formula readback and unique carrier markers through the Sheets API.
- [x] Align the UAT DAILY tab title with the canonical pilot and readback check. Verify the original tab ID, representative formulas, effective values, number formats and named notice ranges after the title change.
- [x] Set up synthetic legacy and combined-report tabs. Verify blank legacy month coverage for Nov 2026, Dec 2026 and Jan 2027 and report formula readback from Sheets.
- [x] Add the five auxiliary report tabs required by the canonical cutover planner. Validate their 250 exact synthetic preimages locally and via independent Sheets API readback.
- [x] Validate the two clean-report preimages and canonical postimages with a synthetic row in the approved spreadsheet. Restore the preimages and independently verify the temporary row is gone. The three D1 cutover receipts remain pending.
- [x] Read back the prepared ledgers on the approved workbook with the owner's Sheets access. Both 1,000-row grids matched 36,963 canonical carrier formulas and 1,998 distinct blank markers with no other effective row values. The two view formulas matched their canonical templates.
- [ ] Verify and adopt the already prepared `RAW`, `DETAIL` and two view tabs through the authorized UAT Worker before `DAILY_J` and `REPORTS`. Keep the production bootstrap contract for new sheets. Verify exact tab IDs, dimensions, row-bound marker uniqueness across both ledgers, all carrier formulas/effective values and both view formulas plus empty spills. Bind the canonical manifest to the observed markers and the workbook claim. Re-read metadata and authority before atomically recording `IN_FLIGHT` then `VERIFIED` under the same claim. Recover a lost acknowledgement from the same D1 journal. The readback path has no Sheets mutation.
  - [x] Implement the full template verifier and the bounded provider reader locally. Use response workbook/range identity, exact four destination grids, legacy source IDs, exact formulas and full effective readback. Fail closed on dependencies, header or metadata drift and recheck authority for each read.
  - [x] Add a version-specific local approval for adopting prepared VIEWS. Pin the dedicated Sheets principal, physical binding, claim, and independently observed manifest digest. Keep the approval scoped to VIEWS. Check the held cutover marker and notice before and after reading. The read-only command returns a digest to pin on the write command.
  - [x] Record the canonical `VIEWS` attempt and adoption audit together on a fresh, same-claim D1 transaction. In the same batch recheck the active approval, binding and exact held cutover marker and claim. A lost ACK invokes D1-only recovery for the same claim and digest. Local fault tests cover competing writes, revocation during reads and at commit, manifest drift, rollback, and recovery with the flag off after replacing the Worker version.
  - [x] Install only the empty VIEWS approval and its audit safeguards on the approved D1 UAT after preserving Time Travel. Independently read back six triggers, all seventeen closed serial barriers, zero active claims, approvals and view receipts, and DB integrity.
  - [ ] Wire the private Worker and runner and exercise the existing `START` → `VIEWS` cutover flow in UAT after writer isolation is verified. Extend cutover only after proof of what the distinct `DAILY_J` and `REPORTS` stages may write, including the UAT notice sheet ID and authenticated release.
- [ ] Seed synthetic A, B and C with normal source and job provenance. Recheck the Sheets report manifest from the verified Worker. Keep an independent reader for ACL, D1, row and per-job count checks.
  - Local compatibility check: `confirmExpenseAtomically` with automatic outbox creates a `sync_` job ID that the sealed round rejects. Confirming a synthetic draft with automatic outbox off and using `ensureSheetSyncOutbox` separately produces one accepted UUID even across a replay. The UAT seeder can use these two existing operations under one durable case identity, with confirmation and outbox progress verified individually. Positive source and job provenance still need their UAT readiness proof.
- [ ] Confirm the approved Worker write role, dedicated Google service identity, trusted binding IDs, ACL, isolation and rollback path. Apply only to the approved UAT resources after local validation. Stop the UAT writer and preserve evidence if a result becomes uncertain.
- [ ] Run both success paths, provider-accepted/lost response, interruption and racing reservation, rollover, Worker replacement, and multiple DETAIL scenarios. Attach round/job/epoch and sanitized Sheets proof. Have an independent reviewer reconcile the four result classes and verify the documented next command.
  - The canonical opening fence rejects a new initial round after the workbook has a recorded initial handover. Prepare a clean isolated baseline and a case lifecycle before running the matrix. Archive and independently reconcile each case's D1/Sheets evidence before reusing a baseline, or use an approved fresh binding for the next case. Do not reset a case while its earlier requests or claims are unresolved.
- [ ] Review the final diff and update sequence, system-map views, `FINISH_PILOT`/`RUN_SERIAL` instructions and the acceptance audit. Record the exact deployed UAT SHA and what remains subject to the separate Production gate.
