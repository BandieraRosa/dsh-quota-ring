/**
 * 额度数据仓库：合并两个数据源。
 *
 * 1. **Agent2API**（qoder / trae / workbuddy / workbuddy-intl）
 *    轮询本机 `GET /v1/quota`。该接口读的是网关侧已有的额度快照，
 *    不会触发上游查询，所以按秒级刷新也没压力。带 CORS，浏览器可直连。
 *
 * 2. **Bohrium**（直连上游，`bohrium`）
 *    上游 `billing/balance` **没有放 CORS**（预检 403），浏览器发不出去。
 *    改由插件 Host 半身注册的同源路由 `/api/quota-ring/balance` 代理，
 *    Key 不出 Host 进程。这里只跟同源的 DSH 说话。
 *
 * 两个源的结果统一成同一个形状：
 *   { remaining, total, ratio, updatedAt, stale, detail }
 * 其中 Bohrium 套餐只有百分比（ratio 有值、remaining/total 为 null），
 * 按量 Key 只有余额（ratio 为 null、detail 里给金额）。
 */

/** 轮询间隔（毫秒）。 */
const REFRESH_MS = 30_000

/** Host 代理路由（同源，相对当前页面）。 */
const BALANCE_PATH = '/api/quota-ring/balance'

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
  /** providerId -> { remaining, total, ratio, updatedAt, stale, detail } */
  const byProvider = new Map()
  const listeners = new Set()
  let timer = null
  let inflight = null

  function emit() {
    for (const fn of listeners) {
      try { fn() } catch { /* 单个订阅者异常不影响其它 */ }
    }
  }

  function markAllStale() {
    for (const v of byProvider.values()) v.stale = true
  }

  /** 源 1：Agent2API 的 /v1/quota。 */
  async function refreshGateway() {
    const { baseURL, apiKey } = resolveGateway()
    const headers = { accept: 'application/json' }
    if (apiKey) headers.authorization = 'Bearer ' + apiKey

    const res = await fetch(baseURL + '/quota', { headers, credentials: 'omit' })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const body = await res.json()
    const providers = body && body.providers
    if (!providers || typeof providers !== 'object') throw new Error('bad payload')
    return Object.entries(providers).map(([id, v]) => [String(id).toLowerCase(), {
      remaining: typeof v?.remaining === 'number' ? v.remaining : null,
      total: typeof v?.total === 'number' ? v.total : null,
      ratio: typeof v?.ratio === 'number' ? v.ratio : null,
      updatedAt: typeof v?.updatedAt === 'number' ? v.updatedAt : null,
      stale: v?.stale === true,
      detail: null,
    }])
  }

  /**
   * 源 2：Bohrium，经 Host 同源代理。
   * 失败时返回空数组 —— 不影响网关那几家正常显示。
   */
  async function refreshBohrium() {
    const res = await fetch(BALANCE_PATH, {
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const body = await res.json()
    if (!body || body.ok !== true) return []
    const id = String(body.provider || 'bohrium').toLowerCase()

    if (body.kind === 'plan') {
      const pct = typeof body.remainingPercent === 'number' ? body.remainingPercent : null
      return [[id, {
        remaining: null,
        total: null,
        ratio: typeof body.ratio === 'number' ? body.ratio : null,
        updatedAt: typeof body.fetchedAt === 'number' ? body.fetchedAt : null,
        stale: false,
        detail: pct === null ? null : '套餐剩余 ' + pct + '%'
          + (body.expiresAt ? '，' + String(body.expiresAt).slice(0, 10) + ' 到期' : ''),
      }]]
    }

    // 按量 Key：余额是金额，没有总额，ratio 留空（圆环显示灰色 + 数字提示）
    return [[id, {
      remaining: null,
      total: null,
      ratio: null,
      updatedAt: typeof body.fetchedAt === 'number' ? body.fetchedAt : null,
      stale: false,
      detail: '余额 ¥' + body.balance
        + (typeof body.photon === 'number' ? '，光子 ' + body.photon : ''),
    }]]
  }

  async function refreshOnce() {
    if (inflight) return inflight

    inflight = (async () => {
      // 两个源互不影响：一个挂了另一个照常显示
      const results = await Promise.allSettled([refreshGateway(), refreshBohrium()])
      let anyOk = false

      for (const r of results) {
        if (r.status !== 'fulfilled') continue
        anyOk = true
        for (const [id, value] of r.value) byProvider.set(id, value)
      }

      if (!anyOk) markAllStale()
      emit()
      inflight = null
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
