/**
 * 额度数据仓库：轮询 Agent2API 的 `GET /v1/quota`。
 *
 * 设计要点
 * ─────────
 * 1. **只读本地接口**。`/v1/quota` 在 Agent2API 侧读的是已有的额度快照，
 *    不会触发上游查询，所以这里可以放心按秒级刷新。
 * 2. **按 provider 缓存**。响应形如
 *    `{ providers: { qoder: { remaining, total, ratio, updatedAt, stale } } }`。
 * 3. **失败静默**。拿不到数据时 ratio 为 null，圆环显示灰色，不打扰用户。
 */

/** 轮询间隔（毫秒）。读本地缓存，开销极小。 */
const REFRESH_MS = 30_000

/**
 * 从 DSH 的 provider 配置里解析出 Agent2API 的 baseURL。
 * 所有 provider 共用同一个网关地址，取第一个即可。
 */
function resolveGateway() {
  const cfg = globalThis.__DSH_QUOTA_RING_CONFIG__
  if (cfg && typeof cfg.baseURL === 'string') {
    return { baseURL: cfg.baseURL.replace(/\/$/, ''), apiKey: cfg.apiKey }
  }
  // 回退：从页面同源推（DSH 与网关不同源时需显式配置）
  return { baseURL: 'http://127.0.0.1:3065/v1', apiKey: undefined }
}

export function createQuotaStore() {
  /** providerId -> { remaining, total, ratio, updatedAt, stale } */
  const byProvider = new Map()
  const listeners = new Set()
  let timer = null
  let inflight = null

  function emit() {
    for (const fn of listeners) {
      try { fn() } catch { /* 单个订阅者异常不影响其它 */ }
    }
  }

  async function refreshOnce() {
    if (inflight) return inflight
    const { baseURL, apiKey } = resolveGateway()
    const url = baseURL + '/quota'
    const headers = { accept: 'application/json' }
    if (apiKey) headers.authorization = 'Bearer ' + apiKey

    inflight = (async () => {
      try {
        const res = await fetch(url, { headers, credentials: 'omit' })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        const body = await res.json()
        const providers = body && body.providers
        if (!providers || typeof providers !== 'object') throw new Error('bad payload')
        byProvider.clear()
        for (const [id, v] of Object.entries(providers)) {
          byProvider.set(String(id).toLowerCase(), {
            remaining: typeof v?.remaining === 'number' ? v.remaining : null,
            total: typeof v?.total === 'number' ? v.total : null,
            ratio: typeof v?.ratio === 'number' ? v.ratio : null,
            updatedAt: typeof v?.updatedAt === 'number' ? v.updatedAt : null,
            stale: v?.stale === true,
          })
        }
        emit()
      } catch {
        // 静默：保留上一次的数据，圆环会因 stale 变灰
        for (const v of byProvider.values()) v.stale = true
        emit()
      } finally {
        inflight = null
      }
    })()

    return inflight
  }

  return {
    /** 订阅变化，返回取消函数。 */
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    /** 取某个 provider 的额度；没有数据返回 undefined。 */
    get(providerId) {
      if (!providerId) return undefined
      return byProvider.get(String(providerId).toLowerCase())
    },
    /** 立即刷新一次。 */
    refresh: refreshOnce,
    /** 启动轮询。重复调用安全。 */
    start() {
      if (timer !== null) return
      refreshOnce()
      timer = setInterval(refreshOnce, REFRESH_MS)
      if (typeof timer?.unref === 'function') timer.unref()
    },
    /** 停止轮询。 */
    stop() {
      if (timer === null) return
      clearInterval(timer)
      timer = null
    },
  }
}
