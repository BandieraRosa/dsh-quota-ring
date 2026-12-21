/** Presentation-only formatting. Raw values and freshness live in the store. */

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function numberFormatter(locale, options) {
  return new Intl.NumberFormat(locale, options)
}

function formatExpiry(value, locale, timeZone) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone,
  }).format(date) + ' 到期'
}

function formatUpdatedAt(timestamp, now, locale) {
  const date = new Date(timestamp)
  if (!finite(timestamp) || Number.isNaN(date.getTime())) return null
  const diff = timestamp - now
  const absSeconds = Math.round(Math.abs(diff) / 1000)
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (absSeconds < 60) return '刚刚更新'
  if (absSeconds < 3600) return formatter.format(Math.trunc(diff / 60000), 'minute') + '更新'
  if (absSeconds < 86400) return formatter.format(Math.trunc(diff / 3600000), 'hour') + '更新'
  const days = Math.trunc(diff / 86400000)
  if (Math.abs(days) < 7) return formatter.format(days, 'day') + '更新'
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date) + ' 更新'
}

/**
 * @returns {{compact: string|null, detail: string, fillRatio: number|null}}
 * `compact` is intentionally omitted for crowded model-option rows.
 */
export function formatQuota(providerId, data, placement = 'trigger', options = {}) {
  const who = providerId || '当前 provider'
  const locale = options.locale
    || (typeof navigator !== 'undefined' ? navigator.language : 'zh-CN')
  const now = options.now ?? Date.now()
  const timeZone = options.timeZone
  const showCompact = placement !== 'option'

  if (!data || data.status === 'loading') {
    return { compact: showCompact ? '…' : null, detail: who + '：额度查询中…', fillRatio: null }
  }
  if (data.status === 'unsupported') {
    return { compact: showCompact ? '—' : null, detail: who + '：未接入额度查询', fillRatio: null }
  }
  if (data.status === 'unavailable') {
    return {
      compact: showCompact ? '—' : null,
      detail: who + '：额度暂不可用，将自动重试',
      fillRatio: null,
    }
  }

  const ratio = finite(data.ratio)
  const remaining = finite(data.remaining)
  const total = finite(data.total)
  const balance = finite(data.balance)
  const photon = finite(data.photon)
  const number = numberFormatter(locale, { maximumFractionDigits: 2 })
  const currency = numberFormatter(locale, {
    style: 'currency', currency: 'CNY', currencyDisplay: 'narrowSymbol',
  })
  const parts = []
  let compact = null
  const effectiveRatio = ratio ?? (remaining !== null && total !== null && total > 0
    ? remaining / total
    : null)

  // Signed-out / failed-refresh accounts must never look healthy, even when a
  // stale cached ratio is still available for the tooltip.
  if (data.status === 'error' || data.accountError === true) {
    const parts = ['账号已掉线或刷新失败，请检查网关登录态']
    if (remaining !== null && total !== null && total > 0) {
      const percent = Math.round(Math.max(0, Math.min(1, effectiveRatio)) * 100)
      parts.push('上次缓存：剩余 ' + number.format(remaining) + ' / '
        + number.format(total) + '（' + percent + '%）')
    } else if (ratio !== null) {
      const percent = Math.round(Math.max(0, Math.min(1, ratio)) * 100)
      parts.push('上次缓存：剩余 ' + percent + '%')
    } else if (balance !== null) {
      parts.push('上次缓存：余额 ' + currency.format(balance))
      if (photon !== null) parts.push('光子 ' + number.format(photon))
    }
    const updated = formatUpdatedAt(data.updatedAt, now, locale)
    if (updated) parts.push(updated)
    return {
      compact: showCompact ? '!' : null,
      detail: who + '：' + parts.join(' · '),
      // Without a cached ratio a full red ring is louder and safer than no
      // ring at all; callers treat an error as red regardless of this value.
      fillRatio: effectiveRatio === null || effectiveRatio <= 0 ? 1 : Math.min(1, effectiveRatio),
    }
  }

  if (remaining !== null && total !== null && total > 0) {
    const percent = Math.round(Math.max(0, Math.min(1, effectiveRatio)) * 100)
    compact = percent + '%'
    parts.push('剩余 ' + number.format(remaining) + ' / ' + number.format(total) + '（' + percent + '%）')
  } else if (ratio !== null) {
    const percent = Math.round(Math.max(0, Math.min(1, ratio)) * 100)
    compact = percent + '%'
    parts.push('剩余 ' + percent + '%')
  } else if (balance !== null) {
    compact = currency.format(balance)
    parts.push('余额 ' + currency.format(balance))
    if (photon !== null) parts.push('光子 ' + number.format(photon))
  } else {
    compact = '—'
    parts.push('暂无可用读数，将自动重试')
  }

  // Expiry is independent of the quota form: a plan with a percentage still
  // needs its expiry date in the details.
  const expiry = formatExpiry(data.expiresAt, locale, timeZone)
  if (expiry) parts.push(expiry)
  if (data.status === 'stale') parts.push('数据可能过期')
  const updated = formatUpdatedAt(data.updatedAt, now, locale)
  if (updated) parts.push(updated)

  return {
    compact: showCompact ? compact : null,
    detail: who + '：' + parts.join(' · '),
    fillRatio: effectiveRatio === null ? null : Math.max(0, Math.min(1, effectiveRatio)),
  }
}
