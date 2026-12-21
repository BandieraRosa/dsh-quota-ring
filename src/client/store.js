/**
 * Provider quota snapshots from Agent2API and the Host-owned Bohrium proxy.
 *
 * Each source owns its status independently: one failing source must not make
 * another source's successful values look fresh, nor erase its own last good
 * values. Formatting belongs to the presentation layer; this module keeps raw
 * numbers, timestamps and an explicit freshness state.
 */

const REFRESH_MS = 30_000
const REQUEST_TIMEOUT_MS = 10_000
const BALANCE_PATH = '/api/quota-ring/balance'
const QUOTA_PATH = '/api/quota-ring/quota'
const DEFAULT_GATEWAY_ALIASES = {
  minimax: 'minimax-code',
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

function publicSnapshot(entry) {
  const { source: _source, ...snapshot } = entry
  return snapshot
}

function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function timestampOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function createQuotaStore(options = {}) {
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

  const byProvider = new Map()
  const bohriumProviders = new Set((options.bohriumProviderIds || ['bohrium'])
    .map(id => String(id).toLowerCase()))
  const rawAliases = options.gatewayAliases === undefined ? DEFAULT_GATEWAY_ALIASES : options.gatewayAliases
  const gatewayAliases = new Map(
    rawAliases && typeof rawAliases === 'object' && !Array.isArray(rawAliases)
      ? Object.entries(rawAliases)
        .filter(([from, to]) => typeof from === 'string' && typeof to === 'string' && from.trim() && to.trim())
        .map(([from, to]) => [from.trim().toLowerCase(), to.trim().toLowerCase()])
      : [],
  )
  const listeners = new Set()
  const sources = {
    gateway: { status: 'loading' },
    bohrium: { status: 'loading' },
  }
  let timer = null
  let inflight = null
  let started = false

  function emit() {
    for (const fn of listeners) {
      try { fn() } catch { /* One subscriber cannot break the others. */ }
    }
  }

  async function request(url, init) {
    const controller = new AbortController()
    let timedOut = false
    let onAbort
    const externalSignal = init.signal
    if (externalSignal) {
      onAbort = () => controller.abort()
      if (externalSignal.aborted) controller.abort()
      else externalSignal.addEventListener('abort', onAbort, { once: true })
    }

    // A late fetch may still settle after timeout. Race it explicitly rather
    // than relying only on AbortController, which a transport may ignore.
    let timeoutId
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeoutImpl(() => {
        timedOut = true
        controller.abort()
        reject(new Error('quota request timed out'))
      }, timeoutMs)
    })

    const pendingResponse = Promise.resolve().then(async () => {
      const response = await fetchImpl(url, { ...init, signal: controller.signal })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      // Keep the same timeout alive through the complete body read. Headers
      // arriving is not success: a stalled response stream must not pin the
      // provider at loading or hold inflight forever.
      return response.json()
    })
    // Consume abort-ignoring transport/body failures that settle after the
    // timeout has already won the race.
    pendingResponse.catch(() => {})

    try {
      const result = await Promise.race([pendingResponse, timeout])
      if (timedOut) throw new Error('quota request timed out')
      return result
    } finally {
      clearTimeoutImpl(timeoutId)
      if (externalSignal && onAbort) externalSignal.removeEventListener('abort', onAbort)
    }
  }

  async function refreshGateway() {
    // Host aggregates the gateway's read-only SQLite snapshot and serves it on
    // this same-origin route: no API key or cross-origin CORS is needed.
    const body = await request(QUOTA_PATH, {
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (body?.ok === false) throw new Error('Agent2API quota unavailable')
    const providers = body && body.providers
    if (!providers || typeof providers !== 'object' || Array.isArray(providers)) {
      throw new Error('bad gateway payload')
    }

    return Object.entries(providers).map(([id, value]) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('bad provider payload')
      }
      const stale = value.stale === true
      const accountError = value.accountError === true
        || (typeof value.accountsWithError === 'number' && value.accountsWithError > 0)
      return [String(id).toLowerCase(), {
        status: accountError ? 'error' : (stale ? 'stale' : 'ok'),
        accountError,
        remaining: numberOrNull(value.remaining),
        total: numberOrNull(value.total),
        ratio: numberOrNull(value.ratio),
        balance: null,
        photon: null,
        expiresAt: null,
        updatedAt: timestampOrNull(value.updatedAt) ?? now(),
        source: 'gateway',
      }]
    })
  }

  async function refreshBohrium() {
    const body = await request(BALANCE_PATH, {
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (body && typeof body.provider === 'string') {
      bohriumProviders.add(body.provider.toLowerCase())
    }
    if (!body || body.ok !== true) throw new Error('Bohrium quota unavailable')
    const id = String(body.provider || 'bohrium').toLowerCase()
    const updatedAt = timestampOrNull(body.fetchedAt) ?? now()

    if (body.kind === 'plan') {
      const ratio = numberOrNull(body.ratio)
      if (ratio === null) throw new Error('bad plan payload')
      return [[id, {
        ...empty('ok'),
        ratio,
        expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
        updatedAt,
        source: 'bohrium',
      }]]
    }

    if (body.kind === 'payg') {
      const balance = numberOrNull(body.balance)
      if (balance === null) throw new Error('bad pay-as-you-go payload')
      return [[id, {
        ...empty('ok'),
        balance,
        photon: numberOrNull(body.photon),
        updatedAt,
        source: 'bohrium',
      }]]
    }
    throw new Error('unknown Bohrium payload')
  }

  function succeed(source, entries) {
    const received = new Set()
    for (const [id, entry] of entries) {
      received.add(id)
      byProvider.set(id, entry)
    }
    // Reconcile only the source that succeeded. A missing provider in one
    // response must never remove values fetched independently by the other.
    for (const [id, entry] of byProvider) {
      if (entry.source === source && !received.has(id)) byProvider.delete(id)
    }
    sources[source].status = 'ok'
  }

  function fail(source) {
    sources[source].status = 'unavailable'
    for (const entry of byProvider.values()) {
      if (entry.source === source && !entry.accountError) entry.status = 'stale'
    }
  }

  function refreshOnce() {
    if (inflight) return inflight

    const task = (async () => {
      // Commit each source independently. A timeout or other rejection is
      // contained, so the whole refresh itself never turns into an unhandled
      // rejection after one transport fails.
      await Promise.all([
        ['gateway', refreshGateway()],
        ['bohrium', refreshBohrium()],
      ].map(async ([source, promise]) => {
        try { succeed(source, await promise) }
        catch { fail(source) }
        emit()
      }))
    })().finally(() => {
      if (inflight === task) inflight = null
    })
    inflight = task
    return task
  }

  function clearPolling() {
    if (timer !== null) clearIntervalImpl(timer)
    timer = null
  }

  function syncPolling() {
    clearPolling()
    if (!started || documentRef?.hidden) return
    void refreshOnce()
    timer = setIntervalImpl(() => {
      if (!documentRef?.hidden) void refreshOnce()
    }, refreshMs)
    if (typeof timer?.unref === 'function') timer.unref()
  }

  function onVisibilityChange() {
    syncPolling()
  }

  return {
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    get(providerId) {
      if (!providerId) return undefined
      const id = String(providerId).toLowerCase()
      const alias = gatewayAliases.get(id)
      const entry = byProvider.get(id) ?? (alias ? byProvider.get(alias) : undefined)
      if (entry) return publicSnapshot(entry)
      const sourceName = bohriumProviders.has(id) ? 'bohrium' : 'gateway'
      const source = sources[sourceName]
      return empty(source.status === 'ok' ? 'unsupported' : source.status)
    },
    refresh: refreshOnce,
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
