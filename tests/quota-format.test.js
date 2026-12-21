import test from 'node:test'
import assert from 'node:assert/strict'
import { formatQuota } from '../src/client/quota-format.js'

const NOW = Date.parse('2027-01-01T00:00:00.000Z')
const base = {
  status: 'ok', remaining: null, total: null, ratio: null,
  balance: null, photon: null, expiresAt: null, updatedAt: NOW,
}

function format(data, placement = 'trigger') {
  return formatQuota('bohrium', data, placement, { now: NOW, locale: 'zh-CN', timeZone: 'UTC' })
}

test('selected placements show a glanceable percentage and full details', () => {
  const value = format({ ...base, ratio: 0.98, expiresAt: '2027-01-10T18:59:54.451Z' })
  assert.equal(value.compact, '98%')
  assert.equal(value.fillRatio, 0.98)
  assert.match(value.detail, /bohrium：剩余 98%/)
  assert.match(value.detail, /2027\/01\/10 到期/)
  assert.match(value.detail, /刚刚更新/)
})

test('remaining and total use locale number formatting', () => {
  const value = format({ ...base, remaining: 2632.76, total: 4600, ratio: 0.572339 })
  assert.equal(value.compact, '57%')
  assert.match(value.detail, /2,632\.76 \/ 4,600（57%）/)
})

test('amount-only sources display money, not a misleading empty percentage', () => {
  const value = format({ ...base, balance: 88.5, photon: 900 })
  assert.equal(value.compact, '¥88.50')
  assert.equal(value.fillRatio, null)
  assert.match(value.detail, /余额 ¥88\.50/)
  assert.match(value.detail, /光子 900/)
})

test('stale data stays visible and retains the last successful update', () => {
  const value = format({
    ...base, ratio: 0.2, status: 'stale', updatedAt: NOW - 3 * 60 * 60 * 1000,
  })
  assert.equal(value.compact, '20%')
  assert.match(value.detail, /数据可能过期/)
  assert.match(value.detail, /3\s*小时前\s*更新/)
  assert.doesNotMatch(value.detail, /部分账号/)
})

test('errored or signed-out accounts never show a healthy compact percentage', () => {
  const value = format({
    ...base,
    status: 'error',
    accountError: true,
    remaining: 99,
    total: 100,
    ratio: 0.99,
  })
  assert.equal(value.compact, '!')
  assert.notEqual(value.compact, '99%')
  assert.match(value.detail, /账号已掉线或刷新失败，请检查网关登录态/)
  assert.match(value.detail, /上次缓存：剩余 99 \/ 100（99%）/)
  assert.match(value.detail, /刚刚更新/)
  assert.equal(value.fillRatio, 0.99)

  const option = format({
    ...base,
    status: 'error',
    accountError: true,
    remaining: 99,
    total: 100,
    ratio: 0.99,
  }, 'option')
  assert.equal(option.compact, null)
  assert.match(option.detail, /账号已掉线或刷新失败/)
  assert.match(option.detail, /99%/)
})

test('accountError alone triggers the alert and an empty cache still fills the bad ring', () => {
  const value = format({
    ...base,
    status: 'ok',
    accountError: true,
    remaining: null,
    total: null,
    ratio: null,
    updatedAt: null,
  })
  assert.equal(value.compact, '!')
  assert.equal(value.fillRatio, 1)
  assert.match(value.detail, /账号已掉线或刷新失败/)
  assert.doesNotMatch(value.detail, /上次缓存/)
})

test('loading, unavailable, and unsupported have distinct accessible copy', () => {
  assert.equal(format({ ...base, status: 'loading', updatedAt: null }).compact, '…')
  assert.match(format({ ...base, status: 'loading', updatedAt: null }).detail, /查询中…/)
  const failed = format({ ...base, status: 'unavailable', updatedAt: null })
  assert.equal(failed.compact, '—')
  assert.match(failed.detail, /暂不可用/)
  assert.match(failed.detail, /自动重试/)
  assert.equal(formatQuota('unknown', { ...base, status: 'unsupported', updatedAt: null }).detail,
    'unknown：未接入额度查询')
})

test('remaining and total also drive the ring when ratio is omitted', () => {
  const value = format({ ...base, remaining: 10, total: 100 })
  assert.equal(value.compact, '10%')
  assert.equal(value.fillRatio, 0.1)
})

test('an out-of-range timestamp cannot crash model-selector rendering', () => {
  const value = format({ ...base, ratio: 0.98, updatedAt: Number.MAX_VALUE })
  assert.equal(value.compact, '98%')
  assert.doesNotMatch(value.detail, /更新/)
})

test('model options avoid repeating the compact percentage', () => {
  const value = format({ ...base, ratio: 0.4 }, 'option')
  assert.equal(value.compact, null)
  assert.match(value.detail, /剩余 40%/)
})
