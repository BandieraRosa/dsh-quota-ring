import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function resolveDshModules() {
  if (process.env.DSH_INSTALL_DIR) {
    return join(process.env.DSH_INSTALL_DIR, 'node_modules')
  }
  const nvmDir = process.env.NVM_DIR || join(homedir(), '.nvm')
  const versionsDir = join(nvmDir, 'versions', 'node')
  if (existsSync(versionsDir)) {
    const versions = readdirSync(versionsDir)
      .map(name => {
        const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(name)
        return match ? { name, parts: match.slice(1).map(Number) } : null
      })
      .filter(Boolean)
      .sort((a, b) => {
        for (let i = 0; i < 3; i++) {
          if (b.parts[i] !== a.parts[i]) return b.parts[i] - a.parts[i]
        }
        return 0
      })
    for (const { name } of versions) {
      const candidate = join(versionsDir, name, 'lib/node_modules/@deepseek-ai/dsh/node_modules')
      if (existsSync(candidate)) return candidate
    }
  }
  return join(homedir(), '.nvm/versions/node/v26.14.0/lib/node_modules/@deepseek-ai/dsh/node_modules')
}

export const DSH_MODULES = resolveDshModules()
