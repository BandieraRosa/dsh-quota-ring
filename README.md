# dsh-quota-ring

A DeepSeek Harness (DSH) plugin that shows the selected model's provider quota as a small ring, and renders each model's cost multiplier.

在 DSH 的「模型选择」按钮旁显示**剩余额度圆环**与**费用倍率**。

## What it shows / 显示什么

When you pick a model, a 16×16 ring appears beside its name:

| Ring | Meaning |
|---|---|
| Green | remaining > 50% |
| Yellow | 20% – 50% |
| Red | < 20% |
| Gray | that provider has no quota reading |

Hovering shows the details: `Qoder: 5172.5 / 8500 left (61%) · updated 2 min ago`.

The ring follows the currently selected model — switch to a Trae model and it shows Trae's quota.
Model names also get their cost multiplier appended (`Qwen4-Max·x0.4`), rendered locally from the
gateway's `credits` field.

## Requirements / 前置条件

1. **DSH** `>= 0.2.2-rc.5` (declared in `engines.dsh`) running on Node.js with built-in
   `node:sqlite` (Node 22.19+ / 24+; the plugin `engines` covers this).
2. An **Agent2API** gateway whose SQLite database is readable by the DSH process
   (default `/opt/ai-gateway/agent2api/data/agent2api.db`). **No patched gateway build and no
   `/v1/quota` endpoint is required** — the Host half reads only the `accounts` and
   `account_usage_records` tables in read-only mode.

The Host aggregates the cached readings into this shape:

```json
{
  "ok": true,
  "providers": {
    "qoder": {
      "remaining": 5172.5, "total": 8500.0, "ratio": 0.608,
      "updatedAt": 1765526400000,
      "accounts": 1, "accountsWithReading": 1, "stale": false
    }
  },
  "fetchedAt": 1765526400000
}
```

`ratio: null` (no total known) renders a gray ring. Providers without a cached reading render a
gray ring.

## Where the numbers come from / 数据来源

**This plugin never triggers an upstream quota query.**

Agent2API already stores the last successful reading per account in `account_usage_records`
(`usage` JSON + `remaining` + `last_success_at`). The Host half opens the gateway SQLite database
read-only, joins `accounts` with `account_usage_records`, and aggregates per provider:

- `remaining` = sum of cached account remaining values (derived from `usage` when the projection is null)
- `total` = sum of `quotaSources[].total` → `subscription.totalQuota` → `credits[].total`
- `ratio` = `remaining / total` when `total > 0`, otherwise `null`
- `updatedAt` = latest successful reading, `stale` = some account has no reading

The browser polls the same-origin route `/api/quota-ring/quota` every 30 seconds. Like every DSH `/api/*` route it requires the browser session cookie; a bare `curl` gets `401 unauthorized`. Upstream polling
stays entirely under Agent2API's own throttling — **looking at the ring can never cause upstream
rate-limiting**, and no API key or cross-origin CORS is involved.

For Bohrium the upstream API sends no CORS headers, so the Host half registers a same-origin route
`/api/quota-ring/balance` and requests it with the key from `~/.dsh/.credentials.yaml`. The key never
reaches the browser; the response carries only numbers and an expiry time.

## Configuration / 配置

Defaults work for a local gateway at `/opt/ai-gateway/agent2api/data/agent2api.db` and
`http://127.0.0.1:3065/v1`. To change them, edit the `config` of the `quota-ring` row in your
profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: quota-ring
      name: 'dsh-quota-ring'
      config:
        gatewayDbPath: /opt/ai-gateway/agent2api/data/agent2api.db
        provider: bohrium            # DSH provider id for the Bohrium quota source
        apiKeyEnv: BOHRIUM_API_KEY   # credential name in ~/.dsh/.credentials.yaml
        modelGateway:                # only for multiplier metadata from /v1/models
          baseURL: http://127.0.0.1:3065/v1
          providers:                 # gateway provider id -> credential name
            qoder: A2API_KEY_QODER
            trae: A2API_KEY_TRAE
            workbuddy: A2API_KEY_WORKBUDDY
            workbuddy-intl: A2API_KEY_WORKBUDDY_INTL
```

`gatewayDbPath` must be readable by the DSH process. `modelGateway.baseURL` must be loopback HTTP
(the Host half rejects anything else); it is used only for `/v1/models` multiplier metadata.
Credential names are only read by the Host; they are never sent to the browser.

## Install / 安装

From the Plugins page: **Add plugin** → paste the Git URL, or install the packed tarball.

```bash
# as a profile dependency (recommended: pin a full commit for reproducible installs)
dsh plugin --profile web add git+https://github.com/BandieraRossa/dsh-quota-ring.git#<full-commit-sha>
```

Or from a local checkout:

```json
{
  "dependencies": { "dsh-quota-ring": "link:/absolute/path/to/dsh-quota-ring" }
}
```

Then restart `dsh web`. A linked checkout uses its own `lib/`, so run `npm run build` after changing
`src/`.

## Development / 开发

```bash
npm install
npm run build     # src/ -> lib/index.js (Host) + lib/client.js (browser)
npm test          # 64 unit tests
npm run verify    # offline render self-check with a fake React runtime
```

`lib/client.js` is a self-contained `window.__ModuleLoader__` bundle; `lib/_body.js` is an
intermediate the build writes and does not need to be published.

## Implementation notes / 实现说明

- Mount point: `conversation.input.model.label` — a documented inline single-value slot. **It is
  replacement-semantics**: a contributor must render the model name itself, or the name disappears.
- The client bundle is built with `jsx: 'automatic'`; classic mode looks for a global `React` that
  the host does not provide.
- Quota requests carry a 10 s timeout that covers the **whole response body**, not just headers —
  otherwise one stuck source pins `inflight` forever and starves the other source.
- `document.hidden` pauses polling; becoming visible refreshes immediately.
- The Host quota route is `/api/quota-ring/quota`; it reads the gateway SQLite database with
  `node:sqlite` in read-only mode, never touches the `kv` table, and exposes only stable error
  codes (never database paths or credentials). A failed read keeps the last good snapshot and
  marks it `stale`.

## Limitations / 已知限制

- `modelGateway.providers` only scopes native multiplier metadata (`qoder`, `trae`, `workbuddy`, `workbuddy-intl`); quota rings read every provider aggregated from the gateway database (mapping `minimax` to `minimax-code` by default, configurable via `gatewayAliases`).
- A provider with `ratio: null` or no cached reading shows a gray ring (`—` when unsupported or no reading is available).
- The gateway database schema is an internal contract: `accounts` and `account_usage_records` columns
  are read directly. If the gateway changes those tables, update `src/gateway-quota.js` and its tests.
  A missing/unreadable database leaves the ring gray (the last good snapshot is kept as `stale`).
  Accounts are counted from `accounts`; a row that fails gateway decryption is skipped by the
  gateway's in-memory view but still counted here, which can affect `accounts`/`stale`.
- The DSH process must be able to read `gatewayDbPath` (same user or readable permissions).
- The multiplier suffix comes from the gateway's `credits` field. If the gateway stops publishing
  `credits`, names fall back to the plain model name.
- No ring for `zcode` when its catalog is empty (`meta.source: none`).

## License

MIT
