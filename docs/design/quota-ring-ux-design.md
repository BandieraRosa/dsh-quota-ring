# Quota Ring UI/UX Design

**Date:** 2026-12-13  
**Status:** Approved by the user's “开始进行修改” following the UI/UX review.

## Goal

Show the aggregate remaining quota of the provider that owns the currently selected model, directly in DSH's existing model selector. Keep the interface glanceable without adding a settings page, modal, or account-level routing monitor.

## Approaches considered

1. **Minimal patch:** keep the same ring in every placement and only fix state handling. Lowest risk, but exact quota remains hover-only.
2. **Placement-aware indicator (chosen):** show ring plus a compact percentage or amount in the trigger/menu, and a smaller ring in model options. Preserve the existing visual language while making the selected quota readable at a glance.
3. **Quota popover/panel:** richest details, but adds nested interaction and duplicates existing model-selector behavior. Rejected as unnecessary for the stated goal.

## Architecture

- Keep the Host-owned Bohrium proxy unchanged.
- Keep two browser data sources: Agent2API quota snapshots and the same-origin Bohrium proxy.
- Give each source independent status and timestamps. A failure in one source must not affect the other.
- Normalize provider snapshots into raw values plus an explicit status; presentation components own formatting.
- Use dependency injection in the store only where needed for deterministic tests.

## Provider snapshot

```js
{
  status: 'loading' | 'ok' | 'stale' | 'unavailable' | 'unsupported',
  remaining: number | null,
  total: number | null,
  ratio: number | null,
  balance: number | null,
  photon: number | null,
  expiresAt: string | null,
  updatedAt: number | null
}
```

- `stale` retains and displays the last successful values, clearly marked as possibly outdated.
- `unavailable` means no usable value is available and retry will continue.
- `unsupported` means the provider has no configured quota source; it is not an error and never uses low-quota red.

## Presentation

- **Trigger:** model name, ring, and compact quota (`98%` or a formatted amount). Numbers use tabular figures.
- **Menu:** selected model uses the same compact summary.
- **Option:** ring only, avoiding repeated percentages for every model of the same provider.
- Long model names truncate without pushing the quota indicator out of view.
- Details include quota, plan expiry, stale state, and last successful update. Expiry remains visible even when a ratio exists.
- Loading, unavailable, unsupported, and stale states have distinct copy. Errors never look like zero quota.
- Use theme color tokens with fallbacks. Remove the non-essential periodic ring animation.
- SVG is decorative when adjacent visible text carries the value; otherwise it receives an accessible name. No nested button is introduced inside the existing model-selector button.

## Data flow and failure handling

- Each source has a 10-second timeout; `inflight` is always released in `finally`.
- A source success reconciles only the providers owned by that source.
- A source failure marks only its existing entries stale and preserves their last successful update time.
- A response with `ok: false` is a failed refresh, not a successful empty refresh.
- Polling pauses while the document is hidden and resumes with an immediate refresh on visibility.

## Testing

- Unit tests for independent source failures, stale values, missing keys, timeouts, retry recovery, provider removal, and visibility pause/resume.
- Formatting tests for percentage, amount, expiry, stale timestamps, and unsupported/loading states.
- Existing offline client verification remains and additionally checks placement-aware output and preservation of the model name.
- Run `npm run build`, `npm test`, and `npm run verify`.
