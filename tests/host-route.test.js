import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, BALANCE_PATH } from '../src/index.js'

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
