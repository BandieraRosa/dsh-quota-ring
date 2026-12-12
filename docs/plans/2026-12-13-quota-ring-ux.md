# Placement-Aware Quota Indicator Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make provider quota readable in the selected-model trigger while ensuring every displayed value has a trustworthy freshness state.

**Architecture:** Keep the existing two-source browser store and Host proxy. Track source status independently, normalize raw provider snapshots, and format them in a small presentation module. Use the existing label slot's `placement` argument to control information density.

**Tech Stack:** React JSX, browser fetch, Cordis client slots, Node.js built-in test runner, esbuild.

---

### Task 1: Add failing store contract tests

**Files:**
- Create: `tests/store.test.js`
- Modify: `package.json`

**Steps:**
1. Add `"test": "node --test tests/*.test.js"`.
2. Create tests using `node:test` and `assert/strict`.
3. Test initial `loading`; successful provider snapshots; independent gateway/Bohrium failure; `ok:false`; stale values with preserved `updatedAt`; provider reconciliation; timeout recovery; hidden-document pause/resume.
4. Inject `fetchImpl`, clocks/timers, timeout, and a fake document rather than using real network or 30-second waits.
5. Run `npm test`; expect failure because the options and status contract do not exist.
6. Commit the tests after implementation makes them pass in Task 2.

### Task 2: Implement independent source state

**Files:**
- Modify: `src/client/store.js`
- Test: `tests/store.test.js`

**Steps:**
1. Extend `createQuotaStore(options)` with defaults for production and injectable test dependencies.
2. Add per-source `loading/ok/unavailable` state. Unknown providers resolve to `loading`, `unavailable`, or `unsupported` based on their owning source.
3. Normalize entries with `status`, raw quota/amount/expiry fields, `updatedAt`, and source ownership.
4. Treat non-2xx responses, invalid payloads, and `ok:false` as failed refreshes.
5. On source failure, mark only that source's existing entries `stale`; do not erase values or timestamps. On success, remove only stale entries owned by that source.
6. Add a 10-second request timeout and release `inflight` in `finally`.
7. Pause polling when hidden; resume with an immediate refresh. Make `stop()` remove listeners and timers.
8. Run `npm test`; all store tests must pass.
9. Commit `fix: keep provider quota freshness source-scoped`.

### Task 3: Add accessible placement-aware presentation

**Files:**
- Create: `src/client/quota-format.js`
- Create: `tests/quota-format.test.js`
- Modify: `src/client/QuotaRing.jsx`
- Modify: `src/client/index.jsx`

**Steps:**
1. Write failing formatting tests for ratio, remaining/total, amount-only, expiry, stale timestamps, loading, unavailable, and unsupported states.
2. Implement pure formatting with `Intl.NumberFormat`, `Intl.DateTimeFormat`, and `Intl.RelativeTimeFormat`; use tabular figures for compact values.
3. Pass `placement` from the slot into `QuotaRing`; show compact values for `trigger` and `menu`, ring only for `option`.
4. Wrap and truncate long model names while keeping the quota indicator non-shrinking.
5. Append expiry independently of ratio, preserve last-success timestamps on stale entries, and use state-specific copy.
6. Remove the ring animation. Use DSH theme variables with color fallbacks.
7. Mark SVG decorative when visible text carries the value; otherwise provide `role="img"` and an accessible label. Do not add nested controls.
8. Run `npm test`; all tests must pass.
9. Commit `feat: make selected provider quota glanceable`.

### Task 4: Strengthen offline verification and build

**Files:**
- Modify: `scripts/verify-client.mjs`
- Generate: `lib/client.js`, `lib/index.js`

**Steps:**
1. Extend the fake React renderer to assert model name preservation in every placement.
2. Assert trigger/menu contain compact quota and option does not duplicate it.
3. Assert stale and unsupported states do not claim zero quota.
4. Run `npm run build && npm test && npm run verify`; expect exit 0.
5. Inspect the generated diff and ensure credentials and upstream URLs other than existing endpoints were not introduced.
6. Commit `test: verify quota presentation across placements`.

### Task 5: Review and integrate

**Files:**
- Review all changes in the `quota-ring-ux` branch.

**Steps:**
1. Run a fresh code review focused on state correctness, React rendering, accessibility, and regressions.
2. Address every confirmed finding and rerun all tests.
3. Merge the reviewed branch into the plugin's `master` checkout without changing the running DSH process.
4. Report that DSH must reload/restart before evaluating the browser UI.
