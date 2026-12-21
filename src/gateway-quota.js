/**
 * Read-only Agent2API quota aggregation from the gateway's SQLite database.
 *
 * The gateway stores one cached reading per account in
 * `account_usage_records` (usage JSON + remaining projection + last success
 * timestamp). This module only reads the two tables needed to rebuild the
 * provider-level snapshot the ring consumes:
 *
 *   accounts(id, provider, enabled)
 *   account_usage_records(account_id, usage, remaining, unlimited, last_success_at, last_attempt_at, error)
 *
 * It never opens the database for writing and never reads the `kv` table
 * (which holds gateway API keys and panel secrets). The aggregation mirrors
 * the gateway's former local `/v1/quota` semantics:
 *   remaining = sum of cached account remaining values (derived from usage when
 *               the projection column is null, matching the gateway reader)
 *   total     = sum of usageTotal() per account
 *   ratio     = remaining / total when total > 0, otherwise null
 *   stale     = accountsWithReading < accounts, or an enabled account reported
 *               an upstream error / a failed attempt newer than its last success
 *   accountError = at least one enabled account currently reports an error
 *
 * One structural difference: account rows are counted straight from `accounts`,
 * while the gateway's in-memory view omits rows that fail decryption. A corrupt
 * account row can therefore make `accounts`/`stale` differ in that failure case.
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'

export const DEFAULT_GATEWAY_DB_PATH = '/opt/ai-gateway/agent2api/data/agent2api.db'

/** Default provider when an account row has no usable provider value (gateway routing fallback). */
const DEFAULT_PROVIDER = 'workbuddy'

// Rust's f64::from_str accepts decimal/scientific forms only; JS Number()
// also accepts 0x/0b/0o prefixes, so gate strings through the same grammar.
const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed || !DECIMAL_NUMBER.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** Only JSON numbers count for quotaSources[].total / credits[].total (gateway as_f64). */
function numericOnly(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** JS truthiness as used by the gateway's js_truthy helper. */
function jsTruthy(value) {
  if (value === null || value === undefined) return false
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') return value.length > 0
  return true
}

function isPercentUnit(unit) {
  if (typeof unit !== 'string') return false
  return ['%', 'percent', 'percentage'].includes(unit.trim().toLowerCase())
}

function nonLocalSources(usage) {
  if (!Array.isArray(usage.quotaSources)) return []
  return usage.quotaSources.filter(source => source && typeof source === 'object'
    && !Array.isArray(source)
    && source.localOnly !== true
    && source.localEstimate !== true)
}

function singleScalarWindow(usage, topUnit) {
  if (!Array.isArray(usage.windows)) return null
  const primary = usage.windows.filter(window => window && typeof window === 'object'
    && !Array.isArray(window)
    && window.aside !== true)
  if (primary.length !== 1) return null
  const window = primary[0]
  const unit = typeof window.unit === 'string' ? window.unit : topUnit
  const grouped = typeof window.group === 'string' && window.group.trim() !== ''
  const cycle = typeof window.window === 'string' && window.window.trim() !== ''
  const hasPercent = finiteNumber(window.remainingPercent) !== null
  const rolling = (finiteNumber(window.resetsAt) ?? 0) > 0
  if (isPercentUnit(unit) || grouped || cycle || hasPercent || rolling) return null
  return window
}

/**
 * Derive the primary remaining amount from a normalized usage object, matching
 * the gateway's `usage_records::extract_remaining` fallback order. Used only
 * when the database projection column is null.
 */
export function extractRemaining(usage) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) {
    return { remaining: null, unlimited: false }
  }
  const unlimited = jsTruthy(usage.unlimited)
  if (unlimited) return { remaining: null, unlimited: true }
  if (Object.hasOwn(usage, 'totalLeft')) return { remaining: finiteNumber(usage.totalLeft), unlimited: false }
  if (Object.hasOwn(usage, 'available')) return { remaining: finiteNumber(usage.available), unlimited: false }

  const topUnit = typeof usage.unit === 'string' ? usage.unit : ''
  if (isPercentUnit(topUnit)) return { remaining: null, unlimited: false }

  const sources = nonLocalSources(usage)
  const account = sources.find(source => source.id === 'account')
  if (account) {
    if (jsTruthy(account.unlimited)) return { remaining: null, unlimited: true }
    const unit = typeof account.unit === 'string' ? account.unit : topUnit
    if (isPercentUnit(unit)) return { remaining: null, unlimited: false }
    return { remaining: finiteNumber(account.remaining), unlimited: false }
  }
  if (sources.length === 1) {
    const source = sources[0]
    if (jsTruthy(source.unlimited)) return { remaining: null, unlimited: true }
    const unit = typeof source.unit === 'string' ? source.unit : topUnit
    const rolling = (finiteNumber(source.resetsAt) ?? 0) > 0
    if (!isPercentUnit(unit) && !rolling) {
      return { remaining: finiteNumber(source.remaining), unlimited: false }
    }
    return { remaining: null, unlimited: false }
  }
  if (sources.length > 1) return { remaining: null, unlimited: false }

  const window = singleScalarWindow(usage, topUnit)
  if (window) {
    if (jsTruthy(window.unlimited)) return { remaining: null, unlimited: true }
    const remaining = finiteNumber(window.remaining) ?? finiteNumber(window.balance)
    return { remaining, unlimited: false }
  }
  return { remaining: null, unlimited: false }
}

/**
 * Capacity ("total") for one cached usage object, matching the gateway's
 * former local `/v1/quota` implementation:
 *   1. sum of non-unlimited `quotaSources[].total` (when at least one > 0)
 *   2. `subscription.totalQuota` (number or numeric string)
 *   3. sum of `credits[].total` (when at least one > 0)
 */
export function usageTotal(usage) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return 0

  if (Array.isArray(usage.quotaSources)) {
    let total = 0
    let matched = false
    for (const source of usage.quotaSources) {
      if (!source || typeof source !== 'object') continue
      if (source.unlimited === true) continue
      const value = numericOnly(source.total)
      if (value !== null && value > 0) {
        total += value
        matched = true
      }
    }
    if (matched) return total
  }

  const subscription = usage.subscription
  if (subscription && typeof subscription === 'object' && !Array.isArray(subscription)) {
    const value = finiteNumber(subscription.totalQuota)
    if (value !== null && value > 0) return value
  }

  if (Array.isArray(usage.credits)) {
    let total = 0
    let matched = false
    for (const credit of usage.credits) {
      if (!credit || typeof credit !== 'object') continue
      const value = numericOnly(credit.total)
      if (value !== null && value > 0) {
        total += value
        matched = true
      }
    }
    if (matched) return total
  }

  return 0
}

function asciiLower(text) {
  return text.replace(/[A-Z]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 32))
}

function normalizeProvider(raw) {
  // public_account() projects record.provider(): missing/non-string/blank ->
  // default provider; otherwise trimmed. provider_of() then trims and ASCII-
  // lowercases it. The aggregator never sees an empty result.
  if (typeof raw !== 'string') return DEFAULT_PROVIDER
  const trimmed = raw.trim()
  return trimmed ? asciiLower(trimmed) : DEFAULT_PROVIDER
}

/**
 * Aggregate account rows into the provider snapshot shape consumed by the
 * client store. Rows are `{ provider, remaining, unlimited, last_success_at,
 * last_attempt_at, error, enabled, usage }`. `usage` may be a JSON string or an
 * already-parsed object. Raw `error` text is deliberately never returned.
 */
export function aggregateQuota(rows) {
  const providers = new Map()

  for (const row of rows || []) {
    if (!row) continue
    const provider = normalizeProvider(row.provider)
    let entry = providers.get(provider)
    if (!entry) {
      entry = {
        remaining: 0,
        total: 0,
        updatedAt: 0,
        accounts: 0,
        withReading: 0,
        withError: 0,
        attemptFailed: false,
      }
      providers.set(provider, entry)
    }
    entry.accounts += 1

    // Missing `enabled` means enabled: older callers/tests only pass quota
    // fields. Disabled accounts must not turn the provider into an alert.
    const enabled = row.enabled === undefined ? true : Number(row.enabled) !== 0
    const lastSuccess = Number(row.last_success_at)
    const safeLastSuccess = Number.isFinite(lastSuccess) ? lastSuccess : 0
    if (enabled) {
      if (typeof row.error === 'string' && row.error.trim().length > 0) {
        entry.withError += 1
      }
      const lastAttempt = Number(row.last_attempt_at)
      if (Number.isFinite(lastAttempt) && lastAttempt > safeLastSuccess && lastAttempt > 0) {
        entry.attemptFailed = true
      }
    }

    let usage = row.usage
    if (typeof usage === 'string') {
      try { usage = JSON.parse(usage) } catch { usage = null }
    }
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)) usage = null

    if (!Number.isFinite(lastSuccess) || lastSuccess === 0) continue

    // Mirrors row_to_record(): derive from usage only when the projection is
    // NULL and the row is not marked unlimited. The quota aggregator then uses
    // any non-null remaining, regardless of the unlimited flag.
    const unlimitedValue = Number(row.unlimited)
    const unlimited = Number.isFinite(unlimitedValue) && unlimitedValue !== 0
    let remaining = finiteNumber(row.remaining)
    if (remaining === null && !unlimited && usage) {
      remaining = extractRemaining(usage).remaining
    }
    if (remaining === null) continue

    entry.remaining += remaining
    entry.total += usageTotal(usage)
    entry.updatedAt = Math.max(entry.updatedAt, lastSuccess)
    entry.withReading += 1
  }

  const out = {}
  for (const provider of [...providers.keys()].sort()) {
    const entry = providers.get(provider)
    out[provider] = {
      remaining: entry.remaining,
      total: entry.total,
      ratio: entry.total > 0 ? Math.min(1, Math.max(0, entry.remaining / entry.total)) : null,
      updatedAt: entry.updatedAt,
      accounts: entry.accounts,
      accountsWithReading: entry.withReading,
      accountsWithError: entry.withError,
      accountError: entry.withError > 0,
      stale: entry.withReading < entry.accounts || entry.withError > 0 || entry.attemptFailed,
    }
  }
  return { providers: out }
}

/**
 * Open the gateway database read-only and return the provider snapshot.
 * Throws when the file is missing or unreadable; callers keep their last good
 * snapshot and mark the source stale.
 */
export function readGatewayQuota(dbPath = DEFAULT_GATEWAY_DB_PATH) {
  if (typeof dbPath !== 'string' || !dbPath.trim()) throw new Error('gateway_db_path_missing')
  if (!existsSync(dbPath)) throw new Error('gateway_db_missing')
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    db.exec('PRAGMA query_only = ON')
    db.exec('PRAGMA busy_timeout = 1000')
    const rows = db.prepare(
      `SELECT a.provider AS provider,
              a.enabled AS enabled,
              r.remaining AS remaining,
              r.unlimited AS unlimited,
              r.last_success_at AS last_success_at,
              r.last_attempt_at AS last_attempt_at,
              r.error AS error,
              r.usage AS usage
         FROM accounts a
         LEFT JOIN account_usage_records r ON r.account_id = a.id`,
    ).all()
    return aggregateQuota(rows)
  } finally {
    try { db.close() } catch { /* best effort */ }
  }
}
