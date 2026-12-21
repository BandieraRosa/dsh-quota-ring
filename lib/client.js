
window.__ModuleLoader__.load({
id:"dsh-quota-ring",
factory:require=>{
var module={exports:{}};var exports=module.exports;
Object.defineProperty(exports,Symbol.toStringTag,{value:"Module"});
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.jsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);

// src/client/ModelLabel.jsx
var import_react2 = require("react");

// src/client/pricing.js
var MULTIPLIER_PATTERN = /^\s*[xX](\d+(?:\.\d+)?|\.\d+)(?:\s+credits)?\s*$/i;
var NAME_SUFFIX_PATTERN = /\s*·\s*[xX](?:\d+(?:\.\d+)?|\.\d+)\s*$/;
function parseMultiplier(credits) {
  if (typeof credits !== "string") return null;
  const match = MULTIPLIER_PATTERN.exec(credits);
  return match ? "x" + match[1] : null;
}
function formatModelName(configuredName, metadata) {
  if (typeof configuredName !== "string") return configuredName;
  if (!metadata || metadata.status !== "ok" && metadata.status !== "stale" || metadata.modelFound !== true) return configuredName;
  const base = configuredName.replace(NAME_SUFFIX_PATTERN, "");
  const multiplier = parseMultiplier(metadata.multiplier);
  return multiplier === null ? base : base + "\xB7" + multiplier;
}

// src/client/QuotaRing.jsx
var import_react = require("react");

// src/client/quota-format.js
function finite(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function numberFormatter(locale, options) {
  return new Intl.NumberFormat(locale, options);
}
function formatExpiry(value, locale, timeZone) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone
  }).format(date) + " \u5230\u671F";
}
function formatUpdatedAt(timestamp, now, locale) {
  const date = new Date(timestamp);
  if (!finite(timestamp) || Number.isNaN(date.getTime())) return null;
  const diff = timestamp - now;
  const absSeconds = Math.round(Math.abs(diff) / 1e3);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (absSeconds < 60) return "\u521A\u521A\u66F4\u65B0";
  if (absSeconds < 3600) return formatter.format(Math.trunc(diff / 6e4), "minute") + "\u66F4\u65B0";
  if (absSeconds < 86400) return formatter.format(Math.trunc(diff / 36e5), "hour") + "\u66F4\u65B0";
  const days = Math.trunc(diff / 864e5);
  if (Math.abs(days) < 7) return formatter.format(days, "day") + "\u66F4\u65B0";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date) + " \u66F4\u65B0";
}
function formatQuota(providerId, data, placement = "trigger", options = {}) {
  const who = providerId || "\u5F53\u524D provider";
  const locale = options.locale || (typeof navigator !== "undefined" ? navigator.language : "zh-CN");
  const now = options.now ?? Date.now();
  const timeZone = options.timeZone;
  const showCompact = placement !== "option";
  if (!data || data.status === "loading") {
    return { compact: showCompact ? "\u2026" : null, detail: who + "\uFF1A\u989D\u5EA6\u67E5\u8BE2\u4E2D\u2026", fillRatio: null };
  }
  if (data.status === "unsupported") {
    return { compact: showCompact ? "\u2014" : null, detail: who + "\uFF1A\u672A\u63A5\u5165\u989D\u5EA6\u67E5\u8BE2", fillRatio: null };
  }
  if (data.status === "unavailable") {
    return {
      compact: showCompact ? "\u2014" : null,
      detail: who + "\uFF1A\u989D\u5EA6\u6682\u4E0D\u53EF\u7528\uFF0C\u5C06\u81EA\u52A8\u91CD\u8BD5",
      fillRatio: null
    };
  }
  const ratio = finite(data.ratio);
  const remaining = finite(data.remaining);
  const total = finite(data.total);
  const balance = finite(data.balance);
  const photon = finite(data.photon);
  const number = numberFormatter(locale, { maximumFractionDigits: 2 });
  const currency = numberFormatter(locale, {
    style: "currency",
    currency: "CNY",
    currencyDisplay: "narrowSymbol"
  });
  const parts = [];
  let compact = null;
  const effectiveRatio = ratio ?? (remaining !== null && total !== null && total > 0 ? remaining / total : null);
  if (data.status === "error" || data.accountError === true) {
    const parts2 = ["\u8D26\u53F7\u5DF2\u6389\u7EBF\u6216\u5237\u65B0\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u5173\u767B\u5F55\u6001"];
    if (remaining !== null && total !== null && total > 0) {
      const percent = Math.round(Math.max(0, Math.min(1, effectiveRatio)) * 100);
      parts2.push("\u4E0A\u6B21\u7F13\u5B58\uFF1A\u5269\u4F59 " + number.format(remaining) + " / " + number.format(total) + "\uFF08" + percent + "%\uFF09");
    } else if (ratio !== null) {
      const percent = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
      parts2.push("\u4E0A\u6B21\u7F13\u5B58\uFF1A\u5269\u4F59 " + percent + "%");
    } else if (balance !== null) {
      parts2.push("\u4E0A\u6B21\u7F13\u5B58\uFF1A\u4F59\u989D " + currency.format(balance));
      if (photon !== null) parts2.push("\u5149\u5B50 " + number.format(photon));
    }
    const updated2 = formatUpdatedAt(data.updatedAt, now, locale);
    if (updated2) parts2.push(updated2);
    return {
      compact: showCompact ? "!" : null,
      detail: who + "\uFF1A" + parts2.join(" \xB7 "),
      // Without a cached ratio a full red ring is louder and safer than no
      // ring at all; callers treat an error as red regardless of this value.
      fillRatio: effectiveRatio === null || effectiveRatio <= 0 ? 1 : Math.min(1, effectiveRatio)
    };
  }
  if (remaining !== null && total !== null && total > 0) {
    const percent = Math.round(Math.max(0, Math.min(1, effectiveRatio)) * 100);
    compact = percent + "%";
    parts.push("\u5269\u4F59 " + number.format(remaining) + " / " + number.format(total) + "\uFF08" + percent + "%\uFF09");
  } else if (ratio !== null) {
    const percent = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
    compact = percent + "%";
    parts.push("\u5269\u4F59 " + percent + "%");
  } else if (balance !== null) {
    compact = currency.format(balance);
    parts.push("\u4F59\u989D " + currency.format(balance));
    if (photon !== null) parts.push("\u5149\u5B50 " + number.format(photon));
  } else {
    compact = "\u2014";
    parts.push("\u6682\u65E0\u53EF\u7528\u8BFB\u6570\uFF0C\u5C06\u81EA\u52A8\u91CD\u8BD5");
  }
  const expiry = formatExpiry(data.expiresAt, locale, timeZone);
  if (expiry) parts.push(expiry);
  if (data.status === "stale") parts.push("\u6570\u636E\u53EF\u80FD\u8FC7\u671F");
  const updated = formatUpdatedAt(data.updatedAt, now, locale);
  if (updated) parts.push(updated);
  return {
    compact: showCompact ? compact : null,
    detail: who + "\uFF1A" + parts.join(" \xB7 "),
    fillRatio: effectiveRatio === null ? null : Math.max(0, Math.min(1, effectiveRatio))
  };
}

// src/client/QuotaRing.jsx
var import_jsx_runtime = require("react/jsx-runtime");
var SIZE = 14;
var STROKE = 2.2;
var R = (SIZE - STROKE) / 2;
var C = 2 * Math.PI * R;
var COLORS = {
  ok: "var(--dsw-alias-state-success-primary, #16a34a)",
  warn: "var(--dsw-alias-state-warn-primary, #ca8a04)",
  low: "var(--dsw-alias-state-error-primary, #dc2626)",
  muted: "var(--dsw-alias-label-dimmed, #9ca3af)"
};
function toneOf(ratio, data) {
  if (data?.status === "error" || data?.accountError === true) return "low";
  if (ratio === null) return "muted";
  if (ratio > 0.5) return "ok";
  if (ratio >= 0.2) return "warn";
  return "low";
}
function QuotaRing({ providerId, store, placement = "trigger" }) {
  const [, force] = (0, import_react.useState)(0);
  (0, import_react.useEffect)(() => {
    if (!store) return void 0;
    return store.subscribe(() => force((n) => n + 1));
  }, [store]);
  (0, import_react.useEffect)(() => {
    if (store && providerId) void store.refresh();
  }, [store, providerId]);
  const data = store ? store.get(providerId) : void 0;
  const formatted = formatQuota(providerId, data, placement);
  const ratio = formatted.fillRatio;
  const errored = data?.status === "error" || data?.accountError === true;
  const color = COLORS[toneOf(ratio, data)];
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
    "span",
    {
      "data-quota-ring": providerId || "",
      "data-quota-status": data?.status || "loading",
      title: formatted.detail,
      role: "img",
      "aria-label": formatted.detail,
      style: {
        display: "inline-flex",
        alignItems: "center",
        gap: 3,
        marginLeft: 4,
        verticalAlign: "middle",
        flex: "0 0 auto",
        whiteSpace: "nowrap",
        fontSize: 12,
        lineHeight: "16px",
        fontVariantNumeric: "tabular-nums",
        color: "var(--dsw-alias-label-caption, inherit)"
      },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "svg",
          {
            width: SIZE,
            height: SIZE,
            viewBox: "0 0 " + SIZE + " " + SIZE,
            "aria-hidden": "true",
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "circle",
                {
                  cx: SIZE / 2,
                  cy: SIZE / 2,
                  r: R,
                  fill: "none",
                  stroke: COLORS.muted,
                  strokeOpacity: 0.45,
                  strokeWidth: STROKE
                }
              ),
              ratio === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "circle",
                {
                  cx: SIZE / 2,
                  cy: SIZE / 2,
                  r: R,
                  fill: "none",
                  stroke: color,
                  strokeWidth: STROKE,
                  strokeLinecap: "round",
                  strokeDasharray: C,
                  strokeDashoffset: C * (1 - ratio),
                  transform: "rotate(-90 " + SIZE / 2 + " " + SIZE / 2 + ")"
                }
              )
            ]
          }
        ),
        formatted.compact === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: errored ? { color: COLORS.low, fontWeight: 600 } : void 0, children: formatted.compact })
      ]
    }
  );
}

// src/client/ModelLabel.jsx
var import_jsx_runtime2 = require("react/jsx-runtime");
function ModelLabel({ provider, model, placement = "trigger", store, pricingStore }) {
  const [, force] = (0, import_react2.useState)(0);
  (0, import_react2.useEffect)(() => {
    if (!pricingStore) return void 0;
    return pricingStore.subscribe(() => force((n) => n + 1));
  }, [pricingStore]);
  (0, import_react2.useEffect)(() => {
    if (pricingStore && provider?.id) void pricingStore.ensure(provider.id);
  }, [pricingStore, provider?.id]);
  const metadata = pricingStore ? pricingStore.get(provider.id, model.id) : void 0;
  const name = formatModelName(model.name, metadata);
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { style: {
    display: "inline-flex",
    alignItems: "center",
    maxWidth: "100%",
    minWidth: 0,
    verticalAlign: "middle"
  }, children: [
    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { translate: "no", title: name, style: {
      minWidth: 0,
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      flex: "0 1 auto"
    }, children: name }),
    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(QuotaRing, { providerId: provider.id, providerName: provider.name, store, placement })
  ] });
}

// src/client/store.js
var REFRESH_MS = 3e4;
var REQUEST_TIMEOUT_MS = 1e4;
var BALANCE_PATH = "/api/quota-ring/balance";
var QUOTA_PATH = "/api/quota-ring/quota";
var DEFAULT_GATEWAY_ALIASES = {
  minimax: "minimax-code"
};
function empty(status) {
  return {
    status,
    accountError: false,
    remaining: null,
    total: null,
    ratio: null,
    balance: null,
    photon: null,
    expiresAt: null,
    updatedAt: null
  };
}
function publicSnapshot(entry) {
  const { source: _source, ...snapshot } = entry;
  return snapshot;
}
function numberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function timestampOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}
function createQuotaStore(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = options.now || Date.now;
  const documentRef = options.documentRef ?? (typeof document === "undefined" ? null : document);
  const setTimeoutImpl = options.setTimeoutImpl || globalThis.setTimeout;
  const clearTimeoutImpl = options.clearTimeoutImpl || globalThis.clearTimeout;
  const setIntervalImpl = options.setIntervalImpl || globalThis.setInterval;
  const clearIntervalImpl = options.clearIntervalImpl || globalThis.clearInterval;
  const refreshMs = options.refreshMs ?? REFRESH_MS;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const byProvider = /* @__PURE__ */ new Map();
  const bohriumProviders = new Set((options.bohriumProviderIds || ["bohrium"]).map((id) => String(id).toLowerCase()));
  const rawAliases = options.gatewayAliases === void 0 ? DEFAULT_GATEWAY_ALIASES : options.gatewayAliases;
  const gatewayAliases = new Map(
    rawAliases && typeof rawAliases === "object" && !Array.isArray(rawAliases) ? Object.entries(rawAliases).filter(([from, to]) => typeof from === "string" && typeof to === "string" && from.trim() && to.trim()).map(([from, to]) => [from.trim().toLowerCase(), to.trim().toLowerCase()]) : []
  );
  const listeners = /* @__PURE__ */ new Set();
  const sources = {
    gateway: { status: "loading" },
    bohrium: { status: "loading" }
  };
  let timer = null;
  let inflight = null;
  let started = false;
  function emit() {
    for (const fn of listeners) {
      try {
        fn();
      } catch {
      }
    }
  }
  async function request(url, init) {
    const controller = new AbortController();
    let timedOut = false;
    let onAbort;
    const externalSignal = init.signal;
    if (externalSignal) {
      onAbort = () => controller.abort();
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener("abort", onAbort, { once: true });
    }
    let timeoutId;
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeoutImpl(() => {
        timedOut = true;
        controller.abort();
        reject(new Error("quota request timed out"));
      }, timeoutMs);
    });
    const pendingResponse = Promise.resolve().then(async () => {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    });
    pendingResponse.catch(() => {
    });
    try {
      const result = await Promise.race([pendingResponse, timeout]);
      if (timedOut) throw new Error("quota request timed out");
      return result;
    } finally {
      clearTimeoutImpl(timeoutId);
      if (externalSignal && onAbort) externalSignal.removeEventListener("abort", onAbort);
    }
  }
  async function refreshGateway() {
    const body = await request(QUOTA_PATH, {
      headers: { accept: "application/json" },
      credentials: "same-origin"
    });
    if (body?.ok === false) throw new Error("Agent2API quota unavailable");
    const providers = body && body.providers;
    if (!providers || typeof providers !== "object" || Array.isArray(providers)) {
      throw new Error("bad gateway payload");
    }
    return Object.entries(providers).map(([id, value]) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("bad provider payload");
      }
      const stale = value.stale === true;
      const accountError = value.accountError === true || typeof value.accountsWithError === "number" && value.accountsWithError > 0;
      return [String(id).toLowerCase(), {
        status: accountError ? "error" : stale ? "stale" : "ok",
        accountError,
        remaining: numberOrNull(value.remaining),
        total: numberOrNull(value.total),
        ratio: numberOrNull(value.ratio),
        balance: null,
        photon: null,
        expiresAt: null,
        updatedAt: timestampOrNull(value.updatedAt) ?? now(),
        source: "gateway"
      }];
    });
  }
  async function refreshBohrium() {
    const body = await request(BALANCE_PATH, {
      headers: { accept: "application/json" },
      credentials: "same-origin"
    });
    if (body && typeof body.provider === "string") {
      bohriumProviders.add(body.provider.toLowerCase());
    }
    if (!body || body.ok !== true) throw new Error("Bohrium quota unavailable");
    const id = String(body.provider || "bohrium").toLowerCase();
    const updatedAt = timestampOrNull(body.fetchedAt) ?? now();
    if (body.kind === "plan") {
      const ratio = numberOrNull(body.ratio);
      if (ratio === null) throw new Error("bad plan payload");
      return [[id, {
        ...empty("ok"),
        ratio,
        expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : null,
        updatedAt,
        source: "bohrium"
      }]];
    }
    if (body.kind === "payg") {
      const balance = numberOrNull(body.balance);
      if (balance === null) throw new Error("bad pay-as-you-go payload");
      return [[id, {
        ...empty("ok"),
        balance,
        photon: numberOrNull(body.photon),
        updatedAt,
        source: "bohrium"
      }]];
    }
    throw new Error("unknown Bohrium payload");
  }
  function succeed(source, entries) {
    const received = /* @__PURE__ */ new Set();
    for (const [id, entry] of entries) {
      received.add(id);
      byProvider.set(id, entry);
    }
    for (const [id, entry] of byProvider) {
      if (entry.source === source && !received.has(id)) byProvider.delete(id);
    }
    sources[source].status = "ok";
  }
  function fail(source) {
    sources[source].status = "unavailable";
    for (const entry of byProvider.values()) {
      if (entry.source === source && !entry.accountError) entry.status = "stale";
    }
  }
  function refreshOnce() {
    if (inflight) return inflight;
    const task = (async () => {
      await Promise.all([
        ["gateway", refreshGateway()],
        ["bohrium", refreshBohrium()]
      ].map(async ([source, promise]) => {
        try {
          succeed(source, await promise);
        } catch {
          fail(source);
        }
        emit();
      }));
    })().finally(() => {
      if (inflight === task) inflight = null;
    });
    inflight = task;
    return task;
  }
  function clearPolling() {
    if (timer !== null) clearIntervalImpl(timer);
    timer = null;
  }
  function syncPolling() {
    clearPolling();
    if (!started || documentRef?.hidden) return;
    void refreshOnce();
    timer = setIntervalImpl(() => {
      if (!documentRef?.hidden) void refreshOnce();
    }, refreshMs);
    if (typeof timer?.unref === "function") timer.unref();
  }
  function onVisibilityChange() {
    syncPolling();
  }
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get(providerId) {
      if (!providerId) return void 0;
      const id = String(providerId).toLowerCase();
      const alias = gatewayAliases.get(id);
      const entry = byProvider.get(id) ?? (alias ? byProvider.get(alias) : void 0);
      if (entry) return publicSnapshot(entry);
      const sourceName = bohriumProviders.has(id) ? "bohrium" : "gateway";
      const source = sources[sourceName];
      return empty(source.status === "ok" ? "unsupported" : source.status);
    },
    refresh: refreshOnce,
    start() {
      if (started) return;
      started = true;
      documentRef?.addEventListener?.("visibilitychange", onVisibilityChange);
      syncPolling();
    },
    stop() {
      started = false;
      clearPolling();
      documentRef?.removeEventListener?.("visibilitychange", onVisibilityChange);
    }
  };
}

// src/client/pricing-store.js
var PROVIDERS = ["qoder", "trae", "workbuddy", "workbuddy-intl"];
var REFRESH_MS2 = 6e4;
var REQUEST_TIMEOUT_MS2 = 1e4;
var MODELS_PATH = "/api/quota-ring/models";
function normalizeProvider(providerId) {
  return typeof providerId === "string" ? providerId.toLowerCase() : "";
}
function empty2(status, updatedAt = null) {
  return { status, modelFound: false, multiplier: null, updatedAt };
}
function parsePayload(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.data)) {
    throw new Error("bad models payload");
  }
  const models = /* @__PURE__ */ new Map();
  for (const model of payload.data) {
    if (!model || typeof model !== "object" || Array.isArray(model) || typeof model.id !== "string") throw new Error("bad model payload");
    models.set(model.id, { multiplier: parseMultiplier(model.credits) });
  }
  return models;
}
function createPricingStore(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = options.now || Date.now;
  const documentRef = options.documentRef ?? (typeof document === "undefined" ? null : document);
  const setTimeoutImpl = options.setTimeoutImpl || globalThis.setTimeout;
  const clearTimeoutImpl = options.clearTimeoutImpl || globalThis.clearTimeout;
  const setIntervalImpl = options.setIntervalImpl || globalThis.setInterval;
  const clearIntervalImpl = options.clearIntervalImpl || globalThis.clearInterval;
  const refreshMs = options.refreshMs ?? REFRESH_MS2;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS2;
  const providerIds = [...new Set((options.providers || PROVIDERS).map(normalizeProvider))];
  const states = new Map(providerIds.map((id) => [id, {
    status: "loading",
    snapshot: null,
    inflight: null,
    requested: false
  }]));
  const listeners = /* @__PURE__ */ new Set();
  let refreshInflight = null;
  let timer = null;
  let started = false;
  function emit() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
      }
    }
  }
  async function request(providerId) {
    const controller = new AbortController();
    let timedOut = false;
    let timeoutId;
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeoutImpl(() => {
        timedOut = true;
        controller.abort();
        reject(new Error("models request timed out"));
      }, timeoutMs);
    });
    const pending = Promise.resolve().then(async () => {
      const response = await fetchImpl(
        MODELS_PATH + "?provider=" + encodeURIComponent(providerId),
        {
          headers: { accept: "application/json" },
          credentials: "same-origin",
          signal: controller.signal
        }
      );
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    });
    pending.catch(() => {
    });
    try {
      const payload = await Promise.race([pending, timeout]);
      if (timedOut) throw new Error("models request timed out");
      return payload;
    } finally {
      clearTimeoutImpl(timeoutId);
    }
  }
  function load(providerId, force = false) {
    const state = states.get(providerId);
    if (!state) return Promise.resolve();
    if (state.inflight) return state.inflight;
    if (!force && state.status === "ok") return Promise.resolve();
    if (!state.snapshot) state.status = "loading";
    const task = (async () => {
      try {
        const payload = await request(providerId);
        const models = parsePayload(payload);
        const updatedAt = typeof payload.fetchedAt === "number" && Number.isFinite(payload.fetchedAt) ? payload.fetchedAt : now();
        state.snapshot = { models, updatedAt };
        state.status = payload.stale === true ? "stale" : "ok";
      } catch {
        state.status = state.snapshot ? "stale" : "unavailable";
      }
      emit();
    })().finally(() => {
      if (state.inflight === task) state.inflight = null;
    });
    state.inflight = task;
    return task;
  }
  function ensure(providerId) {
    const id = normalizeProvider(providerId);
    const state = states.get(id);
    if (!state) return Promise.resolve();
    state.requested = true;
    return load(id);
  }
  function refresh() {
    if (refreshInflight) return refreshInflight;
    const requested = providerIds.filter((id) => states.get(id).requested);
    const task = Promise.all(requested.map((id) => load(id, true))).finally(() => {
      if (refreshInflight === task) refreshInflight = null;
    });
    refreshInflight = task;
    return task;
  }
  function clearPolling() {
    if (timer !== null) clearIntervalImpl(timer);
    timer = null;
  }
  function syncPolling() {
    clearPolling();
    if (!started || documentRef?.hidden) return;
    void refresh();
    timer = setIntervalImpl(() => {
      if (!documentRef?.hidden) void refresh();
    }, refreshMs);
    if (typeof timer?.unref === "function") timer.unref();
  }
  function onVisibilityChange() {
    syncPolling();
  }
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get(providerId, modelId) {
      const state = states.get(normalizeProvider(providerId));
      if (!state) return empty2("unsupported");
      const snapshot = state.snapshot;
      if (!snapshot) return empty2(state.status);
      const model = snapshot.models.get(modelId);
      if (!model) return empty2(state.status, snapshot.updatedAt);
      return {
        status: state.status,
        modelFound: true,
        multiplier: model.multiplier,
        updatedAt: snapshot.updatedAt
      };
    },
    ensure,
    refresh,
    start() {
      if (started) return;
      started = true;
      documentRef?.addEventListener?.("visibilitychange", onVisibilityChange);
      syncPolling();
    },
    stop() {
      started = false;
      clearPolling();
      documentRef?.removeEventListener?.("visibilitychange", onVisibilityChange);
    }
  };
}

// src/client/index.jsx
var import_jsx_runtime3 = require("react/jsx-runtime");
var inject = ["slots"];
function apply(ctx, config = {}) {
  const store = createQuotaStore({
    bohriumProviderIds: [config.provider || "bohrium"],
    gatewayAliases: config.gatewayAliases
  });
  const pricingStore = createPricingStore();
  ctx.slots.inject(
    "conversation.input.model.label",
    () => ctx.slots.register(
      { name: "conversation.input.model.label" },
      ({ provider, model, placement = "trigger" }) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        ModelLabel,
        {
          provider,
          model,
          placement,
          store,
          pricingStore
        }
      )
    )
  );
  store.start();
  pricingStore.start();
  return () => {
    store.stop();
    pricingStore.stop();
  };
}
return module.exports
}
});
