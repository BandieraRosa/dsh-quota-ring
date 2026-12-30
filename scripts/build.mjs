#!/usr/bin/env node
/**
 * 把 src/client/index.jsx 打包成 lib/client.js（DSH 客户端插件格式）。
 *
 * 产物形态（与官方插件一致）：
 *   window.__ModuleLoader__.load({ id: <包名>, factory: require => { ... return module.exports } })
 *
 * 外部依赖（react / jsx-runtime / slots）一律走 factory 注入的 `require`，
 * 不打进包里 —— 宿主已经持有这些模块的单例。官方插件就是这么做的
 * （见 dsh-client-ui-settings-session-log/lib/client.js 里的
 * `require("react/jsx-runtime")`）。
 */
import { build } from 'esbuild'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

const externals = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-model-selection',
]

const shared = {
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: externals,
  // automatic: 用 react/jsx-runtime 的 jsx()/jsxs()/Fragment，
  // 与官方插件产物一致；classic 会去找全局 React，宿主里没有。
  jsx: 'automatic',
  logLevel: 'warning',
}

mkdirSync(resolve(root, 'lib'), { recursive: true })

// ---- 浏览器半身 ----
const bodyOut = resolve(root, 'lib/_body.js')
try {
  await build({
    ...shared,
    entryPoints: [resolve(root, 'src/client/index.jsx')],
    outfile: bodyOut,
  })

  let body = readFileSync(bodyOut, 'utf8')
  body = body.replace(/^\/\/# sourceMappingURL=.*$/gm, '').trimEnd()

  const wrapped = [
    '',
    'window.__ModuleLoader__.load({',
    'id:' + JSON.stringify(pkg.name) + ',',
    'factory:require=>{',
    'var module={exports:{}};var exports=module.exports;',
    'Object.defineProperty(exports,Symbol.toStringTag,{value:"Module"});',
    body,
    'return module.exports',
    '}',
    '});',
    '',
  ].join('\n')

  writeFileSync(resolve(root, 'lib/client.js'), wrapped)
} finally {
  rmSync(bodyOut, { force: true })
}

// ---- Host 半身 ----
await build({
  ...shared,
  format: 'esm',
  platform: 'node',
  entryPoints: [resolve(root, 'src/index.js')],
  outfile: resolve(root, 'lib/index.js'),
})

console.log('built: lib/client.js, lib/index.js')
