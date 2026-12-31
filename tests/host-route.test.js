import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, BALANCE_PATH, parseCredentialsValue, QUOTA_PATH } from '../src/index.js'
import { DSH_MODULES } from './_dsh-modules.js'

const { Context } = await import(DSH_MODULES + '/@deepseek-ai/cordis/lib/index.js')
const { HostConnectionService } = await import(
  DSH_MODULES + '/@deepseek-ai/dsh-client-connection/lib/index.js'
)

test('Bohrium route is dispatched through DSH shared /api handler', async () => {
  assert.equal(BALANCE_PATH, '/api/quota-ring/balance')
  const previousKey = process.env.DSH_QUOTA_TEST_KEY
  const previousFetch = globalThis.fetch
  process.env.DSH_QUOTA_TEST_KEY = 'test-only-key'
  globalThis.fetch = async () => new Response(JSON.stringify({
    remaining_percent: 98,
    expires_at: '2027-01-10T00:00:00Z',
    plan_id: 'not-returned-to-browser',
  }), { status: 200 })

  const context = new Context()
  const connection = new HostConnectionService(context, [], {})
  let disposePlugin
  const pluginContext = {
    connection,
    effect(body) {
      const dispose = body()
      disposePlugin = async () => dispose()
      return disposePlugin
    },
  }

  try {
    apply(pluginContext, { provider: 'bohrium', apiKeyEnv: 'DSH_QUOTA_TEST_KEY' })
    const handler = connection.createSharedFetchHandler('/api')
    const peer = { principal: { kind: 'owner' } }
    const response = await handler.fetch(new Request('http://127.0.0.1:3080' + BALANCE_PATH), peer)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.ratio, 0.98)
    assert.equal(body.provider, 'bohrium')
    assert.equal(body.plan_id, undefined, 'upstream identifiers must not leak')

    const missing = await handler.fetch(
      new Request('http://127.0.0.1:3080/quota-ring/balance'), peer,
    )
    assert.equal(missing.status, 404)
  } finally {
    await disposePlugin?.()
    globalThis.fetch = previousFetch
    if (previousKey === undefined) delete process.env.DSH_QUOTA_TEST_KEY
    else process.env.DSH_QUOTA_TEST_KEY = previousKey
  }
})

test('quota route serves the Host-aggregated gateway snapshot on a same-origin path', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { DatabaseSync } = await import('node:sqlite')
  assert.equal(QUOTA_PATH, '/api/quota-ring/quota')

  const dir = mkdtempSync(join(tmpdir(), 'quota-ring-host-'))
  const dbPath = join(dir, 'agent2api.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, provider TEXT NOT NULL, priority INTEGER NOT NULL, enabled INTEGER NOT NULL, added_at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE account_usage_records (account_id TEXT PRIMARY KEY, usage TEXT, error TEXT, code TEXT, remaining REAL, unlimited INTEGER NOT NULL DEFAULT 0, last_success_at INTEGER NOT NULL DEFAULT 0, last_attempt_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0, query_config TEXT NOT NULL DEFAULT '', query_request_id TEXT NOT NULL DEFAULT '', diagnostics TEXT);
    INSERT INTO accounts VALUES ('q1', 'qoder', 0, 1, 0, '{}');
    INSERT INTO accounts VALUES ('w1', 'workbuddy', 0, 1, 0, '{}');
    INSERT INTO account_usage_records (account_id, usage, remaining, last_success_at) VALUES ('q1', '{"quotaSources":[{"total":1500}]}', 1100, 1700000000000);
    INSERT INTO account_usage_records (account_id, usage, remaining, last_success_at) VALUES ('w1', '{"subscription":{"totalQuota":"3240"}}', 809, 1700000001000);
  `)
  db.close()

  const context = new Context()
  const connection = new HostConnectionService(context, [], {})
  let disposePlugin
  const pluginContext = {
    connection,
    effect(body) {
      const dispose = body()
      disposePlugin = async () => dispose()
      return disposePlugin
    },
  }
  try {
    apply(pluginContext, { gatewayDbPath: dbPath })
    const handler = connection.createSharedFetchHandler('/api')
    const peer = { principal: { kind: 'owner' } }
    const response = await handler.fetch(new Request('http://127.0.0.1:3080' + QUOTA_PATH), peer)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.providers.qoder.remaining, 1100)
    assert.equal(body.providers.qoder.total, 1500)
    assert.equal(body.providers.qoder.ratio, 1100 / 1500)
    assert.equal(body.providers.workbuddy.remaining, 809)
    assert.equal(body.providers.workbuddy.total, 3240)
    assert.equal(typeof body.fetchedAt, 'number')
  } finally {
    await disposePlugin?.()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('quota route reports missing database without leaking paths', async () => {
  const context = new Context()
  const connection = new HostConnectionService(context, [], {})
  let disposePlugin
  const pluginContext = {
    connection,
    effect(body) {
      const dispose = body()
      disposePlugin = async () => dispose()
      return disposePlugin
    },
  }
  try {
    apply(pluginContext, { gatewayDbPath: '/tmp/definitely-missing-quota-ring-test.db' })
    const handler = connection.createSharedFetchHandler('/api')
    const peer = { principal: { kind: 'owner' } }
    const response = await handler.fetch(new Request('http://127.0.0.1:3080/api/quota-ring/quota'), peer)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, false)
    assert.equal(body.error, 'gateway_db_missing')
    assert.equal(JSON.stringify(body).includes('/tmp/'), false)
  } finally {
    await disposePlugin?.()
  }
})

function setupBalance(fetchImpl, options = {}) {
  const connection = new HostConnectionService(new Context(), [], {})
  let dispose
  apply({
    connection,
    effect(body) {
      dispose = body()
      return () => dispose?.()
    },
  }, { provider: 'bohrium', apiKeyEnv: 'DSH_QUOTA_BALANCE_TEST_KEY', ...(options.config || {}) }, {
    fetchImpl,
    timeoutMs: options.timeoutMs ?? 1000,
    now: options.now ?? (() => 1000),
  })
  const handler = connection.createSharedFetchHandler('/api')
  const peer = { principal: { kind: 'owner' } }
  return {
    dispose: () => dispose?.(),
    call() {
      return handler.fetch(new Request('http://127.0.0.1:3080' + BALANCE_PATH), peer)
    },
  }
}

test('Bohrium balance route respects injected clock, timeoutMs (including hung json body), and coalesces inflight requests', async () => {
  const previousKey = process.env.DSH_QUOTA_BALANCE_TEST_KEY
  process.env.DSH_QUOTA_BALANCE_TEST_KEY = 'test-balance-key'
  let calls = 0
  let time = 1000
  const route = setupBalance(async () => {
    calls++
    if (calls === 1) return { ok: true, json: () => new Promise(() => {}) }
    if (calls === 2) throw new Error('sensitive-upstream-detail')
    return {
      ok: true,
      json: async () => ({ remaining_percent: 72, expires_at: '2027-02-01T00:00:00Z' }),
    }
  }, { timeoutMs: 15, now: () => time })

  try {
    const [firstRes, followerRes] = await Promise.all([route.call(), route.call()])
    const first = await firstRes.json()
    const follower = await followerRes.json()
    assert.equal(calls, 1, 'concurrent balance reads must share one upstream request')
    assert.deepEqual(first, { ok: false, error: 'timeout', provider: 'bohrium' })
    assert.deepEqual(follower, { ok: false, error: 'timeout', provider: 'bohrium' })
    assert.equal(follower.payload, undefined, 'inflight wrapper must not leak')

    const cached = await (await route.call()).json()
    assert.deepEqual(cached, { ok: false, error: 'timeout', provider: 'bohrium' })
    assert.equal(calls, 1, 'fresh error cache must reuse injected clock')

    time += 60_000
    const sanitized = await (await route.call()).json()
    assert.deepEqual(sanitized, { ok: false, error: 'network', provider: 'bohrium' })
    assert.equal(calls, 2)

    time += 60_000
    const recovered = await (await route.call()).json()
    assert.equal(calls, 3)
    assert.equal(recovered.ok, true)
    assert.equal(recovered.stale, false)
    assert.equal(recovered.ratio, 0.72)
    assert.equal(recovered.fetchedAt, time)
  } finally {
    await route.dispose()
    if (previousKey === undefined) delete process.env.DSH_QUOTA_BALANCE_TEST_KEY
    else process.env.DSH_QUOTA_BALANCE_TEST_KEY = previousKey
  }
})

test('Bohrium balance route preserves last good reading as stale across failures and recovers', async () => {
  const previousKey = process.env.DSH_QUOTA_BALANCE_TEST_KEY
  process.env.DSH_QUOTA_BALANCE_TEST_KEY = 'test-balance-key'
  let calls = 0
  let time = 5000
  const route = setupBalance(async () => {
    calls++
    if (calls === 1) {
      return { ok: true, json: async () => ({ remaining_percent: 80, expires_at: '2027-01-10T00:00:00Z' }) }
    }
    if (calls === 2) {
      return { ok: false, status: 502 }
    }
    return { ok: true, json: async () => ({ remaining_percent: 65, expires_at: '2027-01-10T00:00:00Z' }) }
  }, { now: () => time })

  try {
    const initial = await (await route.call()).json()
    assert.equal(initial.ok, true)
    assert.equal(initial.ratio, 0.8)
    assert.equal(initial.stale, false)
    assert.equal(initial.fetchedAt, 5000)

    time += 60_000
    const staleHttp = await (await route.call()).json()
    assert.equal(calls, 2)
    assert.equal(staleHttp.ok, true)
    assert.equal(staleHttp.stale, true)
    assert.equal(staleHttp.ratio, 0.8)
    assert.equal(staleHttp.fetchedAt, 5000)

    time += 1000
    const staleCached = await (await route.call()).json()
    assert.equal(calls, 2, 'stale fallback should be cached for CACHE_MS')
    assert.equal(staleCached.ok, true)
    assert.equal(staleCached.stale, true)

    delete process.env.DSH_QUOTA_BALANCE_TEST_KEY
    time += 60_000
    const staleMissingKey = await (await route.call()).json()
    assert.equal(calls, 2)
    assert.equal(staleMissingKey.ok, true)
    assert.equal(staleMissingKey.stale, true)
    assert.equal(staleMissingKey.ratio, 0.8)
    assert.equal(staleMissingKey.fetchedAt, 5000)

    process.env.DSH_QUOTA_BALANCE_TEST_KEY = 'test-balance-key'
    time += 60_000
    const recovered = await (await route.call()).json()
    assert.equal(calls, 3)
    assert.equal(recovered.ok, true)
    assert.equal(recovered.stale, false)
    assert.equal(recovered.ratio, 0.65)
    assert.equal(recovered.fetchedAt, time)
  } finally {
    await route.dispose()
    if (previousKey === undefined) delete process.env.DSH_QUOTA_BALANCE_TEST_KEY
    else process.env.DSH_QUOTA_BALANCE_TEST_KEY = previousKey
  }
})

test('parseCredentialsValue scopes to refs, strips inline comments, preserves quoted #, and unwraps JSON', () => {
  const sample = [
    '# BOHRIUM_API_KEY: commented-out',
    'sessions:',
    '  BOHRIUM_API_KEY: wrong-section-value',
    'refs:',
    '  BOHRIUM_API_KEY: raw-token # trailing comment',
    "  QUOTED_SINGLE: 'abc#123' # comment after single quote",
    '  QUOTED_DOUBLE: "def#456" # comment after double quote',
    '  JSON_KEY: \'{"key":"json-secret-value"}\'',
    '  JSON_DOUBLE_KEY: "{\\"api_key\\":\\"double-json-value\\"}"',
    'TOP_ONLY: top-fallback # note',
  ].join('\n')

  assert.equal(parseCredentialsValue(sample, 'BOHRIUM_API_KEY'), 'raw-token')
  assert.equal(parseCredentialsValue(sample, 'QUOTED_SINGLE'), 'abc#123')
  assert.equal(parseCredentialsValue(sample, 'QUOTED_DOUBLE'), 'def#456')
  assert.equal(parseCredentialsValue(sample, 'JSON_KEY'), 'json-secret-value')
  assert.equal(parseCredentialsValue(sample, 'JSON_DOUBLE_KEY'), 'double-json-value')
  assert.equal(parseCredentialsValue(sample, 'TOP_ONLY'), 'top-fallback')
  assert.equal(
    parseCredentialsValue('sessions:\n  ONLY_OTHER: nope\n', 'ONLY_OTHER'),
    undefined,
  )
})

test('package.json metadata points to BandieraRosa/dsh-quota-ring', async () => {
  const { readFileSync } = await import('node:fs')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.repository.url, 'git+https://github.com/BandieraRosa/dsh-quota-ring.git')
  assert.equal(pkg.homepage, 'https://github.com/BandieraRosa/dsh-quota-ring#readme')
  assert.equal(pkg.bugs.url, 'https://github.com/BandieraRosa/dsh-quota-ring/issues')
  assert.equal(pkg.author, 'BandieraRosa')
})
