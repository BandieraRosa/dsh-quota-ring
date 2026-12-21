/**
 * A quiet instrument alongside the selected model: the ring communicates
 * proportion; the adjacent number communicates the actual value.
 */
import { useEffect, useState } from 'react'
import { formatQuota } from './quota-format.js'

const SIZE = 14
const STROKE = 2.2
const R = (SIZE - STROKE) / 2
const C = 2 * Math.PI * R

const COLORS = {
  ok: 'var(--dsw-alias-state-success-primary, #16a34a)',
  warn: 'var(--dsw-alias-state-warn-primary, #ca8a04)',
  low: 'var(--dsw-alias-state-error-primary, #dc2626)',
  muted: 'var(--dsw-alias-label-dimmed, #9ca3af)',
}

function toneOf(ratio, data) {
  if (data?.status === 'error' || data?.accountError === true) return 'low'
  if (ratio === null) return 'muted'
  if (ratio > 0.5) return 'ok'
  if (ratio >= 0.2) return 'warn'
  return 'low'
}

export function QuotaRing({ providerId, store, placement = 'trigger' }) {
  const [, force] = useState(0)

  useEffect(() => {
    if (!store) return undefined
    return store.subscribe(() => force(n => n + 1))
  }, [store])

  useEffect(() => {
    if (store && providerId) void store.refresh()
  }, [store, providerId])

  const data = store ? store.get(providerId) : undefined
  const formatted = formatQuota(providerId, data, placement)
  const ratio = formatted.fillRatio
  const errored = data?.status === 'error' || data?.accountError === true
  const color = COLORS[toneOf(ratio, data)]

  return (
    <span
      data-quota-ring={providerId || ''}
      data-quota-status={data?.status || 'loading'}
      title={formatted.detail}
      role="img"
      aria-label={formatted.detail}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        marginLeft: 4,
        verticalAlign: 'middle',
        flex: '0 0 auto',
        whiteSpace: 'nowrap',
        fontSize: 12,
        lineHeight: '16px',
        fontVariantNumeric: 'tabular-nums',
        color: 'var(--dsw-alias-label-caption, inherit)',
      }}
    >
      <svg
        width={SIZE}
        height={SIZE}
        viewBox={'0 0 ' + SIZE + ' ' + SIZE}
        aria-hidden="true"
      >
        <circle
          cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none"
          stroke={COLORS.muted} strokeOpacity={0.45} strokeWidth={STROKE}
        />
        {ratio === null ? null : (
          <circle
            cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none"
            stroke={color} strokeWidth={STROKE} strokeLinecap="round"
            strokeDasharray={C} strokeDashoffset={C * (1 - ratio)}
            transform={'rotate(-90 ' + SIZE / 2 + ' ' + SIZE / 2 + ')'}
          />
        )}
      </svg>
      {formatted.compact === null ? null : (
        <span style={errored ? { color: COLORS.low, fontWeight: 600 } : undefined}>
          {formatted.compact}
        </span>
      )}
    </span>
  )
}
