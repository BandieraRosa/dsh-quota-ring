const MULTIPLIER_PATTERN = /^\s*[xX](\d+(?:\.\d+)?|\.\d+)(?:\s+credits)?\s*$/i
const NAME_SUFFIX_PATTERN = /\s*·\s*[xX](?:\d+(?:\.\d+)?|\.\d+)\s*$/

/** Parse the native credit token without consulting or deriving from USD pricing. */
export function parseMultiplier(credits) {
  if (typeof credits !== 'string') return null
  const match = MULTIPLIER_PATTERN.exec(credits)
  return match ? 'x' + match[1] : null
}

/** Presentation only: model ids never pass through this function. */
export function formatModelName(configuredName, metadata) {
  if (typeof configuredName !== 'string') return configuredName
  if (!metadata || (metadata.status !== 'ok' && metadata.status !== 'stale')
    || metadata.modelFound !== true) return configuredName

  const base = configuredName.replace(NAME_SUFFIX_PATTERN, '')
  const multiplier = parseMultiplier(metadata.multiplier)
  return multiplier === null ? base : base + '·' + multiplier
}
