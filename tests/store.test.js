import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createQuotaStore } from '../src/client/store.js'

const BALANCE_PATH = '/api/quota-ring/balance'
const originalFetch = globalThis.fetch

// Even a broken implementation must not accidentally use the network in tests.
globalThis.fetch = async () => {
  throw new Error('real network is forbidden in store tests')
}
after(() => {
  globalThis.fetch = originalFetch
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flush() {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      if (body instanceof Error) throw body
      return body
    },
  }
}

function quota(remaining, total, ratio, updatedAt = 1_000) {
  return { remaining, total, ratio, updatedAt }
}

function plan(ratio = 0.75, fetchedAt = 2_000, overrides = {}) {
  return {
    ok: true,
    provider: 'bohrium',
    kind: 'plan',
    ratio,
    remainingPercent: ratio * 100,
    expiresAt: '2027-01-02T00:00:00.000Z',
    fetchedAt,
    ...overrides,
  }
}

function payg(balance = 12.5, photon = 345, fetchedAt = 2_000, overrides = {}) {
  return {
    ok: true,
    provider: 'bohrium',
    kind: 'payg',
    balance,
    photon,
    expiresAt: null,
    fetchedAt,
    ...overrides,
  }
}

function empty(status) {
  return {
    status,
    accountError: false,
    remaining: null,
    total: null,
    ratio: null,
    balance: null,
    photon: null,
    expiresAt: null,
    updatedAt: null,
  }
}

class FakeTimers {
  nextId = 1
  timeouts = new Map()
  intervals = new Map()

  setTimeout = (fn, delay) => {
    const id = this.nextId++
    this.timeouts.set(id, { fn, delay })
    return id
  }

  clearTimeout = (id) => {
    this.timeouts.delete(id)
  }

  setInterval = (fn, delay) => {
    const id = this.nextId++
    this.intervals.set(id, { fn, delay })
    return id
  }

  clearInterval = (id) => {
    this.intervals.delete(id)
  }

  runAllTimeouts() {
    for (const [id] of [...this.timeouts]) {
      const task = this.timeouts.get(id)
      this.timeouts.delete(id)
      task.fn()
    }
  }

  fireIntervals() {
    for (const { fn } of [...this.intervals.values()]) fn()
  }
}

class FakeDocument {
  hidden = false
  listeners = new Set()

  addEventListener(type, fn) {
    assert.equal(type, 'visibilitychange')
    this.listeners.add(fn)
  }

  removeEventListener(type, fn) {
    assert.equal(type, 'visibilitychange')
    this.listeners.delete(fn)
  }

  setHidden(hidden) {
    this.hidden = hidden
    for (const fn of [...this.listeners]) fn()
  }
}

function fakeFetch(routes) {
  const calls = []
  const indexes = { gateway: 0, bohrium: 0 }
  const fetchImpl = (url, options = {}) => {
    const source = url === BALANCE_PATH ? 'bohrium' : 'gateway'
    calls.push({ source, url, options })
    const route = routes[source]
    const steps = Array.isArray(route) ? route : [route]
    const index = indexes[source]++
    const step = steps[Math.min(index, steps.length - 1)]
    if (!step) throw new Error('missing fake response for ' + source)
    if (typeof step === 'function') return step(options, index)
    return Promise.resolve(step)
  }
  return { fetchImpl, calls }
}

function setup(routes, options = {}) {
  const timers = new FakeTimers()
  const documentRef = new FakeDocument()
  const fake = fakeFetch(routes)
  let time = 5_000
  const { initialTime, ...storeOptions } = options
  if (initialTime !== undefined) time = initialTime
  const store = createQuotaStore({
    fetchImpl: fake.fetchImpl,
    now: () => time,
    documentRef,
    setTimeoutImpl: timers.setTimeout,
    clearTimeoutImpl: timers.clearTimeout,
    setIntervalImpl: timers.setInterval,
    clearIntervalImpl: timers.clearInterval,
    ...storeOptions,
  })
  return {
    store,
    timers,
    documentRef,
    calls: fake.calls,
    setTime(value) { time = value },
  }
}

test('keeps the no-argument production constructor and starts with loading snapshots', () => {
  const production = createQuotaStore()
  production.stop()

  const { store, calls } = setup({
    gateway: response({ providers: {} }),
    bohrium: response(plan()),
  })
  assert.deepEqual(store.get('qoder'), empty('loading'))
  assert.deepEqual(store.get('BOHRIUM'), empty('loading'))
  assert.equal(store.get(''), undefined)
  assert.equal(calls.length, 0)
})

test('reads gateway quota from the same-origin Host route without API keys', async (t) => {
  const { store, calls } = setup({
    gateway: response({
      ok: true,
      fetchedAt: 5_000,
      providers: { qoder: quota(40, 100, 0.4, 1_111) },
    }),
    bohrium: response(plan()),
  })
  t.after(() => store.stop())
  await store.refresh()

  const gatewayCall = calls.find(call => call.source === 'gateway')
  assert.equal(gatewayCall.url, '/api/quota-ring/quota')
  assert.equal(gatewayCall.options.credentials, 'same-origin')
  assert.equal(gatewayCall.options.headers.authorization, undefined)
  assert.equal(store.get('qoder').remaining, 40)
})

test('marks an errored gateway provider while a healthy sibling stays ok', async (t) => {
  const { store } = setup({
    gateway: response({
      ok: true,
      providers: {
        qoder: {
          ...quota(99, 100, 0.99, 1_111),
          stale: false,
          accountError: true,
          accountsWithError: 1,
        },
        trae: {
          ...quota(10, 100, 0.1, 2_222),
          stale: false,
          accountError: false,
          accountsWithError: 0,
        },
        'minimax-code': {
          ...quota(80, 100, 0.8, 3_333),
          stale: false,
          accountsWithError: 2,
        },
      },
    }),
    bohrium: response(plan()),
  })
  t.after(() => store.stop())
  await store.refresh()

  assert.deepEqual(store.get('qoder'), {
    status: 'error',
    accountError: true,
    remaining: 99,
    total: 100,
    ratio: 0.99,
    balance: null,
    photon: null,
    expiresAt: null,
    updatedAt: 1_111,
  })
  assert.equal(store.get('trae').status, 'ok')
  assert.equal(store.get('trae').accountError, false)
  assert.equal(store.get('minimax-code').status, 'error',
    'accountsWithError alone must also raise the alert')
  assert.equal(store.get('minimax-code').accountError, true)
})

test('normalizes gateway, plan, and pay-as-you-go provider snapshots', async (t) => {
  const first = setup({
    gateway: response({ providers: { Qoder: quota(40, 100, 0.4, 1_111) } }),
    bohrium: response(plan(0.25, 2_222)),
  })
  t.after(() => first.store.stop())
  await first.store.refresh()

  assert.deepEqual(first.store.get('QODER'), {
    status: 'ok',
    accountError: false,
    remaining: 40,
    total: 100,
    ratio: 0.4,
    balance: null,
    photon: null,
    expiresAt: null,
    updatedAt: 1_111,
  })
  assert.deepEqual(first.store.get('bohrium'), {
    status: 'ok',
    accountError: false,
    remaining: null,
    total: null,
    ratio: 0.25,
    balance: null,
    photon: null,
    expiresAt: '2027-01-02T00:00:00.000Z',
    updatedAt: 2_222,
  })

  const second = setup({
    gateway: response({ providers: {} }),
    bohrium: response(payg(88.5, 900, 3_333)),
  })
  t.after(() => second.store.stop())
  await second.store.refresh()
  assert.deepEqual(second.store.get('bohrium'), {
    status: 'ok',
    accountError: false,
    remaining: null,
    total: null,
    ratio: null,
    balance: 88.5,
    photon: 900,
    expiresAt: null,
    updatedAt: 3_333,
  })
})

test('uses the injected clock only when a successful payload omits timestamps', async (t) => {
  const { store, setTime } = setup({
    gateway: response({ providers: { qoder: quota(1, 2, 0.5, null) } }),
    bohrium: response(plan(0.5, null)),
  }, { initialTime: 9_999 })
  t.after(() => store.stop())
  setTime(12_345)
  await store.refresh()
  assert.equal(store.get('qoder').updatedAt, 12_345)
  assert.equal(store.get('bohrium').updatedAt, 12_345)
})

test('returns loading while the owning source is pending and unsupported after success', async (t) => {
  const pendingGateway = deferred()
  const { store } = setup({
    gateway: pendingGateway.promise,
    bohrium: response(plan(0.5, 2_000, { provider: 'alternate' })),
  })
  t.after(() => store.stop())

  const refreshing = store.refresh()
  assert.equal(store.get('qoder').status, 'loading')
  assert.equal(store.get('bohrium').status, 'loading')
  await flush()
  assert.equal(store.get('qoder').status, 'loading')
  assert.deepEqual(store.get('bohrium'), empty('unsupported'))

  pendingGateway.resolve(response({ providers: {} }))
  await refreshing
  assert.deepEqual(store.get('qoder'), empty('unsupported'))
})

test('fails sources independently and preserves only their own stale values', async (t) => {
  const { store } = setup({
    gateway: [
      response({ providers: { qoder: quota(40, 100, 0.4, 1_111) } }),
      response({}, 503),
      response({ providers: { qoder: quota(80, 100, 0.8, 4_444) } }),
    ],
    bohrium: [
      response(plan(0.25, 2_222)),
      response(plan(0.5, 3_333)),
      response({ ok: false, error: 'missing_key' }),
    ],
  })
  t.after(() => store.stop())

  await store.refresh()
  await store.refresh()
  assert.deepEqual(store.get('qoder'), {
    status: 'stale',
    accountError: false,
    remaining: 40,
    total: 100,
    ratio: 0.4,
    balance: null,
    photon: null,
    expiresAt: null,
    updatedAt: 1_111,
  })
  assert.equal(store.get('bohrium').status, 'ok')
  assert.equal(store.get('bohrium').ratio, 0.5)
  assert.equal(store.get('bohrium').updatedAt, 3_333)
  assert.deepEqual(store.get('trae'), empty('unavailable'))

  await store.refresh()
  assert.equal(store.get('qoder').status, 'ok')
  assert.equal(store.get('qoder').remaining, 80)
  assert.deepEqual(store.get('bohrium'), {
    status: 'stale',
    accountError: false,
    remaining: null,
    total: null,
    ratio: 0.5,
    balance: null,
    photon: null,
    expiresAt: '2027-01-02T00:00:00.000Z',
    updatedAt: 3_333,
  })
})

test('returns unavailable for a failed source with no previous value', async (t) => {
  const { store } = setup({
    gateway: response({ providers: { qoder: quota(1, 2, 0.5) } }),
    bohrium: response({ ok: false, error: 'missing_key' }),
  })
  t.after(() => store.stop())
  await store.refresh()
  assert.equal(store.get('qoder').status, 'ok')
  assert.deepEqual(store.get('bohrium'), empty('unavailable'))
})

test('treats invalid JSON and malformed gateway payloads as failures', async (t) => {
  for (const gateway of [
    response(new Error('invalid JSON')),
    response(null),
    response({ providers: null }),
    response({ providers: [] }),
    response({ providers: { qoder: null } }),
  ]) {
    const { store } = setup({ gateway, bohrium: response(plan()) })
    await store.refresh()
    assert.deepEqual(store.get('qoder'), empty('unavailable'))
    assert.equal(store.get('bohrium').status, 'ok')
    store.stop()
  }
})

test('treats malformed successful Bohrium payloads as failures', async (t) => {
  for (const bohrium of [
    response(null),
    response({ ok: true, kind: 'unknown' }),
    response(plan(null)),
    response(payg(null)),
  ]) {
    const { store } = setup({
      gateway: response({ providers: { qoder: quota(1, 2, 0.5) } }),
      bohrium,
    })
    await store.refresh()
    assert.equal(store.get('qoder').status, 'ok')
    assert.deepEqual(store.get('bohrium'), empty('unavailable'))
    store.stop()
  }
})

test('reconciles removals only within the source that succeeded', async (t) => {
  const { store } = setup({
    gateway: [
      response({ providers: {
        qoder: quota(10, 100, 0.1, 1_000),
        trae: quota(20, 100, 0.2, 1_000),
      } }),
      response({ providers: { qoder: quota(30, 100, 0.3, 2_000) } }),
      response({ providers: { qoder: quota(40, 100, 0.4, 3_000) } }),
    ],
    bohrium: [
      response(payg(10, 100, 1_000)),
      response(payg(20, 200, 2_000)),
      response(plan(0.8, 3_000, { provider: 'alternate' })),
    ],
  })
  t.after(() => store.stop())

  await store.refresh()
  await store.refresh()
  assert.deepEqual(store.get('trae'), empty('unsupported'))
  assert.equal(store.get('qoder').remaining, 30)
  assert.equal(store.get('bohrium').status, 'ok')
  assert.equal(store.get('bohrium').balance, 20)

  await store.refresh()
  assert.deepEqual(store.get('bohrium'), empty('unsupported'))
  assert.equal(store.get('qoder').status, 'ok')
  assert.equal(store.get('qoder').remaining, 40)
  assert.equal(store.get('alternate').ratio, 0.8)
})

test('times out hung requests at 10 seconds, releases inflight, and recovers', async (t) => {
  const hung = deferred()
  const { store, timers, calls } = setup({
    gateway: [
      hung.promise,
      response({ providers: { qoder: quota(90, 100, 0.9, 9_000) } }),
    ],
    bohrium: [response(plan(0.2, 1_000)), response(plan(0.6, 2_000))],
  })
  t.after(() => store.stop())

  const first = store.refresh()
  assert.strictEqual(store.refresh(), first, 'concurrent refreshes share one inflight promise')
  await flush()
  assert.equal(calls.length, 2)
  assert.deepEqual([...timers.timeouts.values()].map(task => task.delay), [10_000])
  assert.equal(store.get('bohrium').status, 'ok')

  timers.runAllTimeouts()
  await first
  assert.deepEqual(store.get('qoder'), empty('unavailable'))
  assert.equal(calls[0].options.signal.aborted, true)

  await store.refresh()
  assert.equal(calls.length, 4, 'a timed-out refresh must not block retry')
  assert.equal(store.get('qoder').status, 'ok')
  assert.equal(store.get('qoder').ratio, 0.9)
  assert.equal(store.get('bohrium').ratio, 0.6)
  assert.equal(timers.timeouts.size, 0)
})

test('ignores a late response from an already timed-out request', async (t) => {
  const late = deferred()
  const { store, timers } = setup({
    gateway: [
      late.promise,
      response({ providers: { qoder: quota(70, 100, 0.7, 7_000) } }),
    ],
    bohrium: response(plan()),
  })
  t.after(() => store.stop())

  const first = store.refresh()
  timers.runAllTimeouts()
  await first
  await store.refresh()
  assert.equal(store.get('qoder').ratio, 0.7)

  late.resolve(response({ providers: { qoder: quota(1, 100, 0.01, 1_000) } }))
  await flush()
  assert.equal(store.get('qoder').ratio, 0.7)
  assert.equal(store.get('qoder').updatedAt, 7_000)
})

test('pauses hidden polling, resumes visibly, and stops all lifecycle resources', async (t) => {
  const { store, timers, documentRef, calls } = setup({
    gateway: response({ providers: { qoder: quota(1, 2, 0.5) } }),
    bohrium: response(plan()),
  })
  t.after(() => store.stop())

  documentRef.hidden = true
  store.start()
  assert.equal(calls.length, 0, 'starting hidden must not fetch')
  assert.equal(timers.intervals.size, 0)
  assert.equal(documentRef.listeners.size, 1)

  documentRef.setHidden(false)
  await flush()
  assert.equal(calls.length, 2, 'visible must immediately refresh')
  assert.equal(timers.intervals.size, 1)
  assert.deepEqual([...timers.intervals.values()].map(task => task.delay), [30_000])
  await store.refresh()

  store.start()
  assert.equal(calls.length, 2, 'repeated start must be idempotent')
  assert.equal(documentRef.listeners.size, 1)
  assert.equal(timers.intervals.size, 1)

  timers.fireIntervals()
  await flush()
  assert.equal(calls.length, 4, 'interval must poll without a real wait')
  await store.refresh()

  documentRef.setHidden(true)
  assert.equal(timers.intervals.size, 0)
  const hiddenCallCount = calls.length
  timers.fireIntervals()
  await flush()
  assert.equal(calls.length, hiddenCallCount)

  documentRef.setHidden(false)
  await flush()
  assert.equal(calls.length, hiddenCallCount + 2)
  assert.equal(timers.intervals.size, 1)
  await store.refresh()

  store.stop()
  assert.equal(timers.intervals.size, 0)
  assert.equal(documentRef.listeners.size, 0)
  const stoppedCallCount = calls.length
  documentRef.setHidden(true)
  documentRef.setHidden(false)
  timers.fireIntervals()
  assert.equal(calls.length, stoppedCallCount)
})

test('a transport that ignores abort cannot reject later or overwrite the timed-out snapshot', async (t) => {
  const late = deferred()
  const { store, timers } = setup({
    gateway: late.promise,
    bohrium: response(plan()),
  })
  t.after(() => store.stop())

  const first = store.refresh()
  timers.runAllTimeouts()
  await first
  assert.equal(store.get('qoder').status, 'unavailable')

  late.reject(new Error('transport failure observed after timeout'))
  await flush()
  assert.deepEqual(store.get('qoder'), empty('unavailable'))
})

test('timeout also covers a response body that never finishes parsing', async (t) => {
  const body = deferred()
  const { store, timers } = setup({
    gateway: response({ providers: { qoder: quota(80, 100, 0.8, 8_000) } }),
    bohrium: [
      { ok: true, status: 200, json: () => body.promise },
      response(plan(0.6, 6_000)),
    ],
  })
  t.after(() => store.stop())

  const first = store.refresh()
  await flush()
  assert.equal(store.get('qoder').status, 'ok')
  assert.equal(store.get('bohrium').status, 'loading')

  timers.runAllTimeouts()
  // Let promise rejection/finally callbacks drain before asserting; otherwise
  // a fixed microtask-only race can report a correct implementation as stuck.
  await new Promise(resolve => setImmediate(resolve))
  await flush()
  assert.equal(timers.timeouts.size, 0, 'response-body timeout must release inflight')
  assert.deepEqual(store.get('bohrium'), empty('unavailable'))
  assert.equal(store.get('qoder').status, 'ok')

  await store.refresh()
  assert.equal(store.get('bohrium').ratio, 0.6)
  body.reject(new Error('body stream failed after timeout'))
  await flush()
  assert.equal(store.get('bohrium').ratio, 0.6)
})

test('an explicit gateway failure payload cannot delete previous quota values', async (t) => {
  const { store } = setup({
    gateway: [
      response({ providers: { qoder: quota(40, 100, 0.4, 1_000) } }),
      response({ ok: false, providers: {} }),
    ],
    bohrium: response(plan()),
  })
  t.after(() => store.stop())

  await store.refresh()
  await store.refresh()
  assert.equal(store.get('qoder').status, 'stale')
  assert.equal(store.get('qoder').ratio, 0.4)
  assert.equal(store.get('qoder').updatedAt, 1_000)
})

test('remembers a customized Bohrium provider even when its first request fails', async (t) => {
  const { store } = setup({
    gateway: response({ providers: {} }),
    bohrium: response({ ok: false, error: 'missing_key', provider: 'alternate' }),
  }, { bohriumProviderIds: ['alternate'] })
  t.after(() => store.stop())

  await store.refresh()
  assert.deepEqual(store.get('alternate'), empty('unavailable'))
  assert.deepEqual(store.get('bohrium'), empty('unsupported'))
})

test('maps minimax to minimax-code by default while preferring exact provider ids', async (t) => {
  const { store } = setup({
    gateway: [
      response({ providers: { 'minimax-code': quota(2194.19, 2200, 0.997359, 3_000) } }),
      response({
        providers: {
          minimax: quota(10, 100, 0.1, 4_000),
          'minimax-code': quota(2194.19, 2200, 0.997359, 3_000),
        },
      }),
    ],
    bohrium: response(plan()),
  })
  t.after(() => store.stop())

  await store.refresh()
  assert.equal(store.get('minimax').status, 'ok')
  assert.equal(store.get('minimax').remaining, 2194.19)
  assert.equal(store.get('minimax').total, 2200)

  await store.refresh()
  assert.equal(store.get('minimax').remaining, 10)
  assert.equal(store.get('minimax-code').remaining, 2194.19)
})

test('supports custom or disabled gatewayAliases', async (t) => {
  const disabled = setup({
    gateway: response({ providers: { 'minimax-code': quota(2194.19, 2200, 0.997359, 3_000) } }),
    bohrium: response(plan()),
  }, { gatewayAliases: {} })
  t.after(() => disabled.store.stop())
  await disabled.store.refresh()
  assert.deepEqual(disabled.store.get('minimax'), empty('unsupported'))

  const custom = setup({
    gateway: response({ providers: { 'scnet-alias-target': quota(50, 100, 0.5, 3_000) } }),
    bohrium: response(plan()),
  }, { gatewayAliases: { scnet: 'scnet-alias-target' } })
  t.after(() => custom.store.stop())
  await custom.store.refresh()
  assert.equal(custom.store.get('scnet').ratio, 0.5)
})
