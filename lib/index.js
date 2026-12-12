// src/index.js
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var BALANCE_URL = "https://open.bohrium.com/openapi/model-gateway/v1/billing/balance";
var BALANCE_PATH = "/api/quota-ring/balance";
var MODELS_PATH = "/api/quota-ring/models";
var DEFAULT_MODEL_PROVIDERS = {
  qoder: "A2API_KEY_QODER",
  trae: "A2API_KEY_TRAE",
  workbuddy: "A2API_KEY_WORKBUDDY",
  "workbuddy-intl": "A2API_KEY_WORKBUDDY_INTL"
};
var CACHE_MS = 6e4;
var TIMEOUT_MS = 15e3;
var inject = ["connection"];
function readBohriumKey(envName) {
  if (process.env[envName]) return process.env[envName];
  try {
    const file = join(process.env.DSH_HOME || join(homedir(), ".dsh"), ".credentials.yaml");
    const text = readFileSync(file, "utf8");
    const line = text.split("\n").find((l) => l.trimStart().startsWith(envName + ":"));
    if (!line) return void 0;
    let raw = line.slice(line.indexOf(":") + 1).trim();
    if (!raw) return void 0;
    if (raw.startsWith("'") && raw.endsWith("'") || raw.startsWith('"') && raw.endsWith('"')) {
      raw = raw.slice(1, -1);
    }
    if (raw.startsWith("{")) {
      try {
        const obj = JSON.parse(raw);
        return obj.key || obj.api_key || obj.apiKey;
      } catch {
        return void 0;
      }
    }
    return raw;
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
  const modelCache = /* @__PURE__ */ new Map();
  const modelInflight = /* @__PURE__ */ new Map();
  let cache = null;
  async function fetchBalance() {
    const now2 = Date.now();
    if (cache && now2 - cache.at < CACHE_MS) return cache.payload;
    const key = readBohriumKey(envName);
    if (!key) {
      const payload = { ok: false, error: "missing_key", provider: providerId };
      cache = { at: now2, payload };
      return payload;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetchImpl(BALANCE_URL, {
        headers: { authorization: "Bearer " + key, accept: "application/json" },
        signal: controller.signal
      });
      if (!res.ok) {
        const payload2 = { ok: false, error: "http_" + res.status, provider: providerId };
        cache = { at: now2, payload: payload2 };
        return payload2;
      }
      const data = normalize(await res.json());
      const payload = data ? { ok: true, provider: providerId, ...data, fetchedAt: now2 } : { ok: false, error: "bad_payload", provider: providerId };
      cache = { at: now2, payload };
      return payload;
    } catch (error) {
      const payload = {
        ok: false,
        error: error && error.name === "AbortError" ? "timeout" : "network",
        provider: providerId
      };
      cache = { at: now2, payload };
      return payload;
    } finally {
      clearTimeout(timer);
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
  apply,
  inject
};
