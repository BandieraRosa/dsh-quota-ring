# Model Multiplier Plugin Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Move credit-multiplier rendering into dsh-quota-ring, then deploy Agent2API without its server-side name suffix.

**Architecture:** Add a credential-scoped Host model-metadata proxy and a separate client pricing store, compose one model label, and independently build a native-name 3.6.9 gateway image for staged migration.

**Tech Stack:** React JSX, Node Host routes, DSH exact Fetch dispatcher, Node built-in tests, Rust/Cargo, Docker Compose.

---

### Task 1: Pricing grammar and client store

**Files:**
- Create: `src/client/pricing.js`
- Create: `src/client/pricing-store.js`
- Create: `tests/pricing.test.js`, `tests/pricing-store.test.js`

**Steps:**
1. Write failing tests for valid/invalid credits, x0, duplicate suffixes, unknown models, failed fetches, and preserving configured names.
2. Implement pure metadata/name formatting without touching model ids or using USD pricing to invent multipliers.
3. Test per-provider caching, on-demand loading, timeout and stale fallback, then implement with injectable fetch/clock for deterministic tests.
4. Commit `feat: parse native model multipliers`.

### Task 2: Credential-scoped Host metadata proxy

**Files:**
- Modify: `src/index.js`, `cordis.patch.yml`
- Test: `tests/host-models-route.test.js`

**Steps:**
1. Add tests using the real DSH HostConnectionService dispatcher: complete `/api/quota-ring/models?provider=...` path, provider allowlist, key selection, safe field projection, cache and error behavior.
2. Implement provider→credential-env configuration and 15-second request+body timeout. Do not return credentials or raw upstream errors.
3. Verify the existing balance route and all 25 existing tests remain green.
4. Commit `feat: expose scoped model metadata to plugin`.

### Task 3: Unified model label

**Files:**
- Modify: `src/client/index.jsx`, `scripts/verify-client.mjs`, `package.json`
- Test: placement and suffix behavior in existing verification

**Steps:**
1. Compose name/multiplier/ring through a single slot contributor with independent subscriptions.
2. Preserve placement-specific quota density, long-name truncation, accessible labels, and fallback names during loading/errors.
3. Extend the offline harness with metadata for native and already-suffixed names, x0, unknown metadata and long names.
4. Build and run all tests; commit `feat: render model multipliers in DSH`.

### Task 4: Native-name gateway image

**Files:**
- Modify only view.rs through `git revert b50ad86f` on upgrade-3.6.9
- Create: `/opt/ai-gateway/build/agent2api-server-369q-dsh{.sha256}`, `Dockerfile-369q-dsh`

**Steps:**
1. Confirm the DSH plugin is ready for migration, then revert only the server suffix patch locally; do not push.
2. Run release-only test compilation, catalog and http tests, then build release.
3. Build `aimodcc/agent2api:local-369q-dsh` from official 3.6.9 plus the new binary.
4. Extend the isolated smoke test for native names (no suffix), preserved credits/pricing, five plugins, quota and KeyScope.
5. Keep local-369q and local-368q unchanged as rollback assets.

### Task 5: Integrate, deploy and document

**Steps:**
1. Review and merge the plugin worktree to its master checkout; build production client/host artifacts.
2. Confirm plugin readiness with the real Host dispatcher before switching the gateway.
3. Switch only agent2api to local-369q-dsh; verify health, plugins, native names, credits/pricing, quota and a real permitted inference request.
4. On any failure, restore local-369q and/or the validated backup as appropriate.
5. Update README/MAINTENANCE with the new plugin responsibility, image identity, hashes and rollback instructions.
6. Ask the user to restart/reload DSH for visual confirmation; do not claim an unobserved browser result.
