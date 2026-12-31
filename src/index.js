/**
 * dsh-quota-ring — Host 半身。
 *
 * 浏览器侧要画额度圆环，但两个数据源的性质不同：
 *
 * 1. Agent2API（qoder / trae / workbuddy / workbuddy-intl / minimax-code / scnet / longcat）
 *    额度读数缓存在网关 SQLite 的 account_usage_records 表。Host 半身以只读方式
 *    打开该库（只查 accounts 与 account_usage_records 两张表，绝不触碰存有
 *    网关 Key 的 kv 表），按 provider 聚合后经同源路由 /api/quota-ring/quota
 *    下发给浏览器 —— 不依赖本地 /v1/quota 补丁、不需要 Key、不需要跨源 CORS。
 *
 * 2. Bohrium（直连上游 open.bohrium.com）
 *    走 `GET /v1/billing/balance`。实测上游**没有放 CORS**
 *    （OPTIONS 预检直接 403，GET 也不回 Access-Control-Allow-Origin），
 *    浏览器发不出去。而且 Key 在 `~/.dsh/.credentials.yaml` 里，
 *    本来也不该下发到浏览器。
 *
 * 所以这里注册一个**同源**的精确路由 `/api/quota-ring/balance`：
 * 浏览器只跟 DSH 自己说话（同源，无 CORS），由 Host 进程带 Key 去请求上游。
 * 路由由 connection 的 exact Fetch 注册表管理，只有 owner Peer 能访问，
 * 且不经过 Gateway 的 JSON RPC 层 —— 这正是「非 JSON 的只读端点」的用法。
 *
 * 安全边界：
 * - Key 只存在于 Host 进程内存与 .credentials.yaml，不出现在任何响应里。
 * - 响应只含额度数字与到期时间，不含 plan_id 等标识。
 * - 只允许 GET，只读，不转发任何用户输入到上游。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_GATEWAY_DB_PATH, readGatewayQuota } from './gateway-quota.js'

/** 上游额度接口。注意：不能带查询参数，也不能带结尾斜杠（都会 404/400）。 */
const BALANCE_URL = 'https://open.bohrium.com/openapi/model-gateway/v1/billing/balance'

/**
 * 同源路由路径。connection 的 exact Fetch 注册表按完整 pathname 匹配；
 * 官方路由同样带 /api，不能把它误写成“/api 下的相对路径”。
 */
export const BALANCE_PATH = '/api/quota-ring/balance'

/** Provider-scoped model metadata for the label-side multiplier renderer. */
export const MODELS_PATH = '/api/quota-ring/models'

/** Provider-level quota snapshot aggregated by the Host from the gateway DB. */
export const QUOTA_PATH = '/api/quota-ring/quota'

const DEFAULT_MODEL_PROVIDERS = {
  qoder: 'A2API_KEY_QODER',
  trae: 'A2API_KEY_TRAE',
  workbuddy: 'A2API_KEY_WORKBUDDY',
  'workbuddy-intl': 'A2API_KEY_WORKBUDDY_INTL',
}

/** 上游结果缓存时长：余额变化慢，没必要每次都打上游。 */
const CACHE_MS = 60_000

/** 单次上游请求超时。 */
const TIMEOUT_MS = 15_000

export const inject = ['connection']

function stripInlineComment(raw) {
  let inSingle = false
  let inDouble = false
  let escaped = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (inDouble) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      if (ch === "'") {
        if (raw[i + 1] === "'") i++
        else inSingle = false
      }
      continue
    }
    if (ch === '"') { inDouble = true; continue }
    if (ch === "'") { inSingle = true; continue }
    if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim()
    }
  }
  return raw.trim()
}

function unwrapCredentialRaw(raw) {
  let value = stripInlineComment(raw)
  if (!value) return undefined
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    value = value.slice(1, -1).replaceAll("''", "'")
  } else if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try { value = JSON.parse(value) } catch { value = value.slice(1, -1) }
  }
  if (typeof value !== 'string') return undefined
  value = value.trim()
  if (!value) return undefined
  if (value.startsWith('{')) {
    try {
      const obj = JSON.parse(value)
      const key = obj?.key || obj?.api_key || obj?.apiKey
      return typeof key === 'string' && key.trim() ? key.trim() : undefined
    } catch { return undefined }
  }
  return value
}

/**
 * Parse one key value from `.credentials.yaml` without pulling a YAML parser.
 * Prioritizes entries inside the top-level `refs:` section, ignores comments
 * and sibling sections, and strips unquoted inline `#` comments.
 */
export function parseCredentialsValue(text, envName) {
  if (typeof text !== 'string' || !envName) return undefined
  const prefix = envName + ':'
  let section = null
  let refsValue
  let topValue
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    if (indent === 0) {
      const headerMatch = /^([A-Za-z0-9_.-]+):\s*(?:#.*)?$/.exec(line)
      if (headerMatch) {
        section = headerMatch[1]
        continue
      }
      section = null
      if (topValue === undefined && trimmed.startsWith(prefix)) {
        topValue = unwrapCredentialRaw(trimmed.slice(prefix.length))
      }
      continue
    }
    if (section === 'refs' && refsValue === undefined && trimmed.startsWith(prefix)) {
      refsValue = unwrapCredentialRaw(trimmed.slice(prefix.length))
    }
  }
  return refsValue !== undefined ? refsValue : topValue
}

/**
 * 从 credentials 文件里读 Bohrium Key。
 * DSH 把它存在 `refs.<NAME>` 下，值是 JSON 字符串或裸字符串，两种都兼容。
 */
function readBohriumKey(envName) {
  if (process.env[envName]) return process.env[envName]
  try {
    const file = join(process.env.DSH_HOME || join(homedir(), '.dsh'), '.credentials.yaml')
    const text = readFileSync(file, 'utf8')
    return parseCredentialsValue(text, envName)
  } catch {
    return undefined
  }
}

/** 把上游的两种返回形态归一成 { ratio, remainingPercent, expiresAt, kind }。 */
function normalize(body) {
  if (body && typeof body.remaining_percent === 'number') {
    // 套餐 Key：只有百分比
    return {
      kind: 'plan',
      ratio: Math.max(0, Math.min(1, body.remaining_percent / 100)),
      remainingPercent: body.remaining_percent,
      expiresAt: typeof body.expires_at === 'string' ? body.expires_at : null,
    }
  }
  if (body && typeof body.balance === 'number') {
    // 按量 Key：余额（元）与光子，没有「总额」，画不出比例
    return {
      kind: 'payg',
      ratio: null,
      balance: body.balance,
      photon: typeof body.photon === 'number' ? body.photon : null,
      expiresAt: null,
    }
  }
  return null
}

function modelGatewayConfig(config) {
  const raw = config.modelGateway || {}
  const url = new URL(raw.baseURL || 'http://127.0.0.1:3065/v1')
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    throw new Error('modelGateway.baseURL must use loopback HTTP')
  }
  const configured = raw.providers || DEFAULT_MODEL_PROVIDERS
  const providers = {}
  for (const id of Object.keys(DEFAULT_MODEL_PROVIDERS)) {
    const envName = configured[id]
    if (typeof envName === 'string' && /^[A-Z][A-Z0-9_]*$/.test(envName)) providers[id] = envName
  }
  return { baseURL: raw.baseURL || 'http://127.0.0.1:3065/v1', providers }
}

/** Fetch headers and the complete body under one bounded deadline. */
async function fetchJson(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController()
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('timeout'))
    }, timeoutMs)
  })
  const pending = Promise.resolve().then(async () => {
    const response = await fetchImpl(url, { ...init, signal: controller.signal })
    if (!response.ok) throw new Error('http_' + response.status)
    return response.json()
  })
  pending.catch(() => {})
  try { return await Promise.race([pending, timeout]) }
  finally { clearTimeout(timer) }
}

/** Only public model metadata is allowed to cross the Host/browser boundary. */
function publicModels(body) {
  if (!Array.isArray(body?.data)) throw new Error('bad_payload')
  return body.data.filter(item => item && typeof item.id === 'string').map(item => ({
    id: item.id,
    credits: typeof item.credits === 'string' ? item.credits : null,
    pricing: item.pricing && typeof item.pricing === 'object' && !Array.isArray(item.pricing)
      ? item.pricing
      : null,
  }))
}

export function apply(ctx, config = {}, dependencies = {}) {
  const fetchImpl = dependencies.fetchImpl || globalThis.fetch
  const now = dependencies.now || Date.now
  const timeoutMs = dependencies.timeoutMs || TIMEOUT_MS
  const envName = config.apiKeyEnv || 'BOHRIUM_API_KEY'
  const providerId = (config.provider || 'bohrium').toLowerCase()
  const gateway = modelGatewayConfig(config)
  const gatewayDbPath = typeof config.gatewayDbPath === 'string' && config.gatewayDbPath.trim()
    ? config.gatewayDbPath
    : DEFAULT_GATEWAY_DB_PATH
  const modelCache = new Map()
  const modelInflight = new Map()

  let lastGoodBalance = null
  let balanceCache = null // { at, payload }
  let balanceInflight = null

  async function fetchQuota() {
    try {
      const snapshot = readGatewayQuota(gatewayDbPath)
      return { ok: true, ...snapshot, fetchedAt: now() }
    } catch (error) {
      // Keep diagnostics out of the browser: expose only a stable error code.
      const message = error instanceof Error ? error.message : ''
      const safeError = message === 'gateway_db_missing' || message === 'gateway_db_path_missing'
        ? message
        : 'gateway_db_error'
      return { ok: false, error: safeError }
    }
  }

  async function fetchBalance() {
    if (balanceCache && now() - balanceCache.at < CACHE_MS) return balanceCache.payload
    if (balanceInflight) return balanceInflight.then(result => result.payload)

    const task = (async () => {
      const fail = raw => {
        if (lastGoodBalance) return { payload: { ...lastGoodBalance, stale: true } }
        const safeError = raw === 'missing_key' || raw === 'timeout' || raw === 'bad_payload' || raw.startsWith('http_')
          ? raw
          : 'network'
        return { payload: { ok: false, error: safeError, provider: providerId } }
      }
      const key = readBohriumKey(envName)
      if (!key) return fail('missing_key')
      try {
        const body = await fetchJson(fetchImpl, BALANCE_URL, {
          headers: { authorization: 'Bearer ' + key, accept: 'application/json' },
        }, timeoutMs)
        const data = normalize(body)
        if (!data) return fail('bad_payload')
        const ts = now()
        lastGoodBalance = { ok: true, provider: providerId, ...data, stale: false, fetchedAt: ts }
        return { payload: lastGoodBalance }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'network'
        return fail(message)
      }
    })()

    balanceInflight = task
    try {
      const result = await task
      balanceCache = { at: now(), payload: result.payload }
      return result.payload
    } finally {
      balanceInflight = null
    }
  }

  async function fetchModels(provider) {
    const cached = modelCache.get(provider)
    if (cached && now() - cached.at < CACHE_MS) return cached.payload
    if (modelInflight.has(provider)) {
      return modelInflight.get(provider).then(result => result.payload)
    }

    const task = (async () => {
      const envName = gateway.providers[provider]
      if (!envName) return { payload: { ok: false, error: 'unsupported_provider', provider }, status: 400 }
      const key = readBohriumKey(envName)
      if (!key) {
        return {
          payload: cached?.payload.ok === true
            ? { ...cached.payload, stale: true }
            : { ok: false, error: 'missing_key', provider },
          status: 200,
        }
      }
      try {
        const body = await fetchJson(fetchImpl, gateway.baseURL.replace(/\/$/, '') + '/models', {
          headers: { authorization: 'Bearer ' + key, accept: 'application/json' },
        }, timeoutMs)
        return {
          payload: { ok: true, provider, data: publicModels(body), stale: false, fetchedAt: now() },
          status: 200,
        }
      } catch (error) {
        if (cached?.payload.ok === true) {
          return { payload: { ...cached.payload, stale: true }, status: 200 }
        }
        const message = error instanceof Error ? error.message : 'network'
        const safeError = message === 'timeout' || message === 'bad_payload' || message.startsWith('http_')
          ? message
          : 'network'
        return { payload: { ok: false, error: safeError, provider }, status: 200 }
      }
    })()

    modelInflight.set(provider, task)
    try {
      const result = await task
      modelCache.set(provider, { at: now(), payload: result.payload })
      return result.payload
    } finally {
      modelInflight.delete(provider)
    }
  }

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: MODELS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const provider = new URL(request.url).searchParams.get('provider')?.toLowerCase() || ''
        if (!Object.hasOwn(gateway.providers, provider)) {
          return Response.json({ ok: false, error: 'unsupported_provider', provider }, { status: 400 })
        }
        return Response.json(await fetchModels(provider), {
          status: 200,
          headers: { 'cache-control': 'no-store' },
        })
      },
    })
    return () => { if (typeof dispose === 'function') dispose() }
  }, 'quota-ring.models-route')

  // ctx.effect 把注册与注销绑在一起：插件卸载或 Context 销毁时自动摘掉路由，
  // 避免同一路径残留导致下次加载报 "already registered"。
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: QUOTA_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch() {
        const payload = await fetchQuota()
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            // 同源，无需 CORS；显式禁缓存，避免浏览器缓存压过网关库的实时读数
            'cache-control': 'no-store',
          },
        })
      },
    })
    return () => {
      if (typeof dispose === 'function') dispose()
    }
  }, 'quota-ring.quota-route')

  // ctx.effect 把注册与注销绑在一起：插件卸载或 Context 销毁时自动摘掉路由，
  // 避免同一路径残留导致下次加载报 "already registered"。
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: BALANCE_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch() {
        const payload = await fetchBalance()
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            // 同源，无需 CORS；显式禁缓存，避免浏览器缓存压过 Host 侧 60s 缓存
            'cache-control': 'no-store',
          },
        })
      },
    })
    return () => {
      if (typeof dispose === 'function') dispose()
    }
  }, 'quota-ring.balance-route')
}
