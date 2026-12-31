// src/index.js
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// src/gateway-quota.js
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
var DEFAULT_GATEWAY_DB_PATH = "/opt/ai-gateway/agent2api/data/agent2api.db";
var DEFAULT_PROVIDER = "workbuddy";
var DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function finiteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || !DECIMAL_NUMBER.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function numericOnly(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function jsTruthy(value) {
  if (value === null || value === void 0) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.length > 0;
  return true;
}
function isPercentUnit(unit) {
  if (typeof unit !== "string") return false;
  return ["%", "percent", "percentage"].includes(unit.trim().toLowerCase());
}
function nonLocalSources(usage) {
  if (!Array.isArray(usage.quotaSources)) return [];
  return usage.quotaSources.filter((source) => source && typeof source === "object" && !Array.isArray(source) && source.localOnly !== true && source.localEstimate !== true);
}
function singleScalarWindow(usage, topUnit) {
  if (!Array.isArray(usage.windows)) return null;
  const primary = usage.windows.filter((window2) => window2 && typeof window2 === "object" && !Array.isArray(window2) && window2.aside !== true);
  if (primary.length !== 1) return null;
  const window = primary[0];
  const unit = typeof window.unit === "string" ? window.unit : topUnit;
  const grouped = typeof window.group === "string" && window.group.trim() !== "";
  const cycle = typeof window.window === "string" && window.window.trim() !== "";
  const hasPercent = finiteNumber(window.remainingPercent) !== null;
  const rolling = (finiteNumber(window.resetsAt) ?? 0) > 0;
  if (isPercentUnit(unit) || grouped || cycle || hasPercent || rolling) return null;
  return window;
}
function extractRemaining(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) {
    return { remaining: null, unlimited: false };
  }
  const unlimited = jsTruthy(usage.unlimited);
  if (unlimited) return { remaining: null, unlimited: true };
  if (Object.hasOwn(usage, "totalLeft")) return { remaining: finiteNumber(usage.totalLeft), unlimited: false };
  if (Object.hasOwn(usage, "available")) return { remaining: finiteNumber(usage.available), unlimited: false };
  const topUnit = typeof usage.unit === "string" ? usage.unit : "";
  if (isPercentUnit(topUnit)) return { remaining: null, unlimited: false };
  const sources = nonLocalSources(usage);
  const account = sources.find((source) => source.id === "account");
  if (account) {
    if (jsTruthy(account.unlimited)) return { remaining: null, unlimited: true };
    const unit = typeof account.unit === "string" ? account.unit : topUnit;
    if (isPercentUnit(unit)) return { remaining: null, unlimited: false };
    return { remaining: finiteNumber(account.remaining), unlimited: false };
  }
  if (sources.length === 1) {
    const source = sources[0];
    if (jsTruthy(source.unlimited)) return { remaining: null, unlimited: true };
    const unit = typeof source.unit === "string" ? source.unit : topUnit;
    const rolling = (finiteNumber(source.resetsAt) ?? 0) > 0;
    if (!isPercentUnit(unit) && !rolling) {
      return { remaining: finiteNumber(source.remaining), unlimited: false };
    }
    return { remaining: null, unlimited: false };
  }
  if (sources.length > 1) return { remaining: null, unlimited: false };
  const window = singleScalarWindow(usage, topUnit);
  if (window) {
    if (jsTruthy(window.unlimited)) return { remaining: null, unlimited: true };
    const remaining = finiteNumber(window.remaining) ?? finiteNumber(window.balance);
    return { remaining, unlimited: false };
  }
  return { remaining: null, unlimited: false };
}
function usageTotal(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return 0;
  if (Array.isArray(usage.quotaSources)) {
    let total = 0;
    let matched = false;
    for (const source of usage.quotaSources) {
      if (!source || typeof source !== "object") continue;
      if (source.unlimited === true) continue;
      const value = numericOnly(source.total);
      if (value !== null && value > 0) {
        total += value;
        matched = true;
      }
    }
    if (matched) return total;
  }
  const subscription = usage.subscription;
  if (subscription && typeof subscription === "object" && !Array.isArray(subscription)) {
    const value = finiteNumber(subscription.totalQuota);
    if (value !== null && value > 0) return value;
  }
  if (Array.isArray(usage.credits)) {
    let total = 0;
    let matched = false;
    for (const credit of usage.credits) {
      if (!credit || typeof credit !== "object") continue;
      const value = numericOnly(credit.total);
      if (value !== null && value > 0) {
        total += value;
        matched = true;
      }
    }
    if (matched) return total;
  }
  return 0;
}
function asciiLower(text) {
  return text.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
}
function normalizeProvider(raw) {
  if (typeof raw !== "string") return DEFAULT_PROVIDER;
  const trimmed = raw.trim();
  return trimmed ? asciiLower(trimmed) : DEFAULT_PROVIDER;
}
function aggregateQuota(rows) {
  const providers = /* @__PURE__ */ new Map();
  for (const row of rows || []) {
    if (!row) continue;
    const provider = normalizeProvider(row.provider);
    let entry = providers.get(provider);
    if (!entry) {
      entry = {
        remaining: 0,
        total: 0,
        updatedAt: 0,
        accounts: 0,
        withReading: 0,
        withError: 0,
        attemptFailed: false
      };
      providers.set(provider, entry);
    }
    entry.accounts += 1;
    const enabled = row.enabled === void 0 ? true : Number(row.enabled) !== 0;
    const lastSuccess = Number(row.last_success_at);
    const safeLastSuccess = Number.isFinite(lastSuccess) ? lastSuccess : 0;
    if (enabled) {
      if (typeof row.error === "string" && row.error.trim().length > 0) {
        entry.withError += 1;
      }
      const lastAttempt = Number(row.last_attempt_at);
      if (Number.isFinite(lastAttempt) && lastAttempt > safeLastSuccess && lastAttempt > 0) {
        entry.attemptFailed = true;
      }
    }
    let usage = row.usage;
    if (typeof usage === "string") {
      try {
        usage = JSON.parse(usage);
      } catch {
        usage = null;
      }
    }
    if (!usage || typeof usage !== "object" || Array.isArray(usage)) usage = null;
    if (!Number.isFinite(lastSuccess) || lastSuccess === 0) continue;
    const unlimitedValue = Number(row.unlimited);
    const unlimited = Number.isFinite(unlimitedValue) && unlimitedValue !== 0;
    let remaining = finiteNumber(row.remaining);
    if (remaining === null && !unlimited && usage) {
      remaining = extractRemaining(usage).remaining;
    }
    if (remaining === null) continue;
    entry.remaining += remaining;
    entry.total += usageTotal(usage);
    entry.updatedAt = Math.max(entry.updatedAt, lastSuccess);
    entry.withReading += 1;
  }
  const out = {};
  for (const provider of [...providers.keys()].sort()) {
    const entry = providers.get(provider);
    out[provider] = {
      remaining: entry.remaining,
      total: entry.total,
      ratio: entry.total > 0 ? Math.min(1, Math.max(0, entry.remaining / entry.total)) : null,
      updatedAt: entry.updatedAt,
      accounts: entry.accounts,
      accountsWithReading: entry.withReading,
      accountsWithError: entry.withError,
      accountError: entry.withError > 0,
      stale: entry.withReading < entry.accounts || entry.withError > 0 || entry.attemptFailed
    };
  }
  return { providers: out };
}
function readGatewayQuota(dbPath = DEFAULT_GATEWAY_DB_PATH) {
  if (typeof dbPath !== "string" || !dbPath.trim()) throw new Error("gateway_db_path_missing");
  if (!existsSync(dbPath)) throw new Error("gateway_db_missing");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON");
    db.exec("PRAGMA busy_timeout = 1000");
    const rows = db.prepare(
      `SELECT a.provider AS provider,
              a.enabled AS enabled,
              r.remaining AS remaining,
              r.unlimited AS unlimited,
              r.last_success_at AS last_success_at,
              r.last_attempt_at AS last_attempt_at,
              r.error AS error,
              r.usage AS usage
         FROM accounts a
         LEFT JOIN account_usage_records r ON r.account_id = a.id`
    ).all();
    return aggregateQuota(rows);
  } finally {
    try {
      db.close();
    } catch {
    }
  }
}

// src/index.js
var BALANCE_URL = "https://open.bohrium.com/openapi/model-gateway/v1/billing/balance";
var BALANCE_PATH = "/api/quota-ring/balance";
var MODELS_PATH = "/api/quota-ring/models";
var QUOTA_PATH = "/api/quota-ring/quota";
var DEFAULT_MODEL_PROVIDERS = {
  qoder: "A2API_KEY_QODER",
  trae: "A2API_KEY_TRAE",
  workbuddy: "A2API_KEY_WORKBUDDY",
  "workbuddy-intl": "A2API_KEY_WORKBUDDY_INTL"
};
var CACHE_MS = 6e4;
var TIMEOUT_MS = 15e3;
var inject = ["connection"];
function stripInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (raw[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}
function unwrapCredentialRaw(raw) {
  let value = stripInlineComment(raw);
  if (!value) return void 0;
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    value = value.slice(1, -1).replaceAll("''", "'");
  } else if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      value = JSON.parse(value);
    } catch {
      value = value.slice(1, -1);
    }
  }
  if (typeof value !== "string") return void 0;
  value = value.trim();
  if (!value) return void 0;
  if (value.startsWith("{")) {
    try {
      const obj = JSON.parse(value);
      const key = obj?.key || obj?.api_key || obj?.apiKey;
      return typeof key === "string" && key.trim() ? key.trim() : void 0;
    } catch {
      return void 0;
    }
  }
  return value;
}
function parseCredentialsValue(text, envName) {
  if (typeof text !== "string" || !envName) return void 0;
  const prefix = envName + ":";
  let section = null;
  let refsValue;
  let topValue;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      const headerMatch = /^([A-Za-z0-9_.-]+):\s*(?:#.*)?$/.exec(line);
      if (headerMatch) {
        section = headerMatch[1];
        continue;
      }
      section = null;
      if (topValue === void 0 && trimmed.startsWith(prefix)) {
        topValue = unwrapCredentialRaw(trimmed.slice(prefix.length));
      }
      continue;
    }
    if (section === "refs" && refsValue === void 0 && trimmed.startsWith(prefix)) {
      refsValue = unwrapCredentialRaw(trimmed.slice(prefix.length));
    }
  }
  return refsValue !== void 0 ? refsValue : topValue;
}
function readBohriumKey(envName) {
  if (process.env[envName]) return process.env[envName];
  try {
    const file = join(process.env.DSH_HOME || join(homedir(), ".dsh"), ".credentials.yaml");
    const text = readFileSync(file, "utf8");
    return parseCredentialsValue(text, envName);
  } catch {
    return void 0;
  }
}
function normalize(body) {
  if (body && typeof body.remaining_percent === "number") {
    return {
      kind: "plan",
      ratio: Math.max(0, Math.min(1, body.remaining_percent / 100)),
      remainingPercent: body.remaining_percent,
      expiresAt: typeof body.expires_at === "string" ? body.expires_at : null
    };
  }
  if (body && typeof body.balance === "number") {
    return {
      kind: "payg",
      ratio: null,
      balance: body.balance,
      photon: typeof body.photon === "number" ? body.photon : null,
      expiresAt: null
    };
  }
  return null;
}
function modelGatewayConfig(config) {
  const raw = config.modelGateway || {};
  const url = new URL(raw.baseURL || "http://127.0.0.1:3065/v1");
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1"].includes(url.hostname)) {
    throw new Error("modelGateway.baseURL must use loopback HTTP");
  }
  const configured = raw.providers || DEFAULT_MODEL_PROVIDERS;
  const providers = {};
  for (const id of Object.keys(DEFAULT_MODEL_PROVIDERS)) {
    const envName = configured[id];
    if (typeof envName === "string" && /^[A-Z][A-Z0-9_]*$/.test(envName)) providers[id] = envName;
  }
  return { baseURL: raw.baseURL || "http://127.0.0.1:3065/v1", providers };
}
async function fetchJson(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("timeout"));
    }, timeoutMs);
  });
  const pending = Promise.resolve().then(async () => {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error("http_" + response.status);
    return response.json();
  });
  pending.catch(() => {
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
function publicModels(body) {
  if (!Array.isArray(body?.data)) throw new Error("bad_payload");
  return body.data.filter((item) => item && typeof item.id === "string").map((item) => ({
    id: item.id,
    credits: typeof item.credits === "string" ? item.credits : null,
    pricing: item.pricing && typeof item.pricing === "object" && !Array.isArray(item.pricing) ? item.pricing : null
  }));
}
function apply(ctx, config = {}, dependencies = {}) {
  const fetchImpl = dependencies.fetchImpl || globalThis.fetch;
  const now = dependencies.now || Date.now;
  const timeoutMs = dependencies.timeoutMs || TIMEOUT_MS;
  const envName = config.apiKeyEnv || "BOHRIUM_API_KEY";
  const providerId = (config.provider || "bohrium").toLowerCase();
  const gateway = modelGatewayConfig(config);
  const gatewayDbPath = typeof config.gatewayDbPath === "string" && config.gatewayDbPath.trim() ? config.gatewayDbPath : DEFAULT_GATEWAY_DB_PATH;
  const modelCache = /* @__PURE__ */ new Map();
  const modelInflight = /* @__PURE__ */ new Map();
  let lastGoodBalance = null;
  let balanceCache = null;
  let balanceInflight = null;
  async function fetchQuota() {
    try {
      const snapshot = readGatewayQuota(gatewayDbPath);
      return { ok: true, ...snapshot, fetchedAt: now() };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const safeError = message === "gateway_db_missing" || message === "gateway_db_path_missing" ? message : "gateway_db_error";
      return { ok: false, error: safeError };
    }
  }
  async function fetchBalance() {
    if (balanceCache && now() - balanceCache.at < CACHE_MS) return balanceCache.payload;
    if (balanceInflight) return balanceInflight.then((result) => result.payload);
    const task = (async () => {
      const fail = (raw) => {
        if (lastGoodBalance) return { payload: { ...lastGoodBalance, stale: true } };
        const safeError = raw === "missing_key" || raw === "timeout" || raw === "bad_payload" || raw.startsWith("http_") ? raw : "network";
        return { payload: { ok: false, error: safeError, provider: providerId } };
      };
      const key = readBohriumKey(envName);
      if (!key) return fail("missing_key");
      try {
        const body = await fetchJson(fetchImpl, BALANCE_URL, {
          headers: { authorization: "Bearer " + key, accept: "application/json" }
        }, timeoutMs);
        const data = normalize(body);
        if (!data) return fail("bad_payload");
        const ts = now();
        lastGoodBalance = { ok: true, provider: providerId, ...data, stale: false, fetchedAt: ts };
        return { payload: lastGoodBalance };
      } catch (error) {
        const message = error instanceof Error ? error.message : "network";
        return fail(message);
      }
    })();
    balanceInflight = task;
    try {
      const result = await task;
      balanceCache = { at: now(), payload: result.payload };
      return result.payload;
    } finally {
      balanceInflight = null;
    }
  }
  async function fetchModels(provider) {
    const cached = modelCache.get(provider);
    if (cached && now() - cached.at < CACHE_MS) return cached.payload;
    if (modelInflight.has(provider)) {
      return modelInflight.get(provider).then((result) => result.payload);
    }
    const task = (async () => {
      const envName2 = gateway.providers[provider];
      if (!envName2) return { payload: { ok: false, error: "unsupported_provider", provider }, status: 400 };
      const key = readBohriumKey(envName2);
      if (!key) {
        return {
          payload: cached?.payload.ok === true ? { ...cached.payload, stale: true } : { ok: false, error: "missing_key", provider },
          status: 200
        };
      }
      try {
        const body = await fetchJson(fetchImpl, gateway.baseURL.replace(/\/$/, "") + "/models", {
          headers: { authorization: "Bearer " + key, accept: "application/json" }
        }, timeoutMs);
        return {
          payload: { ok: true, provider, data: publicModels(body), stale: false, fetchedAt: now() },
          status: 200
        };
      } catch (error) {
        if (cached?.payload.ok === true) {
          return { payload: { ...cached.payload, stale: true }, status: 200 };
        }
        const message = error instanceof Error ? error.message : "network";
        const safeError = message === "timeout" || message === "bad_payload" || message.startsWith("http_") ? message : "network";
        return { payload: { ok: false, error: safeError, provider }, status: 200 };
      }
    })();
    modelInflight.set(provider, task);
    try {
      const result = await task;
      modelCache.set(provider, { at: now(), payload: result.payload });
      return result.payload;
    } finally {
      modelInflight.delete(provider);
    }
  }
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: MODELS_PATH,
      methods: ["GET"],
      requestBody: "buffered",
      async fetch(request) {
        const provider = new URL(request.url).searchParams.get("provider")?.toLowerCase() || "";
        if (!Object.hasOwn(gateway.providers, provider)) {
          return Response.json({ ok: false, error: "unsupported_provider", provider }, { status: 400 });
        }
        return Response.json(await fetchModels(provider), {
          status: 200,
          headers: { "cache-control": "no-store" }
        });
      }
    });
    return () => {
      if (typeof dispose === "function") dispose();
    };
  }, "quota-ring.models-route");
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: QUOTA_PATH,
      methods: ["GET"],
      requestBody: "buffered",
      async fetch() {
        const payload = await fetchQuota();
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            // 同源，无需 CORS；显式禁缓存，避免浏览器缓存压过网关库的实时读数
            "cache-control": "no-store"
          }
        });
      }
    });
    return () => {
      if (typeof dispose === "function") dispose();
    };
  }, "quota-ring.quota-route");
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: BALANCE_PATH,
      methods: ["GET"],
      requestBody: "buffered",
      async fetch() {
        const payload = await fetchBalance();
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            // 同源，无需 CORS；显式禁缓存，避免浏览器缓存压过 Host 侧 60s 缓存
            "cache-control": "no-store"
          }
        });
      }
    });
    return () => {
      if (typeof dispose === "function") dispose();
    };
  }, "quota-ring.balance-route");
}
export {
  BALANCE_PATH,
  MODELS_PATH,
  QUOTA_PATH,
  apply,
  inject,
  parseCredentialsValue
};
