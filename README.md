# dsh-quota-ring

在 DSH 的「模型选择」按钮旁显示一个**剩余额度圆环**，直观看到当前 provider 还剩多少额度。

## 它做什么

选中某个模型时，模型名旁边出现一个 16×16 的小圆环：

| 圆环 | 含义 |
|------|------|
| 绿色 | 剩余 > 50% |
| 黄色 | 剩余 20% ~ 50% |
| 红色 | 剩余 < 20% |
| 灰色 | 该 provider 没有额度数据 |

鼠标悬停显示明细：`Qoder：剩余 5172.5 / 8500（61%）· 2 分钟前更新`。

圆环跟随当前选中的模型 —— 切到 Trae 的模型，就显示 Trae 的额度。

## 前置条件

需要一个提供 `GET /v1/quota` 的 Agent2API 网关（本插件配套的补丁版本）。

响应格式：

```json
{
  "providers": {
    "qoder": {
      "remaining": 5172.5,
      "total": 8500.0,
      "ratio": 0.608,
      "updatedAt": 1765526400000,
      "accounts": 1,
      "accountsWithReading": 1,
      "stale": false
    }
  }
}
```

`ratio` 为 `null` 时显示灰环。

## 数据从哪来

**关键：本插件不会触发任何上游额度查询。**

`/v1/quota` 读的是 Agent2API 内存里已有的额度快照（每个账号最近一次成功查询的结果）。
上游查询的节奏完全由 Agent2API 自己的节流机制控制（刚调用过的账号 60 秒、空闲账号 10 分钟等），
本插件只按 30 秒的间隔读这个本地接口，开销可以忽略。

这意味着圆环的数字可能滞后几分钟，但**绝不会因为你盯着它看而触发上游风控**。

## 配置

默认连 `http://127.0.0.1:3065/v1`（本机 loopback，不需要 Key）。

要改地址或带 Key，在浏览器里设置：

```js
globalThis.__DSH_QUOTA_RING_CONFIG__ = {
  baseURL: 'http://127.0.0.1:3065/v1',
  apiKey: 'sk-a2a-...',   // 可选；带上后按 Key 的 allowedProviders 过滤
}
```

## 开发

```bash
npm install
npm run build     # 产出 lib/client.js 与 lib/index.js
```

## 安装

在 DSH profile 的 `package.json` 里：

```json
{
  "dsh": {
    "profile": {
      "bundles": ["dsh-quota-ring", "..."]
    }
  },
  "dependencies": {
    "dsh-quota-ring": "link:/home/bandiera/dsh-quota-ring"
  }
}
```

然后重启 `dsh web`。

## 实现说明

挂载点是 `conversation.input.model.label` —— DSH 官方文档化的 inline 单值插槽，
owner 会传入当前 `{ provider, model, placement, selected }`。这是唯一无需改动
DSH 本体就能在模型名旁插入元素的扩展点。

## License

MIT
