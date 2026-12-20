import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, BALANCE_PATH, QUOTA_PATH } from '../src/index.js'

const DSH_MODULES = '/home/bandiera/.nvm/versions/node/v26.14.0/lib/node_modules/@deepseek-ai/dsh/node_modules'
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
