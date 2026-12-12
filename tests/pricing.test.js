import test from 'node:test'
import assert from 'node:assert/strict'
import { formatModelName, parseMultiplier } from '../src/client/pricing.js'

test('parses complete native credit multipliers, including zero and leading decimals', () => {
  const valid = new Map([
    ['x1 credits', 'x1'],
    ['x0.4 credits', 'x0.4'],
    ['x0.29', 'x0.29'],
    ['X0.06', 'x0.06'],
    ['x0', 'x0'],
    ['x.5', 'x.5'],
    ['x1.0', 'x1.0'],
    [' x12.50  ', 'x12.50'],
    ['x0.4   credits', 'x0.4'],
    ['x0.4 CREDITS', 'x0.4'],
  ])
  for (const [input, expected] of valid) assert.equal(parseMultiplier(input), expected, input)
})

test('rejects empty, partial, malformed, unitless, and prefixed values', () => {
  for (const input of [
    '', ' ', null, undefined, 0, 0.4, {}, [],
    '1', '0.4 credits', 'credits x0.4', 'xx0.4', 'x', 'x credits',
    'x. credits', 'x.4.2', 'x1x', 'x-1', 'x+1', 'x1e2', 'xInfinity',
    'xNaN', 'x0.4 credit', 'x0.4 credits extra', 'x0.4credit',
    'x0.4 pricing', '$0.0001', 'x 0.4',
  ]) assert.equal(parseMultiplier(input), null, String(input))
})

test('never derives a multiplier from USD pricing', () => {
  const metadata = { status: 'ok', modelFound: true, multiplier: null, updatedAt: 1 }
  assert.equal(formatModelName('model', metadata), 'model')
  assert.equal(metadata.pricing, undefined)
})

test('appends a native multiplier only for an ok or stale found model', () => {
  for (const status of ['ok', 'stale']) {
    assert.equal(formatModelName('model', {
      status, modelFound: true, multiplier: 'x0.4', updatedAt: 1,
    }), 'model·x0.4')
    assert.equal(formatModelName('model', {
      status, modelFound: true, multiplier: 'x0', updatedAt: 1,
    }), 'model·x0')
  }
})

test('preserves configured names during loading, failures, unknown status, and missing models', () => {
  for (const metadata of [
    undefined,
    null,
    { status: 'loading', modelFound: false, multiplier: null, updatedAt: null },
    { status: 'unavailable', modelFound: false, multiplier: null, updatedAt: null },
    { status: 'unsupported', modelFound: false, multiplier: null, updatedAt: null },
    { status: 'unknown', modelFound: true, multiplier: 'x0.4', updatedAt: 1 },
    { status: 'ok', modelFound: false, multiplier: null, updatedAt: 1 },
    { status: 'stale', modelFound: false, multiplier: null, updatedAt: 1 },
  ]) assert.equal(formatModelName('configured·x9', metadata), 'configured·x9')
})

test('strips a valid old suffix before replacing it, preventing duplicates', () => {
  const metadata = { status: 'ok', modelFound: true, multiplier: 'x0.29', updatedAt: 1 }
  assert.equal(formatModelName('model·x0.4', metadata), 'model·x0.29')
  assert.equal(formatModelName('model · X0.4  ', metadata), 'model·x0.29')
  assert.equal(formatModelName('model·x.5', metadata), 'model·x0.29')
  assert.equal(formatModelName('model·x0 extra', metadata), 'model·x0 extra·x0.29')
})

test('removes only a valid old suffix when fresh metadata has no multiplier', () => {
  const metadata = { status: 'ok', modelFound: true, multiplier: null, updatedAt: 1 }
  assert.equal(formatModelName('model·x0.4', metadata), 'model')
  assert.equal(formatModelName('model·x0', metadata), 'model')
  assert.equal(formatModelName('model·x0.4 credits', metadata), 'model·x0.4 credits')
  assert.equal(formatModelName('model·x1e2', metadata), 'model·x1e2')
  assert.equal(formatModelName('model·xNaN', metadata), 'model·xNaN')
})
