import { parseMultiplier } from './pricing.js'

const PROVIDERS = ['qoder', 'trae', 'workbuddy', 'workbuddy-intl']
const REFRESH_MS = 60_000
const REQUEST_TIMEOUT_MS = 10_000
const MODELS_PATH = '/api/quota-ring/models'

function normalizeProvider(providerId) {
  return typeof providerId === 'string' ? providerId.toLowerCase() : ''
}

function empty(status, updatedAt = null) {
  return { status, modelFound: false, multiplier: null, updatedAt }
}

function parsePayload(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.data)) {
    throw new Error('bad models payload')
  }
  const models = new Map()
  for (const model of payload.data) {
    if (!model || typeof model !== 'object' || Array.isArray(model)
      || typeof model.id !== 'string') throw new Error('bad model payload')
    // Deliberately retain only native credits; pricing must never become a
    // fallback source for multiplier display.
    models.set(model.id, { multiplier: parseMultiplier(model.credits) })
  }
  return models
}

export function createPricingStore(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const now = options.now || Date.now
  const documentRef = options.documentRef
    ?? (typeof document === 'undefined' ? null : document)
  const setTimeoutImpl = options.setTimeoutImpl || globalThis.setTimeout
  const clearTimeoutImpl = options.clearTimeoutImpl || globalThis.clearTimeout
  const setIntervalImpl = options.setIntervalImpl || globalThis.setInterval
  const clearIntervalImpl = options.clearIntervalImpl || globalThis.clearInterval
  const refreshMs = options.refreshMs ?? REFRESH_MS
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS
  const providerIds = [...new Set((options.providers || PROVIDERS).map(normalizeProvider))]

  const states = new Map(providerIds.map(id => [id, {
    status: 'loading', snapshot: null, inflight: null, requested: false,
  }]))
  const listeners = new Set()
  let refreshInflight = null
  let timer = null
  let started = false

  function emit() {
    for (const listener of listeners) {
      try { listener() } catch { /* Subscribers are isolated from stores and peers. */ }
    }
  }

  async function request(providerId) {
    const controller = new AbortController()
    let timedOut = false
    let timeoutId
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeoutImpl(() => {
        timedOut = true
        controller.abort()
        reject(new Error('models request timed out'))
      }, timeoutMs)
    })
    const pending = Promise.resolve().then(async () => {
      const response = await fetchImpl(
        MODELS_PATH + '?provider=' + encodeURIComponent(providerId),
        {
          headers: { accept: 'application/json' },
          credentials: 'same-origin',
          signal: controller.signal,
        },
      )
      if (!response.ok) throw new Error('HTTP ' + response.status)
      return response.json()
    })
    // AbortController is only cooperative. Always observe late transport/body
    // failures so an abort-ignoring implementation cannot cause an unhandled
    // rejection after the timeout has won.
    pending.catch(() => {})
    try {
      const payload = await Promise.race([pending, timeout])
      if (timedOut) throw new Error('models request timed out')
      return payload
    } finally {
      clearTimeoutImpl(timeoutId)
    }
  }

  function load(providerId, force = false) {
    const state = states.get(providerId)
    if (!state) return Promise.resolve()
    if (state.inflight) return state.inflight
    if (!force && state.status === 'ok') return Promise.resolve()
    if (!state.snapshot) state.status = 'loading'

    const task = (async () => {
      try {
        const payload = await request(providerId)
        const models = parsePayload(payload)
        const updatedAt = typeof payload.fetchedAt === 'number' && Number.isFinite(payload.fetchedAt)
          ? payload.fetchedAt
          : now()
        state.snapshot = { models, updatedAt }
        state.status = payload.stale === true ? 'stale' : 'ok'
      } catch {
        state.status = state.snapshot ? 'stale' : 'unavailable'
      }
      emit()
    })().finally(() => {
      if (state.inflight === task) state.inflight = null
    })
    state.inflight = task
    return task
  }

  function ensure(providerId) {
    const id = normalizeProvider(providerId)
    const state = states.get(id)
    if (!state) return Promise.resolve()
    state.requested = true
    return load(id)
  }

  function refresh() {
    if (refreshInflight) return refreshInflight
    const requested = providerIds.filter(id => states.get(id).requested)
    const task = Promise.all(requested.map(id => load(id, true))).finally(() => {
      if (refreshInflight === task) refreshInflight = null
    })
    refreshInflight = task
    return task
  }

  function clearPolling() {
    if (timer !== null) clearIntervalImpl(timer)
    timer = null
  }

  function syncPolling() {
    clearPolling()
    if (!started || documentRef?.hidden) return
    void refresh()
    timer = setIntervalImpl(() => {
      if (!documentRef?.hidden) void refresh()
    }, refreshMs)
    if (typeof timer?.unref === 'function') timer.unref()
  }

  function onVisibilityChange() {
    syncPolling()
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get(providerId, modelId) {
      const state = states.get(normalizeProvider(providerId))
      if (!state) return empty('unsupported')
      const snapshot = state.snapshot
      if (!snapshot) return empty(state.status)
      const model = snapshot.models.get(modelId)
      if (!model) return empty(state.status, snapshot.updatedAt)
      return {
        status: state.status,
        modelFound: true,
        multiplier: model.multiplier,
        updatedAt: snapshot.updatedAt,
      }
    },
    ensure,
    refresh,
    start() {
      if (started) return
      started = true
      documentRef?.addEventListener?.('visibilitychange', onVisibilityChange)
      syncPolling()
    },
    stop() {
      started = false
      clearPolling()
      documentRef?.removeEventListener?.('visibilitychange', onVisibilityChange)
    },
  }
}
