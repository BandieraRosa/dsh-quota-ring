#!/usr/bin/env node
/**
 * Offline UI contract test: no browser or network required.
 * Verifies module loading, slot registration, model-name preservation and
 * placement-specific quota presentation with deterministic store snapshots.
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ELEM = Symbol.for('react.element')
function makeElement(type, props) {
  return { $$typeof: ELEM, type, props: props ?? {}, key: null, ref: null }
}
const reactStub = {
  useState: init => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: fn => fn(),
  useMemo: fn => fn(),
  useRef: value => ({ current: value }),
  createElement: makeElement,
  default: {},
}
const jsxRuntimeStub = {
  jsx: makeElement,
  jsxs: makeElement,
  Fragment: Symbol.for('react.fragment'),
}
const stubs = {
  react: reactStub,
  'react/jsx-runtime': jsxRuntimeStub,
  'react-dom': {},
}

let registered = null
const fakeRequire = name => stubs[name] || {}
const originalFetch = globalThis.fetch
const verifyFetchUrls = []
globalThis.fetch = async (url) => {
  verifyFetchUrls.push(String(url))
  if (String(url).startsWith('/api/quota-ring/models')) {
    return { ok: true, status: 200, json: async () => ({ data: [
      { id: 'Qwen4-Max', credits: 'x0.4 credits', pricing: { input: 1.4 } },
      { id: 'MiniMax-M4', credits: 'x0', pricing: null },
      { id: 'DeepSeek-Flash', credits: '', pricing: null },
    ] }) }
  }
  if (String(url) === '/api/quota-ring/balance') {
    return { ok: true, status: 200, json: async () => ({
      ok: true, provider: 'bohrium', kind: 'plan', ratio: 0.98,
      remainingPercent: 98, expiresAt: '2027-01-10T00:00:00Z', fetchedAt: Date.now(),
    }) }
  }
  if (String(url) === '/api/quota-ring/quota') {
    return { ok: true, status: 200, json: async () => ({
      ok: true, fetchedAt: Date.now(), providers: {
        qoder: { remaining: 98, total: 100, ratio: 0.98, updatedAt: Date.now(), stale: false },
      },
    }) }
  }
  throw new Error('unexpected verify fetch: ' + url)
}
globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      registered = { id, mod: factory(fakeRequire) }
    },
  },
}

new Function('window', readFileSync(resolve(root, 'lib/client.js'), 'utf8'))(globalThis.window)
assert.ok(registered, 'module must register with __ModuleLoader__')
assert.equal(registered.id, 'dsh-quota-ring')
assert.equal(typeof registered.mod.apply, 'function')
assert.deepEqual(registered.mod.inject, ['slots'])
console.log('✓ 模块注册与 inject')

let render = null
const ctx = {
  slots: {
    inject(name, fn) { fn() },
    register(spec, component) { render = component },
  },
}
const dispose = registered.mod.apply(ctx)
assert.equal(typeof render, 'function')
console.log('✓ 插槽注册')

// The harness executes effects but not a React renderer. Let those effects'
// promises settle, then inspect the resulting labels explicitly.
for (let i = 0; i < 12; i++) await Promise.resolve()

function walk(node, acc) {
  if (node == null || node === false) return
  if (typeof node === 'string' || typeof node === 'number') {
    acc.text += String(node)
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) walk(child, acc)
    return
  }
  if (typeof node !== 'object') return
  // SVG <title> is accessible description, not visible model-selector text.
  if (node.type === 'title') return
  const props = node.props || {}
  if (typeof node.type === 'function') {
    walk(node.type(props), acc)
    return
  }
  if (props['data-quota-ring'] !== undefined) acc.ring = props['data-quota-ring']
  if (props['data-quota-status'] !== undefined) acc.status = props['data-quota-status']
  if (props.title && !props['data-quota-ring']) acc.svgTitle = props.title
  if (props.title && props['data-quota-ring']) acc.title = props.title
  if (props['aria-label']) acc.ariaLabel = props['aria-label']
  walk(props.children, acc)
}

// Source-level composition and the production store are exercised through
// the built bundle above, not through a mocked model-label implementation.
const source = readFileSync(resolve(root, 'src/client/index.jsx'), 'utf8')
assert.match(source, /placement = 'trigger'/)
assert.match(source, /bohriumProviderIds/)
assert.equal(verifyFetchUrls.filter(url => url.startsWith('/api/quota-ring/models')).length, 0,
  'plugin start must not prefetch providers that have not been rendered')

function inspect(placement) {
  const out = render({
    provider: { id: 'qoder', name: 'Qoder' },
    model: { id: 'MiniMax-M4', name: 'MiniMax-M4·x0' },
    placement,
    selected: placement !== 'option',
  })
  const acc = { text: '', ring: null, status: null, title: '', ariaLabel: '', svgTitle: '' }
  walk(out, acc)
  assert.match(acc.text, /MiniMax-M4·x0/, 'model name must never disappear')
  assert.equal(acc.ring, 'qoder')
  assert.ok(acc.ariaLabel, 'every placement needs an accessible quota description')
  return acc
}

for (const placement of ['trigger', 'menu', 'option']) {
  const value = inspect(placement)
  assert.equal(value.status, 'ok')
  assert.match(value.title, /98%/)
  assert.equal(value.text.match(/·x0/g)?.length, 1, 'existing suffix must not duplicate')
  if (placement === 'option') {
    assert.equal(value.text, 'MiniMax-M4·x0', 'options keep only the ring after the name')
    assert.ok(value.ariaLabel, 'icon-only option needs an accessible name')
  } else {
    assert.match(value.text, /98%/, 'selected placements retain compact quota')
  }
}
console.log('✓ 三种 placement：名称、倍率、额度与可访问描述')

function inspectModel(id, name, providerId = 'qoder') {
  const acc = { text: '', ring: null, status: null, title: '', ariaLabel: '', svgTitle: '' }
  walk(render({ provider: { id: providerId, name: providerId }, model: { id, name }, placement: 'trigger' }), acc)
  return acc.text
}
// Trigger on-demand loading, then let the store update before re-rendering.
inspectModel('Qwen4-Max', 'Qwen4-Max')
for (let i = 0; i < 12; i++) await Promise.resolve()
assert.equal(inspectModel('Qwen4-Max', 'Qwen4-Max'), 'Qwen4-Max·x0.498%')
assert.equal(inspectModel('Qwen4-Max', 'Qwen4-Max·x0.4'), 'Qwen4-Max·x0.498%')
assert.equal(inspectModel('MiniMax-M4', 'MiniMax-M4'), 'MiniMax-M4·x098%')
assert.equal(inspectModel('DeepSeek-Flash', 'DeepSeek-Flash·x9.9'), 'DeepSeek-Flash98%',
  'native empty credits must remove the stale configured suffix')
assert.equal(inspectModel('Unknown-Model', 'Unknown-Model·x9.9'), 'Unknown-Model·x9.998%',
  'unknown model must preserve the configured fallback')
console.log('✓ 原生倍率追加、去重、x0 与未知模型回退')

// Test actual successful/stale/failure presentations using the pure formatter
// that the component uses; store.test.js independently covers its production
// source integration and reconciliation.
const { formatQuota } = await import(resolve(root, 'src/client/quota-format.js'))
const base = {
  status: 'ok', remaining: null, total: null, ratio: 0.98,
  balance: null, photon: null, expiresAt: '2027-01-10T00:00:00Z', updatedAt: Date.now(),
}
const success = formatQuota('qoder', base, 'trigger')
assert.equal(success.compact, '98%')
assert.match(success.detail, /2027.*到期/)
const stale = formatQuota('qoder', { ...base, status: 'stale' }, 'menu')
assert.equal(stale.compact, '98%')
assert.match(stale.detail, /数据可能过期/)
const failed = formatQuota('bohrium', { ...base, status: 'unavailable' }, 'trigger')
assert.equal(failed.compact, '—')
assert.match(failed.detail, /自动重试/)
assert.doesNotMatch(failed.detail, /0%/)
const errored = formatQuota('qoder', { ...base, status: 'error', accountError: true }, 'trigger')
assert.equal(errored.compact, '!')
assert.notEqual(errored.compact, '98%', 'an errored account must never look healthy')
assert.match(errored.detail, /账号已掉线或刷新失败，请检查网关登录态/)
assert.match(errored.detail, /上次缓存：剩余 98%/)
assert.equal(formatQuota('qoder', { ...base, status: 'error', accountError: true }, 'option').compact, null)
console.log('✓ 比例、到期、过期、失败与掉线告警语义')

// Exercise the remaining provider routes directly. This avoids treating the
// lightweight React stub as a full renderer or browser integration test.
const { createPricingStore } = await import(resolve(root, 'src/client/pricing-store.js'))
const extraStore = createPricingStore()
for (const providerId of ['trae', 'workbuddy', 'workbuddy-intl']) {
  await extraStore.ensure(providerId)
}
extraStore.stop()

const modelReads = verifyFetchUrls.filter(url => url.startsWith('/api/quota-ring/models'))
assert.deepEqual([...new Set(modelReads)].sort(), [
  '/api/quota-ring/models?provider=qoder',
  '/api/quota-ring/models?provider=trae',
  '/api/quota-ring/models?provider=workbuddy',
  '/api/quota-ring/models?provider=workbuddy-intl',
])
assert.ok(verifyFetchUrls.includes('/api/quota-ring/quota'))
assert.ok(verifyFetchUrls.includes('/api/quota-ring/balance'))
if (typeof dispose === 'function') dispose()
globalThis.fetch = originalFetch
console.log('✓ 离线 fetch 受控，不读取真实网关')

console.log('\n离线 UI 验证全部通过。')
