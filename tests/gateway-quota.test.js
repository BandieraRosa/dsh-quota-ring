import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { aggregateQuota, extractRemaining, readGatewayQuota, usageTotal } from '../src/gateway-quota.js'

function tempDb(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'quota-ring-gateway-'))
  const path = join(dir, 'agent2api.db')
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, provider TEXT NOT NULL, priority INTEGER NOT NULL, enabled INTEGER NOT NULL, added_at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE account_usage_records (account_id TEXT PRIMARY KEY, usage TEXT, error TEXT, code TEXT, remaining REAL, unlimited INTEGER NOT NULL DEFAULT 0, last_success_at INTEGER NOT NULL DEFAULT 0, last_attempt_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0, query_config TEXT NOT NULL DEFAULT '', query_request_id TEXT NOT NULL DEFAULT '', diagnostics TEXT);
  `)
  const insertAccount = db.prepare(
    'INSERT INTO accounts (id, provider, priority, enabled, added_at, data) VALUES (?, ?, 0, ?, 0, ?)',
  )
  const insertUsage = db.prepare(
    `INSERT INTO account_usage_records
       (account_id, usage, remaining, unlimited, last_success_at, error, last_attempt_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  for (const row of rows) {
    insertAccount.run(row.id, row.provider ?? '', row.enabled ?? 1, '{}')
    if (row.usage !== undefined) {
      insertUsage.run(
        row.id,
        typeof row.usage === 'string' ? row.usage : JSON.stringify(row.usage),
        row.remaining ?? null,
        row.unlimited ? 1 : 0,
        row.lastSuccess ?? 0,
        row.error ?? null,
        row.lastAttempt ?? 0,
      )
    }
  }
  db.close()
  return { dir, path }
}

test('usageTotal prefers quotaSources, then subscription.totalQuota, then credits', () => {
  assert.equal(usageTotal({ quotaSources: [{ total: 100 }, { total: 50 }, { total: 999, unlimited: true }], credits: [{ total: 7 }] }), 150)
  assert.equal(usageTotal({ quotaSources: [{ total: null }], subscription: { totalQuota: '375' }, credits: [{ total: 410 }] }), 375)
  assert.equal(usageTotal({ subscription: { totalQuota: 42 } }), 42)
  assert.equal(usageTotal({ credits: [{ total: 10 }, { total: 20 }] }), 30)
  assert.equal(usageTotal({ quotaSources: [{ total: 0 }], credits: [] }), 0)
  assert.equal(usageTotal(null), 0)
})

test('numeric parsing follows Rust f64::from_str, not JS Number prefixes', () => {
  assert.equal(extractRemaining({ available: '0x10' }).remaining, null)
  assert.equal(extractRemaining({ available: '0b10' }).remaining, null)
  assert.equal(extractRemaining({ available: ' 42 ' }).remaining, 42)
  assert.equal(extractRemaining({ available: '+.5' }).remaining, 0.5)
  assert.equal(extractRemaining({ available: '1e3' }).remaining, 1000)
  assert.equal(usageTotal({ subscription: { totalQuota: '0x10' } }), 0)
  assert.equal(usageTotal({ subscription: { totalQuota: ' 3.5 ' } }), 3.5)
})

test('extractRemaining mirrors the gateway fallback order', () => {
  assert.deepEqual(extractRemaining({ unlimited: true, available: 5 }), { remaining: null, unlimited: true })
  assert.deepEqual(extractRemaining({ totalLeft: 809 }), { remaining: 809, unlimited: false })
  assert.deepEqual(extractRemaining({ available: '12.5' }), { remaining: 12.5, unlimited: false })
  assert.deepEqual(extractRemaining({ unit: '%', windows: [{ remainingPercent: 50 }] }), { remaining: null, unlimited: false })
  assert.deepEqual(extractRemaining({ quotaSources: [{ id: 'account', remaining: 7, unit: 'credits' }] }), { remaining: 7, unlimited: false })
  assert.deepEqual(extractRemaining({ quotaSources: [{ id: 'only', remaining: 42, unit: 'tokens' }] }), { remaining: 42, unlimited: false })
  assert.deepEqual(extractRemaining({ quotaSources: [{ id: 'a', remaining: 1 }, { id: 'b', remaining: 2 }] }), { remaining: null, unlimited: false })
  assert.deepEqual(extractRemaining({ windows: [{ remaining: 11, unit: 'tokens' }] }), { remaining: 11, unlimited: false })
})

test('aggregateQuota sums per provider, tracks freshness and derives ratio', () => {
  const out = aggregateQuota([
    { provider: 'qoder', remaining: 1100, unlimited: 0, last_success_at: 2000, usage: JSON.stringify({ quotaSources: [{ total: 1500 }] }) },
    { provider: 'qoder', remaining: 100, unlimited: 0, last_success_at: 3000, usage: JSON.stringify({ quotaSources: [{ total: 500 }] }) },
    { provider: 'qoder', remaining: null, unlimited: 0, last_success_at: 0, usage: null },
    { provider: 'workbuddy', remaining: 809, unlimited: 0, last_success_at: 4000, usage: JSON.stringify({ subscription: { totalQuota: '3240' } }) },
    // Missing provider falls back to workbuddy (gateway routing fallback).
    { remaining: 5, unlimited: 0, last_success_at: 5000, usage: JSON.stringify({ available: 5 }) },
    // Blank provider also falls back to workbuddy (record.provider() semantics).
    { provider: '   ', remaining: 7, unlimited: 0, last_success_at: 6000, usage: JSON.stringify({ available: 7 }) },
    // Unlimited account with no numeric projection counts toward accounts only.
    { provider: 'unlimited', remaining: null, unlimited: 1, last_success_at: 6000, usage: JSON.stringify({ unlimited: true }) },
  ])
  assert.deepEqual(out.providers.qoder, {
    remaining: 1200, total: 2000, ratio: 0.6, updatedAt: 3000,
    accounts: 3, accountsWithReading: 2, accountsWithError: 0, accountError: false, stale: true,
  })
  assert.deepEqual(out.providers.workbuddy, {
    remaining: 821, total: 3240, ratio: 821 / 3240, updatedAt: 6000,
    accounts: 3, accountsWithReading: 3, accountsWithError: 0, accountError: false, stale: false,
  })
  assert.deepEqual(out.providers.unlimited, {
    remaining: 0, total: 0, ratio: null, updatedAt: 0,
    accounts: 1, accountsWithReading: 0, accountsWithError: 0, accountError: false, stale: true,
  })
})

test('aggregateQuota derives missing remaining from usage and ignores failed rows', () => {
  const out = aggregateQuota([
    { provider: 'trae', remaining: null, unlimited: 0, last_success_at: 1000, usage: JSON.stringify({ available: '12.5', quotaSources: [{ total: 50 }] }) },
    { provider: 'trae', remaining: 7, unlimited: 0, last_success_at: 0, usage: JSON.stringify({ available: 7 }) },
  ])
  assert.deepEqual(out.providers.trae, {
    remaining: 12.5, total: 50, ratio: 0.25, updatedAt: 1000,
    accounts: 2, accountsWithReading: 1, accountsWithError: 0, accountError: false, stale: true,
  })
})

test('aggregateQuota surfaces cached errors without leaking raw error text', () => {
  const out = aggregateQuota([
    {
      provider: 'qoder',
      enabled: 1,
      remaining: 99,
      unlimited: 0,
      last_success_at: 1_000,
      last_attempt_at: 2_000,
      error: '401 unauthorized: token signed out',
      usage: JSON.stringify({ quotaSources: [{ total: 100 }] }),
    },
  ])
  assert.deepEqual(out.providers.qoder, {
    remaining: 99,
    total: 100,
    ratio: 0.99,
    updatedAt: 1_000,
    accounts: 1,
    accountsWithReading: 1,
    accountsWithError: 1,
    accountError: true,
    stale: true,
  })
  assert.equal(Object.hasOwn(out.providers.qoder, 'error'), false)
  assert.doesNotMatch(JSON.stringify(out), /401|unauthorized|signed out/)
})

test('aggregateQuota treats a newer failed attempt as stale even without an error text', () => {
  const out = aggregateQuota([
    {
      provider: 'qoder',
      enabled: 1,
      remaining: 90,
      unlimited: 0,
      last_success_at: 1_000,
      last_attempt_at: 2_000,
      usage: JSON.stringify({ quotaSources: [{ total: 100 }] }),
    },
    {
      provider: 'trae',
      enabled: 1,
      remaining: 50,
      unlimited: 0,
      last_success_at: 2_000,
      last_attempt_at: 2_000,
      usage: JSON.stringify({ quotaSources: [{ total: 100 }] }),
    },
  ])
  assert.equal(out.providers.qoder.stale, true)
  assert.equal(out.providers.qoder.accountError, false)
  assert.equal(out.providers.qoder.accountsWithError, 0)
  assert.equal(out.providers.trae.stale, false)

  const noSuccess = aggregateQuota([
    {
      provider: 'minimax-code',
      enabled: 1,
      last_attempt_at: 2_000,
    },
  ])
  assert.equal(noSuccess.providers['minimax-code'].stale, true)
})

test('aggregateQuota ignores errors and attempts from disabled accounts', () => {
  const out = aggregateQuota([
    {
      provider: 'qoder',
      enabled: 0,
      remaining: 99,
      unlimited: 0,
      last_success_at: 1_000,
      last_attempt_at: 2_000,
      error: '401 unauthorized',
      usage: JSON.stringify({ quotaSources: [{ total: 100 }] }),
    },
  ])
  assert.deepEqual(out.providers.qoder, {
    remaining: 99,
    total: 100,
    ratio: 0.99,
    updatedAt: 1_000,
    accounts: 1,
    accountsWithReading: 1,
    accountsWithError: 0,
    accountError: false,
    stale: false,
  })
})

test('readGatewayQuota reads only cached rows and reports missing databases', () => {
  const { dir, path } = tempDb([
    { id: 'a1', provider: 'qoder', usage: { quotaSources: [{ total: 200 }] }, remaining: 150, lastSuccess: 1000 },
    { id: 'a2', provider: 'qoder', usage: { available: 50 }, remaining: 50, lastSuccess: 2000 },
  ])
  try {
    const snapshot = readGatewayQuota(path)
    assert.equal(snapshot.providers.qoder.remaining, 200)
    assert.equal(snapshot.providers.qoder.total, 200)
    assert.equal(snapshot.providers.qoder.ratio, 1)
    assert.equal(snapshot.providers.qoder.accounts, 2)
    assert.equal(snapshot.providers.qoder.stale, false)
    assert.throws(() => readGatewayQuota(join(dir, 'missing.db')), /gateway_db_missing/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readGatewayQuota marks an errored account before refreshing stale cached quota', () => {
  const { dir, path } = tempDb([
    {
      id: 'a1',
      provider: 'qoder',
      usage: { quotaSources: [{ total: 100 }] },
      remaining: 99,
      lastSuccess: 1_000,
      lastAttempt: 2_000,
      error: '401 signed out',
    },
    { id: 'a2', provider: 'qoder', usage: { available: 50 }, remaining: 50, lastSuccess: 2_000 },
  ])
  try {
    const snapshot = readGatewayQuota(path)
    assert.equal(snapshot.providers.qoder.accountsWithError, 1)
    assert.equal(snapshot.providers.qoder.accountError, true)
    assert.equal(snapshot.providers.qoder.stale, true)
    assert.equal(snapshot.providers.qoder.remaining, 149)
    assert.equal(Object.hasOwn(snapshot.providers.qoder, 'error'), false)
    assert.doesNotMatch(JSON.stringify(snapshot), /401|signed out/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readGatewayQuota never modifies the database and does not touch kv', () => {
  const { dir, path } = tempDb([
    { id: 'a1', provider: 'qoder', usage: { available: 10 }, remaining: 10, lastSuccess: 1000 },
  ])
  try {
    const db = new DatabaseSync(path)
    db.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT); INSERT INTO kv VALUES ('apiKeys', 'secret')")
    db.close()
    const snapshot = readGatewayQuota(path)
    assert.equal(snapshot.providers.qoder.remaining, 10)
    const check = new DatabaseSync(path)
    const before = check.prepare('SELECT remaining, last_success_at FROM account_usage_records').all()
    check.close()
    assert.equal(before.length, 1)
    assert.equal(before[0].remaining, 10)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
