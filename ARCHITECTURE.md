# 架构说明

## 分层

```
┌──────────────────────────────────────────────────────────────┐
│ features/   界面与业务动作（React 组件，只依赖 useApp()）      │
├──────────────────────────────────────────────────────────────┤
│ app/        AppProvider：动作编排、生命周期、SSE / 轮询 / 队列 │
├──────────────────────────────────────────────────────────────┤
│ state/      appReducer：纯函数，所有状态迁移可单测             │
├──────────────────────────────────────────────────────────────┤
│ core/       协议层：api / crypto / errors / storage / queue    │
│             poller / store —— 不 import 任何 React            │
├──────────────────────────────────────────────────────────────┤
│ 浏览器 API  fetch / crypto.subtle / IndexedDB / EventSource    │
└──────────────────────────────────────────────────────────────┘
```

关键约束：`core/` 与 `state/` 不依赖 React，所以可以在 Node 里直接单测；`features/` 不直接碰 `fetch`，一律通过 `useApp().actions`。

## 状态管理

单一 `useReducer` + 一个 context。没有引入 Redux/Zustand/TanStack Query：状态形状固定、动作数量有限，多一层库只会增加心智负担。

- `appReducer.ts` 是纯函数，7 个用例覆盖合并、去重、删除、筛选、登出重置。
- `AppProvider` 负责有副作用的部分：API 调用、轮询/SSE、离线队列、主题、持久化。
- `stateRef` 让回调读到最新状态，避免闭包读到过期值；动作用 `useCallback` 固定引用，`useMemo` 一次性组装 context 值。

## 三条关键数据流

### 发布文本

```
Composer.send()
  → actions.sendText(text)
    → api.publishText(text)
        text.length <= 10240 → PUT /SyncClipboard.json {Type,Hash,Text,HasData:false}
        text.length >  10240 → PUT /file/text_<hash>.txt  →  PUT /SyncClipboard.json {…,HasData:true,TransferDataHash}
    → 网络类错误 → queue.enqueueText(text) → 状态栏显示待补发
    → refreshProfile() + refreshHistory(true)
```

### 历史查询

```
filter 变化 / 刷新
  → actions.setFilter / refresh
    → api.queryHistory({page, types, searchText, starred, tags, sortByLastAccessed})
        → POST /api/history/query（multipart，页大小 50）
    → dispatch history/set | history/append（按 Type:Hash 去重）
```

### 实时更新

```
有 BFF（会话模式）         没有 BFF
  EventSource /events        Poller（默认 3s）
    ← BFF 轮询上游一次         → GET /SyncClipboard.json
    → profile 事件             → 比较 Hash + Type
  → refreshProfile()          → 变化则 refreshHistory(true)
```

轮询在 `document.hidden` 时跳过，`visibilitychange` 时立即补一次；连续失败按 1x/2x/3x… 退避，上限 60s。

## 错误处理

所有网络失败统一收敛到 `classifyError()`：

| 来源 | kind | 界面表现 |
|---|---|---|
| 401 | auth | 直连模式下登出并提示；会话模式下提示重新登录 |
| 403 | forbidden | 提示无权限 |
| 404 | notfound | 「地址可达但不是 SyncClipboard 服务端」 |
| 409 | conflict | 「条目已被其他设备修改」 |
| 422 | protocol | 哈希/字段校验失败 |
| 5xx | server | 服务端错误（GET 自动重试 2 次） |
| TypeError | network | 「网络不可达或被跨域拦截」+ 进离线队列 |
| AbortError | timeout | 请求超时 |

kind 直接映射到 i18n 键 `error.<kind>`，所以新增一种错误只需要加一个翻译键。

## 离线队列

- 适配器模式：`QueueAdapter` 有 IndexedDB 与内存两种实现，单测用内存版。
- 严格 FIFO：遇到失败立即停止并保留剩余条目，避免乱序覆盖剪贴板。
- 每条记录 `attempts` / `lastError`，便于将来做「手动丢弃」。
- 触发补发的时机：`online` 事件、用户点状态栏、设置面板手动补发。

## 性能取舍

- **分页而不是无限滚动**：服务端固定 50 条一页，滚动加载更多，配合 `content-visibility: auto` 让视口外条目跳过渲染。
- **Blob 缓存**：`AppProvider` 维护 `Map<type:hash, objectURL>`，列表与详情共享同一份图片，切条目不再重新下载。
- **按需加载全文**：10KB 以上的文本只在用户点击时拉附件。
- **构建产物**：290KB JS / 90KB gzip，无第三方运行时依赖。

## 可测试性设计

| 设计 | 带来的测试能力 |
|---|---|
| `SyncClipboardApi` 接受 `fetchImpl` | 单元测试用假 fetch 断言 URL、方法、请求体、重试次数 |
| 协议层不 import React | 可以直接在 Node 里跑真实请求（e2e 与单元测试共用同一份实现） |
| reducer 是纯函数 | 状态迁移全部可断言，无需渲染 |
| `QueueAdapter` 可替换 | 队列逻辑无需真实 IndexedDB |
| i18n 键集合测试 | 两种语言不会漏键、不会丢占位符 |
| `data-testid` 只加在关键交互点 | e2e 稳定，不污染组件结构 |

## 已知限制

1. **服务端单用户**：历史接口里用户 ID 是硬编码的，网页版无法做真正的多账号。
2. **无上传进度（fetch 路径）**：只在支持 XHR 且传了回调时才有进度；BFF 场景下大文件建议直接走 `/file/`。
3. **SSE 需要 BFF**：纯静态部署退化为轮询。
4. **不做 E2E 加密**：剪贴板内容在服务端是明文，与官方客户端一致；需要端到端加密要改协议。
