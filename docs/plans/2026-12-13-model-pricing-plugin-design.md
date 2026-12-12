# Move Model Multiplier Display into dsh-quota-ring

**Date:** 2026-12-13
**Status:** Approved by the user after comparing an independent plugin with integration into quota-ring.

## Goal

Render the credit multiplier in DSH's model label from upstream native metadata, then remove the Agent2API server-side name suffix patch without changing model IDs, inference routing, quota display, or credentials handling.

## Approaches considered

1. **Independent multiplier plugin:** cleaner package boundary, but both it and quota-ring need the single replacement-valued conversation.input.model.label slot. They would conflict or require a coordination layer.
2. **Integrate into quota-ring with independent pricing and quota modules (chosen):** one slot contributor composes name + multiplier + ring, while data fetching, caching and failure handling remain separate.
3. **Generate dynamic DSH provider model definitions:** rewrites llm-pi-ai configuration rather than presenting metadata at the existing UI seam. More invasive and unnecessary.

## Design

### Metadata and security

- Add a Host-owned exact Fetch route at the complete path `/api/quota-ring/models?provider=<id>`.
- Allow only the four configured Agent2API provider IDs: qoder, trae, workbuddy, workbuddy-intl.
- Map those IDs to their configured credential environment variables in the Host plugin; reject arbitrary provider IDs and credential names.
- Host reads each provider's scoped key from DSH credentials or the environment and fetches the provider-scoped `/v1/models` from Agent2API.
- Return only safe model metadata: id, credits and pricing. Never return raw upstream names, credentials, account details, response headers or internal error bodies.
- Cache each provider independently for 60 seconds, cap upstream/body reads with a 15-second timeout, and coalesce concurrent requests for the same provider. Failures preserve the last successful cache.
- The existing Bohrium balance route remains independent and unchanged in behavior.

### Client pricing module

- Fetch the Host route on demand when a provider/model label is rendered, with independent loading/ok/stale/unavailable state per provider.
- Parse only a full multiplier token: case-insensitive `x` followed by digits with an optional decimal part, or a leading decimal. Accept x0 as a valid multiplier. Accept an optional trailing whitespace + `credits` suffix.
- Never derive a multiplier from USD pricing and never invent a missing multiplier.
- Strip a recognized existing `·x…` suffix from the configured model name before appending the native multiplier, preventing duplicates during migration.
- If current metadata says the model exists but has no valid credits, show the base model name. On a fetch failure or an unknown provider/model, preserve the configured name as a fallback rather than blanking the label.
- Keep all model ids and request payloads unchanged. This plugin only changes rendered labels.

### UI composition

- Keep a single contributor for conversation.input.model.label.
- Add a small label component/store for name + multiplier; keep the existing QuotaRing and its state model unchanged.
- Show the suffix in trigger, menu and option placements. Trigger/menu still show the compact quota; options keep only the ring after the name.
- Preserve long-name truncation and the non-shrinking suffix/ring. Keep accessible names in sync with the rendered text.

### Agent2API migration

- On the existing upgrade-3.6.9 branch, revert only b50ad86f (server-side multiplier suffix). Retain d50912be (/v1/quota), all upstream 3.6.9 behavior, and local documentation commits.
- Build a separate image `aimodcc/agent2api:local-369q-dsh`; retain local-369q and local-368q as rollback assets.
- Build with release-only tests to avoid the previous debug+release disk pressure.
- Stage the new image using the isolated backup-copy smoke test. Verify native model names have no suffix, native credits/pricing remain, /v1/quota works, and five plugins are ready.
- Only after the DSH plugin and native-name image pass checks, deploy both. Verify a real permitted inference request and the production API. Ask the user to reload/restart DSH for final visual confirmation rather than claiming an unobserved browser result.

## Acceptance

- New unit tests cover multiplier grammar, zero rates, fallback/duplicate handling, caching, failures, timeouts, credential scope and the real DSH Fetch dispatcher.
- Existing quota, UI and host-route tests continue to pass.
- Production /v1/models returns the native name plus credits/pricing, while the plugin renders the multiplier from those native fields.
- Production quota and a minimal permitted inference still work.
- No public branch, tag, release, issue or PR is created.
