/**
 * 剩余额度圆环。
 *
 * 形态：14×14 的 SVG 环形进度条，紧跟在模型名后面。
 * 颜色：剩余 >50% 绿 / 20~50% 黄 / <20% 红 / 无数据灰。
 *
 * 两种数据形态：
 * - 有比例（网关各家、Bohrium 套餐）→ 画实心弧
 * - 只有金额（Bohrium 按量 Key）→ 画空心灰环，提示里给金额
 */
import { useEffect, useState } from 'react'

const SIZE = 14
const STROKE = 2.2
const R = (SIZE - STROKE) / 2
const C = 2 * Math.PI * R

const COLORS = {
  ok: '#22c55e',
  warn: '#eab308',
  low: '#ef4444',
  muted: '#9ca3af',
}

/** 按剩余比例取色调。ratio 为 null 时返回 muted（灰环）。 */
function toneOf(ratio) {
  if (ratio === null || ratio === undefined) return 'muted'
  if (ratio > 0.5) return 'ok'
  if (ratio >= 0.2) return 'warn'
  return 'low'
}

function formatTip(providerId, data) {
  const who = providerId || '当前 provider'
  if (!data) return who + '：该 provider 未提供额度数据'

  const parts = []
  const hasRatio = typeof data.ratio === 'number'
  const hasAmount = typeof data.remaining === 'number' && typeof data.total === 'number' && data.total > 0

  if (hasAmount) {
    parts.push('剩余 ' + data.remaining + ' / ' + data.total + '（' + Math.round(data.ratio * 100) + '%）')
  } else if (hasRatio) {
    parts.push('剩余 ' + Math.round(data.ratio * 100) + '%')
  } else if (data.detail) {
    parts.push(data.detail)
  } else {
    return who + '：该 provider 未提供额度数据'
  }

  if (data.stale) {
    parts.push('部分账号暂无读数')
  } else if (typeof data.updatedAt === 'number' && data.updatedAt > 0) {
    const mins = Math.max(0, Math.round((Date.now() - data.updatedAt) / 60000))
    parts.push(mins < 1 ? '刚刚更新' : mins + ' 分钟前更新')
  }
  return who + '：' + parts.join(' · ')
}

export function QuotaRing({ providerId, store }) {
  const [, force] = useState(0)

  useEffect(() => {
    if (!store) return undefined
    return store.subscribe(() => force(n => n + 1))
  }, [store])

  // 切 provider 时立刻刷一次，避免短暂看到上一个 provider 的数据
  useEffect(() => {
    if (store && providerId) store.refresh()
  }, [store, providerId])

  const data = store ? store.get(providerId) : undefined
  const ratio = data && typeof data.ratio === 'number' ? data.ratio : null
  const color = COLORS[toneOf(ratio)]
  const filled = ratio === null ? 0 : Math.max(0, Math.min(1, ratio))

  return (
    <span
      data-quota-ring={providerId || ''}
      title={formatTip(providerId, data)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: SIZE,
        height: SIZE,
        marginLeft: 4,
        verticalAlign: 'middle',
        flex: '0 0 auto',
      }}
    >
      <svg width={SIZE} height={SIZE} viewBox={'0 0 ' + SIZE + ' ' + SIZE}>
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={R}
          fill="none"
          stroke={COLORS.muted}
          strokeOpacity={0.3}
          strokeWidth={STROKE}
        />
        {ratio === null ? null : (
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={R}
            fill="none"
            stroke={color}
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={C}
            strokeDashoffset={C * (1 - filled)}
            transform={'rotate(-90 ' + SIZE / 2 + ' ' + SIZE / 2 + ')'}
            style={{ transition: 'stroke-dashoffset 300ms ease' }}
          />
        )}
      </svg>
    </span>
  )
}
