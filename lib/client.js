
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

// src/client/QuotaRing.jsx
var import_react = require("react");
var import_jsx_runtime = require("react/jsx-runtime");
var SIZE = 14;
var STROKE = 2.2;
var R = (SIZE - STROKE) / 2;
var C = 2 * Math.PI * R;
var COLORS = {
  ok: "#22c55e",
  warn: "#eab308",
  low: "#ef4444",
  muted: "#9ca3af"
};
function toneOf(ratio) {
  if (ratio === null || ratio === void 0) return "muted";
  if (ratio > 0.5) return "ok";
  if (ratio >= 0.2) return "warn";
  return "low";
}
function formatTip(providerId, data) {
  const who = providerId || "\u5F53\u524D provider";
  if (!data) return who + "\uFF1A\u8BE5 provider \u672A\u63D0\u4F9B\u989D\u5EA6\u6570\u636E";
  const parts = [];
  const hasRatio = typeof data.ratio === "number";
  const hasAmount = typeof data.remaining === "number" && typeof data.total === "number" && data.total > 0;
  if (hasAmount) {
    parts.push("\u5269\u4F59 " + data.remaining + " / " + data.total + "\uFF08" + Math.round(data.ratio * 100) + "%\uFF09");
  } else if (hasRatio) {
    parts.push("\u5269\u4F59 " + Math.round(data.ratio * 100) + "%");
  } else if (data.detail) {
    parts.push(data.detail);
  } else {
    return who + "\uFF1A\u8BE5 provider \u672A\u63D0\u4F9B\u989D\u5EA6\u6570\u636E";
  }
  if (data.stale) {
    parts.push("\u90E8\u5206\u8D26\u53F7\u6682\u65E0\u8BFB\u6570");
  } else if (typeof data.updatedAt === "number" && data.updatedAt > 0) {
    const mins = Math.max(0, Math.round((Date.now() - data.updatedAt) / 6e4));
    parts.push(mins < 1 ? "\u521A\u521A\u66F4\u65B0" : mins + " \u5206\u949F\u524D\u66F4\u65B0");
  }
  return who + "\uFF1A" + parts.join(" \xB7 ");
}
function QuotaRing({ providerId, store }) {
  const [, force] = (0, import_react.useState)(0);
  (0, import_react.useEffect)(() => {
    if (!store) return void 0;
    return store.subscribe(() => force((n) => n + 1));
  }, [store]);
  (0, import_react.useEffect)(() => {
    if (store && providerId) store.refresh();
  }, [store, providerId]);
  const data = store ? store.get(providerId) : void 0;
  const ratio = data && typeof data.ratio === "number" ? data.ratio : null;
  const color = COLORS[toneOf(ratio)];
  const filled = ratio === null ? 0 : Math.max(0, Math.min(1, ratio));
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "span",
    {
      "data-quota-ring": providerId || "",
      title: formatTip(providerId, data),
      style: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: SIZE,
        height: SIZE,
        marginLeft: 4,
        verticalAlign: "middle",
        flex: "0 0 auto"
      },
      children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("svg", { width: SIZE, height: SIZE, viewBox: "0 0 " + SIZE + " " + SIZE, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "circle",
          {
            cx: SIZE / 2,
            cy: SIZE / 2,
            r: R,
            fill: "none",
            stroke: COLORS.muted,
            strokeOpacity: 0.3,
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
            strokeDashoffset: C * (1 - filled),
            transform: "rotate(-90 " + SIZE / 2 + " " + SIZE / 2 + ")",
            style: { transition: "stroke-dashoffset 300ms ease" }
          }
        )
      ] })
    }
  );
}

// src/client/store.js
var REFRESH_MS = 3e4;
var BALANCE_PATH = "/api/quota-ring/balance";
function resolveGateway() {
  const cfg = globalThis.__DSH_QUOTA_RING_CONFIG__;
  if (cfg && typeof cfg.baseURL === "string") {
    return { baseURL: cfg.baseURL.replace(/\/$/, ""), apiKey: cfg.apiKey };
  }
  return { baseURL: "http://127.0.0.1:3065/v1", apiKey: void 0 };
}
function createQuotaStore() {
  const byProvider = /* @__PURE__ */ new Map();
  const listeners = /* @__PURE__ */ new Set();
  let timer = null;
  let inflight = null;
  function emit() {
    for (const fn of listeners) {
      try {
        fn();
      } catch {
      }
    }
  }
  function markAllStale() {
    for (const v of byProvider.values()) v.stale = true;
  }
  async function refreshGateway() {
    const { baseURL, apiKey } = resolveGateway();
    const headers = { accept: "application/json" };
    if (apiKey) headers.authorization = "Bearer " + apiKey;
    const res = await fetch(baseURL + "/quota", { headers, credentials: "omit" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const body = await res.json();
    const providers = body && body.providers;
    if (!providers || typeof providers !== "object") throw new Error("bad payload");
    return Object.entries(providers).map(([id, v]) => [String(id).toLowerCase(), {
      remaining: typeof v?.remaining === "number" ? v.remaining : null,
      total: typeof v?.total === "number" ? v.total : null,
      ratio: typeof v?.ratio === "number" ? v.ratio : null,
      updatedAt: typeof v?.updatedAt === "number" ? v.updatedAt : null,
      stale: v?.stale === true,
      detail: null
    }]);
  }
  async function refreshBohrium() {
    const res = await fetch(BALANCE_PATH, {
      headers: { accept: "application/json" },
      credentials: "same-origin"
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const body = await res.json();
    if (!body || body.ok !== true) return [];
    const id = String(body.provider || "bohrium").toLowerCase();
    if (body.kind === "plan") {
      const pct = typeof body.remainingPercent === "number" ? body.remainingPercent : null;
      return [[id, {
        remaining: null,
        total: null,
        ratio: typeof body.ratio === "number" ? body.ratio : null,
        updatedAt: typeof body.fetchedAt === "number" ? body.fetchedAt : null,
        stale: false,
        detail: pct === null ? null : "\u5957\u9910\u5269\u4F59 " + pct + "%" + (body.expiresAt ? "\uFF0C" + String(body.expiresAt).slice(0, 10) + " \u5230\u671F" : "")
      }]];
    }
    return [[id, {
      remaining: null,
      total: null,
      ratio: null,
      updatedAt: typeof body.fetchedAt === "number" ? body.fetchedAt : null,
      stale: false,
      detail: "\u4F59\u989D \xA5" + body.balance + (typeof body.photon === "number" ? "\uFF0C\u5149\u5B50 " + body.photon : "")
    }]];
  }
  async function refreshOnce() {
    if (inflight) return inflight;
    inflight = (async () => {
      const results = await Promise.allSettled([refreshGateway(), refreshBohrium()]);
      let anyOk = false;
      for (const r of results) {
        if (r.status !== "fulfilled") continue;
        anyOk = true;
        for (const [id, value] of r.value) byProvider.set(id, value);
      }
      if (!anyOk) markAllStale();
      emit();
      inflight = null;
    })();
    return inflight;
  }
  return {
    /** 订阅变化，返回取消函数。 */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** 取某个 provider 的额度；没有数据返回 undefined。 */
    get(providerId) {
      if (!providerId) return void 0;
      return byProvider.get(String(providerId).toLowerCase());
    },
    /** 立即刷新一次。 */
    refresh: refreshOnce,
    /** 启动轮询。重复调用安全。 */
    start() {
      if (timer !== null) return;
      refreshOnce();
      timer = setInterval(refreshOnce, REFRESH_MS);
      if (typeof timer?.unref === "function") timer.unref();
    },
    /** 停止轮询。 */
    stop() {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    }
  };
}

// src/client/index.jsx
var import_jsx_runtime2 = require("react/jsx-runtime");
var inject = ["slots"];
function apply(ctx) {
  const store = createQuotaStore();
  ctx.slots.inject(
    "conversation.input.model.label",
    () => ctx.slots.register(
      { name: "conversation.input.model.label" },
      ({ provider, model }) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
        model.name,
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(QuotaRing, { providerId: provider.id, store })
      ] })
    )
  );
  store.start();
}
return module.exports
}
});
