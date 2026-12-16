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

1. **DSH** `>= 0.2.2-rc.5` (declared in `engines.dsh`).
2. An **Agent2API** gateway that serves `GET /v1/quota` — a patched build; the upstream release
   does not ship this endpoint yet (tracked as [aimod-cc/Agent2API#872][issue872],
   implementation in [PR #886][pr886]).

The endpoint returns a cached snapshot:

```json
{
  "providers": {
    "qoder": {
      "remaining": 5172.5, "total": 8500.0, "ratio": 0.608,
      "updatedAt": 1765526400000,
      "accounts": 1, "accountsWithReading": 1, "stale": false
    }
  }
}
```

`ratio: null` (no total known) renders a gray ring. Providers the gateway reports but this plugin
does not cover simply show no ring.

[issue872]: https://github.com/aimod-cc/Agent2API/issues/872
[pr886]: https://github.com/aimod-cc/Agent2API/pull/886

## Where the numbers come from / 数据来源

**This plugin never triggers an upstream quota query.**

`/v1/quota` reads the snapshot Agent2API already holds in memory (the last successful reading per
account). Upstream polling stays entirely under Agent2API's own throttling. This plugin polls the
local endpoint every 30 seconds, which is effectively free — and it means the numbers can lag a few
minutes, but **looking at the ring can never cause upstream rate-limiting**.

For Bohrium the upstream API sends no CORS headers, so the Host half registers a same-origin route
`/api/quota-ring/balance` and requests it with the key from `~/.dsh/.credentials.yaml`. The key never
reaches the browser; the response carries only numbers and an expiry time.

## Configuration / 配置

Defaults work for a local gateway on `http://127.0.0.1:3065/v1`. To change it, edit the `config` of
the `quota-ring` row in your profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: quota-ring
      name: 'dsh-quota-ring'
      config:
        provider: bohrium            # DSH provider id for the Bohrium quota source
        apiKeyEnv: BOHRIUM_API_KEY   # credential name in ~/.dsh/.credentials.yaml
        modelGateway:
          baseURL: http://127.0.0.1:3065/v1
          providers:                 # gateway provider id -> credential name
            qoder: A2API_KEY_QODER
            trae: A2API_KEY_TRAE
            workbuddy: A2API_KEY_WORKBUDDY
            workbuddy-intl: A2API_KEY_WORKBUDDY_INTL
```

`baseURL` must be loopback HTTP (the Host half rejects anything else). Credential names are only read
by the Host; they are never sent to the browser.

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
npm test          # 52 unit tests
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

## Limitations / 已知限制

- `modelGateway.providers` only scopes native multiplier metadata (`qoder`, `trae`, `workbuddy`, `workbuddy-intl`); quota rings read every provider returned by `/v1/quota` (mapping `minimax` to `minimax-code` by default, configurable via `gatewayAliases`).
- A provider with `ratio: null` or not present in `/v1/quota` shows a gray ring (`—` when unsupported or no reading is available).
- The multiplier suffix comes from the gateway's `credits` field. If the gateway stops publishing
  `credits`, names fall back to the plain model name.
- No ring for `zcode` when its catalog is empty (`meta.source: none`).

## License

MIT
