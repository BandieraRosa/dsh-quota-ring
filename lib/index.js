// src/index.js
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var BALANCE_URL = "https://open.bohrium.com/openapi/model-gateway/v1/billing/balance";
var BALANCE_PATH = "/api/quota-ring/balance";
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
function apply(ctx, config = {}) {
  const envName = config.apiKeyEnv || "BOHRIUM_API_KEY";
  const providerId = (config.provider || "bohrium").toLowerCase();
  let cache = null;
  async function fetchBalance() {
    const now = Date.now();
    if (cache && now - cache.at < CACHE_MS) return cache.payload;
    const key = readBohriumKey(envName);
    if (!key) {
      const payload = { ok: false, error: "missing_key", provider: providerId };
      cache = { at: now, payload };
      return payload;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(BALANCE_URL, {
        headers: { authorization: "Bearer " + key, accept: "application/json" },
        signal: controller.signal
      });
      if (!res.ok) {
        const payload2 = { ok: false, error: "http_" + res.status, provider: providerId };
        cache = { at: now, payload: payload2 };
        return payload2;
      }
      const data = normalize(await res.json());
      const payload = data ? { ok: true, provider: providerId, ...data, fetchedAt: now } : { ok: false, error: "bad_payload", provider: providerId };
      cache = { at: now, payload };
      return payload;
    } catch (error) {
      const payload = {
        ok: false,
        error: error && error.name === "AbortError" ? "timeout" : "network",
        provider: providerId
      };
      cache = { at: now, payload };
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }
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
  apply,
  inject
};
