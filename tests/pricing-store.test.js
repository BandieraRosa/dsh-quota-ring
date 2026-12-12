import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createPricingStore } from '../src/client/pricing-store.js'

const originalFetch = globalThis.fetch
globalThis.fetch = async () => { throw new Error('real network is forbidden in pricing tests') }
after(() => { globalThis.fetch = originalFetch })

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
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

function models(...entries) {
  return response({ data: entries.map(([id, credits, pricing = null]) => ({ id, credits, pricing })) })
}

function empty(status, updatedAt = null) {
  return { status, modelFound: false, multiplier: null, updatedAt }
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
  clearTimeout = id => { this.timeouts.delete(id) }
  setInterval = (fn, delay) => {
    const id = this.nextId++
    this.intervals.set(id, { fn, delay })
    return id
  }
  clearInterval = id => { this.intervals.delete(id) }
  runTimeouts() {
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

function setup(routes, options = {}) {
  const timers = new FakeTimers()
  const documentRef = new FakeDocument()
  const calls = []
  const indexes = new Map()
  const fetchImpl = (url, init) => {
    const provider = decodeURIComponent(new URL(url, 'https://plugin.test').searchParams.get('provider'))
    const index = indexes.get(provider) || 0
    indexes.set(provider, index + 1)
    calls.push({ url, init, provider })
    const route = routes[provider]
    const steps = Array.isArray(route) ? route : [route]
    const step = steps[Math.min(index, steps.length - 1)]
    if (!step) throw new Error('missing fake response for ' + provider)
    return typeof step === 'function' ? step(init, index) : Promise.resolve(step)
  }
  let time = 1_000
  const { initialTime, ...storeOptions } = options
  if (initialTime !== undefined) time = initialTime
  const store = createPricingStore({
    providers: ['qoder'],
    fetchImpl,
    now: () => time,
    documentRef,
    setTimeoutImpl: timers.setTimeout,
    clearTimeoutImpl: timers.clearTimeout,
    setIntervalImpl: timers.setInterval,
    clearIntervalImpl: timers.clearInterval,
    ...storeOptions,
  })
  return { store, timers, documentRef, calls, setTime(value) { time = value } }
}

test('start does not prefetch and refresh only includes ensured providers', async (t) => {
  const store = createPricingStore()
  store.stop()
  const { store: fake, calls } = setup({
    trae: models(['model', 'x1']),
  }, { providers: undefined })
  t.after(() => fake.stop())
  assert.equal(calls.length, 0)
  assert.equal(fake.get('unknown', 'model').status, 'unsupported')
  fake.start()
  await flush()
  assert.equal(calls.length, 0, 'start must not fetch an unrendered provider')
  await fake.ensure('trae')
  assert.deepEqual(calls.map(call => call.provider), ['trae'])
  await fake.refresh()
  assert.deepEqual(calls.map(call => call.provider), ['trae', 'trae'])
  assert.equal(fake.get('qoder', 'model').status, 'loading')
})

test('fetches same-origin provider metadata and matches model ids exactly', async (t) => {
  const { store, calls, setTime } = setup({ qoder: models(
    ['case-sensitive', 'x0.29', { input: 100 }],
    ['zero', 'x0'],
    ['invalid', 'price: x9'],
    ['missing', null, { input: 0.01, output: 0.03 }],
  ) }, { initialTime: 4_321 })
  t.after(() => store.stop())
  setTime(5_678)
  await store.ensure('QODER')

  assert.equal(calls[0].url, '/api/quota-ring/models?provider=qoder')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.deepEqual(calls[0].init.headers, { accept: 'application/json' })
  assert.deepEqual(store.get('qoder', 'case-sensitive'), {
    status: 'ok', modelFound: true, multiplier: 'x0.29', updatedAt: 5_678,
  })
  assert.equal(store.get('QODER', 'zero').multiplier, 'x0')
  assert.equal(store.get('qoder', 'CASE-SENSITIVE').modelFound, false)
  assert.equal(store.get('qoder', 'invalid').multiplier, null)
  assert.equal(store.get('qoder', 'missing').multiplier, null)
  assert.deepEqual(store.get('qoder', 'absent'), { ...empty('ok'), updatedAt: 5_678 })
  assert.deepEqual(store.get('other', 'case-sensitive'), empty('unsupported'))
})

test('initial and pending providers are loading; ensure coalesces one provider only', async (t) => {
  const qoder = deferred()
  const { store, calls } = setup({ qoder: qoder.promise }, {
    providers: ['qoder', 'trae'],
  })
  t.after(() => store.stop())
  assert.deepEqual(store.get('qoder', 'model'), empty('loading'))
  const first = store.ensure('QODER')
  assert.strictEqual(store.ensure('qoder'), first)
  await flush()
  assert.equal(calls.length, 1)
  assert.deepEqual(store.get('qoder', 'model'), empty('loading'))
  qoder.resolve(models(['model', 'X0.06']))
  await first
  assert.equal(store.get('qoder', 'model').multiplier, 'x0.06')
  assert.equal(store.get('trae', 'model').status, 'loading')
  assert.equal(calls.length, 1, 'an unrequested peer must stay untouched')
})

test('successful ensure calls are cached until an explicit refresh', async (t) => {
  const { store, calls } = setup({ qoder: models(['model', 'x1']) })
  t.after(() => store.stop())
  await store.ensure('qoder')
  await store.ensure('qoder')
  assert.equal(calls.length, 1)
  await store.refresh()
  assert.equal(calls.length, 2)
})

test('a failed first load is unavailable and can recover on retry', async (t) => {
  const { store } = setup({ qoder: [
    response({}, 503),
    models(['model', 'x0.4']),
  ] }, { initialTime: 1_234 })
  t.after(() => store.stop())
  await store.ensure('qoder')
  assert.deepEqual(store.get('qoder', 'model'), empty('unavailable'))
  await store.ensure('qoder')
  assert.equal(store.get('qoder', 'model').status, 'ok')
  assert.equal(store.get('qoder', 'model').multiplier, 'x0.4')
  assert.equal(store.get('qoder', 'model').updatedAt, 1_234)
})

test('failures retain a stale model snapshot and its original timestamp', async (t) => {
  const { store, setTime } = setup({ qoder: [
    models(['model', 'x0.4']),
    response(new Error('invalid JSON')),
    models(['model', 'x0.8']),
  ] }, { initialTime: 1_111 })
  t.after(() => store.stop())
  await store.ensure('qoder')
  setTime(2_222)
  await store.refresh()
  assert.deepEqual(store.get('qoder', 'model'), {
    status: 'stale', modelFound: true, multiplier: 'x0.4', updatedAt: 1_111,
  })
  assert.deepEqual(store.get('qoder', 'unknown'), empty('stale', 1_111))
  setTime(3_333)
  await store.refresh()
  assert.equal(store.get('qoder', 'model').status, 'ok')
  assert.equal(store.get('qoder', 'model').multiplier, 'x0.8')
  assert.equal(store.get('qoder', 'model').updatedAt, 3_333)
})

test('uses Host stale state and fetchedAt, then preserves that snapshot on failure', async (t) => {
  const { store } = setup({ qoder: [
    response({ ok: true, stale: false, fetchedAt: 1_111, data: [{ id: 'model', credits: 'x0.4' }] }),
    response({ ok: true, stale: true, fetchedAt: 2_222, data: [{ id: 'model', credits: 'x0.6' }] }),
    response({}, 503),
  ] }, { initialTime: 9_999 })
  t.after(() => store.stop())

  await store.ensure('qoder')
  assert.deepEqual(store.get('qoder', 'model'), {
    status: 'ok', modelFound: true, multiplier: 'x0.4', updatedAt: 1_111,
  })
  await store.refresh()
  assert.deepEqual(store.get('qoder', 'model'), {
    status: 'stale', modelFound: true, multiplier: 'x0.6', updatedAt: 2_222,
  })
  await store.refresh()
  assert.deepEqual(store.get('qoder', 'model'), {
    status: 'stale', modelFound: true, multiplier: 'x0.6', updatedAt: 2_222,
  })
})

test('malformed payloads fail without erasing an earlier snapshot', async (t) => {
  for (const bad of [null, {}, { data: null }, { data: {} }, { data: [null] }, { data: [{}] }]) {
    const { store } = setup({ qoder: [models(['model', 'x0.4']), response(bad)] })
    await store.ensure('qoder')
    await store.refresh()
    assert.equal(store.get('qoder', 'model').status, 'stale', JSON.stringify(bad))
    assert.equal(store.get('qoder', 'model').multiplier, 'x0.4')
    store.stop()
  }
})

test('one provider failure does not affect another provider', async (t) => {
  const { store } = setup({
    qoder: response({}, 500),
    trae: models(['model', 'x0.29']),
  }, { providers: ['qoder', 'trae'], initialTime: 9_000 })
  t.after(() => store.stop())
  await Promise.all([store.ensure('qoder'), store.ensure('trae')])
  assert.equal(store.get('qoder', 'model').status, 'unavailable')
  assert.deepEqual(store.get('trae', 'model'), {
    status: 'ok', modelFound: true, multiplier: 'x0.29', updatedAt: 9_000,
  })
})

test('request timeout releases per-provider inflight and permits recovery', async (t) => {
  const hung = deferred()
  const { store, timers, calls } = setup({ qoder: [
    hung.promise,
    models(['model', 'x0.8']),
  ] })
  t.after(() => store.stop())
  const first = store.ensure('qoder')
  assert.strictEqual(store.ensure('qoder'), first)
  await flush()
  assert.deepEqual([...timers.timeouts.values()].map(task => task.delay), [10_000])
  timers.runTimeouts()
  await first
  assert.equal(store.get('qoder', 'model').status, 'unavailable')
  assert.equal(calls[0].init.signal.aborted, true)
  await store.ensure('qoder')
  assert.equal(calls.length, 2)
  assert.equal(store.get('qoder', 'model').multiplier, 'x0.8')
  assert.equal(timers.timeouts.size, 0)
})

test('late transport fulfillment and rejection cannot overwrite a retry', async (t) => {
  const late = deferred()
  const { store, timers } = setup({ qoder: [late.promise, models(['model', 'x0.7'])] })
  t.after(() => store.stop())
  const first = store.ensure('qoder')
  timers.runTimeouts()
  await first
  await store.ensure('qoder')
  late.resolve(models(['model', 'x0.1']))
  late.reject(new Error('late rejection'))
  await flush()
  assert.equal(store.get('qoder', 'model').multiplier, 'x0.7')
})

test('the same timeout covers response JSON parsing and consumes late rejection', async (t) => {
  const body = deferred()
  const { store, timers } = setup({ qoder: [
    { ok: true, status: 200, json: () => body.promise },
    models(['model', 'x0.6']),
  ] })
  t.after(() => store.stop())
  const first = store.ensure('qoder')
  await flush()
  timers.runTimeouts()
  await first
  assert.equal(store.get('qoder', 'model').status, 'unavailable')
  assert.equal(timers.timeouts.size, 0)
  await store.ensure('qoder')
  assert.equal(store.get('qoder', 'model').multiplier, 'x0.6')
  body.reject(new Error('body failed after timeout'))
  await flush()
  assert.equal(store.get('qoder', 'model').multiplier, 'x0.6')
})

test('provider ids are encoded in requests and normalized in cache keys', async (t) => {
  const { store, calls } = setup({ 'a provider/x': models(['model', 'x1']) }, {
    providers: ['A Provider/X'],
  })
  t.after(() => store.stop())
  await store.ensure('a provider/x')
  assert.equal(calls[0].url, '/api/quota-ring/models?provider=a%20provider%2Fx')
  assert.equal(store.get('A PROVIDER/X', 'model').multiplier, 'x1')
})

test('polling refreshes only selected providers and pauses while hidden', async (t) => {
  const { store, timers, documentRef, calls } = setup({
    qoder: models(['model', 'x1']),
    trae: models(['model', 'x0.4']),
  }, { providers: ['qoder', 'trae'] })
  t.after(() => store.stop())
  documentRef.hidden = true
  store.start()
  assert.equal(calls.length, 0)
  assert.equal(timers.intervals.size, 0)
  assert.equal(documentRef.listeners.size, 1)
  documentRef.setHidden(false)
  await flush()
  assert.equal(calls.length, 0, 'visible without a selection must not fetch')
  assert.equal(timers.intervals.size, 1)
  assert.deepEqual([...timers.intervals.values()].map(task => task.delay), [60_000])
  store.start()
  assert.equal(calls.length, 0)
  assert.equal(documentRef.listeners.size, 1)
  await store.ensure('qoder')
  assert.deepEqual(calls.map(call => call.provider), ['qoder'])
  timers.fireIntervals()
  await flush()
  assert.deepEqual(calls.map(call => call.provider), ['qoder', 'qoder'])
  documentRef.setHidden(true)
  assert.equal(timers.intervals.size, 0)
  timers.fireIntervals()
  await flush()
  assert.equal(calls.length, 2)
  documentRef.setHidden(false)
  await flush()
  assert.deepEqual(calls.map(call => call.provider), ['qoder', 'qoder', 'qoder'])
  assert.equal(calls.some(call => call.provider === 'trae'), false)
  store.stop()
  assert.equal(timers.intervals.size, 0)
  assert.equal(documentRef.listeners.size, 0)
  documentRef.setHidden(true)
  documentRef.setHidden(false)
  timers.fireIntervals()
  await flush()
  assert.equal(calls.length, 3)
})

test('custom refresh and timeout values are injectable', async (t) => {
  const hung = deferred()
  const { store, timers } = setup({ qoder: hung.promise }, {
    refreshMs: 123,
    timeoutMs: 456,
  })
  t.after(() => store.stop())
  store.start()
  await flush()
  assert.equal(timers.timeouts.size, 0, 'start alone must not create a request timeout')
  const loading = store.ensure('qoder')
  await flush()
  assert.deepEqual([...timers.timeouts.values()].map(task => task.delay), [456])
  assert.deepEqual([...timers.intervals.values()].map(task => task.delay), [123])
  timers.runTimeouts()
  await loading
  assert.equal(store.get('qoder', 'model').status, 'unavailable')
})

test('subscribers are notified independently for success and failure', async (t) => {
  const { store } = setup({ qoder: [models(['model', 'x1']), response({}, 500)] })
  t.after(() => store.stop())
  let calls = 0
  const unsubscribe = store.subscribe(() => { calls++ })
  store.subscribe(() => { throw new Error('subscriber cannot break refresh') })
  await store.ensure('qoder')
  assert.equal(calls, 1)
  await store.refresh()
  unsubscribe()
  assert.equal(store.get('qoder', 'model').status, 'stale')
})
