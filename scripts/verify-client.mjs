#!/usr/bin/env node
/**
 * 离线校验 lib/client.js：
 *  1) 能在 __ModuleLoader__ 下正常注册；
 *  2) factory 返回带 apply/inject；
 *  3) 用假 ctx 调 apply，捕获注册的插槽渲染函数；
 *  4) 用假的 provider/model 调渲染函数，检查输出里同时含「模型名」和「圆环」。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

// ---- 假的 react / jsx-runtime：只记录结构，不做真渲染 ----
const ELEM = Symbol.for('react.element')
function makeElement(type, props) {
  return { $$typeof: ELEM, type, props: props ?? {}, key: null, ref: null }
}
const reactStub = {
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useMemo: (fn) => fn(),
  useRef: (v) => ({ current: v }),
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

// ---- 假宿主 ----
let registered = null
const fakeRequire = (name) => {
  if (stubs[name]) return stubs[name]
  // 其它 DSH 包：返回空对象，插件不强依赖
  return {}
}

globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      const mod = factory(fakeRequire)
      registered = { id, mod }
    },
  },
}

// ---- 加载产物 ----
const code = readFileSync(resolve(root, 'lib/client.js'), 'utf8')
// eslint-disable-next-line no-new-func
new Function('window', code)(globalThis.window)

if (!registered) throw new Error('未调用 __ModuleLoader__.load')
const { id, mod } = registered
console.log('✓ 注册成功 id =', id)
if (typeof mod.apply !== 'function') throw new Error('exports.apply 不是函数')
if (!Array.isArray(mod.inject)) throw new Error('exports.inject 不是数组')
console.log('✓ inject =', JSON.stringify(mod.inject))

// ---- 调 apply，捕获插槽 ----
let slotName = null
let render = null
const ctx = {
  slots: {
    inject(name, fn) { fn() },
    register(spec, component) {
      slotName = spec.name
      render = component
    },
  },
}
mod.apply(ctx)
if (!render) throw new Error('apply 没有注册任何插槽')
console.log('✓ 插槽 =', slotName)

// ---- 渲染一次 ----
const out = render({
  provider: { id: 'qoder', name: 'Qoder' },
  model: { id: 'MiniMax-M4', name: 'MiniMax-M4·x0' },
  placement: 'trigger',
  selected: true,
})

/** 深搜 React 元素树，收集文本与 data-* 标记。 */
function walk(node, acc) {
  if (node == null || node === false) return acc
  if (typeof node === 'string' || typeof node === 'number') { acc.text += String(node); return acc }
  if (Array.isArray(node)) { node.forEach(n => walk(n, acc)); return acc }
  if (typeof node === 'object') {
    if (node.type === Symbol.for('react.fragment')) {
      walk(node.props?.children, acc); return acc
    }
    const p = node.props || {}
    // 函数组件：展开调用，递归看它实际渲染出什么
    if (typeof node.type === 'function') {
      walk(node.type(p), acc)
      return acc
    }
    if (p['data-quota-ring'] !== undefined) acc.ring = p['data-quota-ring']
    if (p.title) acc.titles.push(p.title)
    walk(p.children, acc)
  }
  return acc
}
const acc = { text: '', ring: null, titles: [] }
walk(out, acc)
console.log('✓ 渲染文本 =', JSON.stringify(acc.text))
console.log('✓ 圆环标记 =', acc.ring)
console.log('✓ title   =', acc.titles[0] ?? '(无)')

if (!acc.text.includes('MiniMax-M4')) throw new Error('渲染结果里没有模型名 —— 这会导致模型名消失')
if (acc.ring === null) throw new Error('渲染结果里没有圆环')
console.log('\n全部通过：模型名与圆环同时存在。')
