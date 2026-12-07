# SyncClipboard Web

浏览器里的 [SyncClipboard](https://github.com/Jeric-X/SyncClipboard) 客户端。不装客户端、不开终端，打开网页就能收发剪贴板、检索历史。

React 19 + TypeScript + Vite 构建，零运行时依赖；自带 BFF、离线队列、SSE 推送、PWA 与完整测试。

![桌面端](docs/screenshot.png)

<img src="docs/screenshot-mobile.png" width="300" alt="移动端" />

---

## 为什么需要它

官方客户端覆盖 Windows / macOS / Linux / Android，iOS 靠快捷指令。真正的缺口是**不属于你的设备**——公司电脑、会议室、朋友的 Mac、iPad 浏览器——装不了客户端，但都开着浏览器。网页版补的是这一环：换设备后不必先装东西。

第二个缺口是**检索**。剪贴板历史本质是个人知识中转站，桌面端的列表适合「翻」不适合「查」。网页端天生适合大屏加键盘：全文搜索、标签、星标、命令面板，把「翻找」变成「命令」。

## 功能

**剪贴板**
- 实时显示当前剪贴板：文本 / 图片 / 文件，按类型分别渲染
- 超过 10KB 的文本按服务端约定走附件通道，默认只显示预览，点一下加载全文
- 一键复制到本机剪贴板（文本 / 图片）、下载原文件、图片灯箱缩放

**发送**
- 文本框发送（Ctrl/⌘+Enter）、直接粘贴截图、拖拽上传、文件选择器
- 上传进度、失败分类提示、断网自动进离线队列

**历史**
- 分页 50、类型筛选、全文搜索（可含标题）、星标、标签、置顶
- 批量多选：批量删除、批量打标签
- 把任意历史条目「设为当前剪贴板」——走服务端 Hash 复用，不重复上传
- 详情面板显示创建时间、最后访问、大小、版本、Hash

**体验**
- 命令面板（`⌘K`）：搜历史直接设为当前剪贴板，或执行刷新/设置/主题/补发
- 快捷键：`/` 聚焦搜索、`R` 刷新、`Esc` 关闭
- 深色 / 浅色 / 跟随系统，中文 / English
- PWA：可安装、离线外壳、`share_target` 预留
- 响应式：桌面双栏，移动端上下堆叠

**工程**
- 会话模式（BFF）：浏览器不接触服务端密码，签名 cookie + 服务端注入 Basic
- SSE 推送：服务端替所有标签页轮询一次上游，浏览器只收事件
- 离线队列：IndexedDB 暂存，恢复网络自动补发
- 错误分类：401 / 403 / 404 / 409 / 422 / 5xx / 网络 / 超时分别给出可读提示
- 安全响应头：CSP、nosniff、frame-ancestors、referrer-policy

## 一键安装（从 GitHub 拉取）

在服务器上直接复制这一条（只需要改 `5034` 为你 CDN 回源规则里的端口）：

```bash
curl -fsSL https://raw.githubusercontent.com/puz102/syncclipboard-web/main/deploy/bootstrap.sh | sudo bash -s -- \
  --ref v1.0.12 --proxy none --mode bff --listen-port 5034
```

`--ref` 指向 tag 时会直接下 Release 里的预构建产物，不需要装 Node、不需要构建；去掉它就用 `main` 分支从源码构建（需要 Node 20+，几分钟）。

国内拉不动 `raw.githubusercontent.com` 时，换成 jsDelivr：

```bash
curl -fsSL https://cdn.jsdelivr.net/gh/puz102/syncclipboard-web@main/deploy/bootstrap.sh -o /tmp/bootstrap.sh
sudo bash /tmp/bootstrap.sh --ref v1.0.12 --proxy none --mode bff --listen-port 5034
```

**其余全部自动**：上游地址试本机 5033 / 5032 / 8080 找服务端；TLS 证书从服务端 `appsettings.json` 读出并复用；服务端账号从同一份配置的 `AppSettings` 读出；上游是 https 时自动用内置的 Cloudflare 源服务器根证书。探测不到时才需要 `--upstream`、`--config`、`--tls-cert/--tls-key`、`--upstream-user/--upstream-pass`。

想知道当前有哪些版本：

```bash
curl -fsSL https://api.github.com/repos/puz102/syncclipboard-web/releases/latest | grep tag_name
```

`bootstrap.sh` 自己的参数（必须写在最前面）：`--repo`（默认 `puz102/syncclipboard-web`）、`--ref`、`--source`（强制源码构建）、`--mirror`（GitHub 加速前缀）、`--keep`。**其余参数原样透传给 `deploy/install.sh`**，完整列表见 [docs/INSTALL.md](docs/INSTALL.md)。

## 快速开始

### 0. 先体检（服务端已经在跑的话，从这里开始）

```bash
npm run doctor -- --upstream https://clip.example.com --user <服务端账号> --pass <密码>
```

它逐项检查连通性与 TLS、Basic 认证（含错误凭据是否被正确拒绝）、服务端版本与能力、当前剪贴板可读性、跨域放行情况、上传通道吞吐，最后直接打印适配你这台服务器的 nginx 配置和推荐拓扑。任何一项 ✗ 都带原因，不用猜。

### 1. Docker Compose（一条命令）

```bash
# 生成会话密钥后启动：官方服务端 + 网页客户端
export SESSION_SECRET=$(openssl rand -hex 32)
export UPSTREAM_USER=admin UPSTREAM_PASSWORD=your-server-password
export WEB_USER=admin WEB_PASSWORD=your-web-password
docker compose up -d
# 打开 http://localhost:8080
```

生产环境在前面再放一层 HTTPS 反代，保持 `COOKIE_SECURE=true`。

### 2. 本地开发

```bash
npm install
npm run mock        # 终端 A：零依赖模拟服务端 http://127.0.0.1:8787  demo/demo
npm run dev         # 终端 B：Vite http://127.0.0.1:5173（已代理 /api、/file）
```

登录页服务器地址留空即「使用当前站点」。

### 3. 静态托管 + 反代

```bash
npm run build       # 产物在 dist/
npm run bff         # 或用 Dockerfile 里的运行阶段
```

完整拓扑与 nginx / Caddy 配置见 `nginx.conf.example`、`Caddyfile.example`。

## 部署拓扑怎么选

| 拓扑 | 组件 | 适用 | 代价 |
|---|---|---|---|
| **A. BFF 同源**（推荐） | nginx/Caddy → BFF → 服务端 | 想开箱即用、要 SSE、不想暴露服务端密码 | 多一个进程（Node，零依赖） |
| B. 纯静态 + 反代 | nginx 托管 dist，`/api` 直转服务端 | 只想放个静态页 | 浏览器直发 Basic，无 SSE（退化为轮询） |
| C. 跨域 | 前端与服务端不同域 | 已有独立域名规划 | 必须在网关放行 `Authorization` 与 `X-SyncClipboard-Transfer-Data-Hash` 并处理 OPTIONS |

方案 A 里浏览器只和 BFF 说话：同源、无 CORS、凭据不下发。

### 服务端已部署在服务器上

不用动服务端，只在同一台机器上加一个静态站点。三步：

```bash
npm ci && npm run build
npm run doctor -- --upstream http://127.0.0.1:5033 --user <账号> --pass <密码>   # 确认能力与拓扑
sudo ./deploy/install.sh --domain clip.example.com --upstream http://127.0.0.1:5033
```

`install.sh` 会装 nginx（已有则复用）、把 `dist/` 拷到 `/var/www/syncclipboard-web`、写入站点配置、`nginx -t` 校验后 reload，并在有 certbot 时自动签发证书。已有站点配置会先备份。

想要「浏览器不接触服务端密码 + SSE 实时推送」，把模式换成 BFF：

```bash
sudo ./deploy/install.sh --domain clip.example.com --mode bff --upstream http://127.0.0.1:5033 --email you@example.com
```

它会生成 `/etc/syncclipboard-web/env`（内含随机会话密钥与随机网页密码）、装好 systemd 服务、把 nginx 指到 BFF。装完按提示把 `UPSTREAM_USER` / `UPSTREAM_PASS` 填进去再 `systemctl restart syncclipboard-web` 即可。

如果服务端在另一台机器（或用 Docker 单独部署网页端）：

```bash
cp .env.example .env && vi .env      # 填 UPSTREAM 与密码
docker compose -f deploy/docker-compose.prod.yml up -d --build
```

**HTTPS 由 CDN / 源站规则终结（不用 nginx）**：直接跑 BFF，把对外域名回源到这个端口即可，不装 nginx、不签证书、配置里没有域名：

```bash
sudo ./deploy/install.sh --proxy none --mode bff --upstream http://127.0.0.1:5033
# 然后：在 CDN 里把 https://<你的域名>/ 指向这台机器的 8080 端口
```

以后换域名、换服务器、换 CDN，只改那条回源规则；应用侧一行都不用动。要挂到子路径（`https://host/clip/`）就在 `/etc/syncclipboard-web/env` 里加 `BASE_PATH=/clip` 再重启服务。

### 部署期才确定的变量

**源码和构建产物里没有任何域名。** 下面这些全部在部署时才决定，改完重启即可，不需要重新构建：

| 变量 | 决定时机 | 说明 |
|---|---|---|
| 域名 / 回源地址 | 部署时（CDN 或反代） | 从不进入代码；应用只认「当前站点」 |
| `UPSTREAM` | 运行期 | BFF 连到哪台 SyncClipboard 服务端 |
| `BASE_PATH` | 运行期 | 子路径部署时填 `/clip`，否则留空 |
| `WEB_USER` / `WEB_PASS` | 运行期 | 浏览器登录用，和服务器账号解耦 |
| `SESSION_SECRET` | 运行期 | 会话 cookie 签名密钥 |
| `COOKIE_SECURE` | 运行期 | TLS 在哪终结就决定它；CDN 终结时保持 `true` |
| `PUBLIC_TITLE` / `PUBLIC_LOCALE` | 运行期 | 页面标题与默认语言 |
| `VITE_BASE` | 构建期（可选） | 默认 `./`，同一份产物可放任意域名与路径 |

前端启动时读同目录的 `config.json`：有 BFF 时由它按环境变量动态生成（并把登录页的服务端地址锁成当前站点），纯静态部署时你自己放一份即可。没有这个文件就按「当前站点」处理。

## HTTPS 与 HTTP

### HTTPS 的四条落地路线

| 方案 | 怎么做 | 证书谁管 | 适合 |
|---|---|---|---|
| **CDN / 源站规则终结** | CDN 回源到 BFF；Full (strict) 时源站用 Origin CA 证书，BFF 可自带 TLS（`--tls-cert/--tls-key`） | CDN 自动 + Origin CA 15 年 | 已有域名和 CDN，不想在服务器上装东西 |
| **隧道** | `cloudflared tunnel --url http://127.0.0.1:8080`、Tailscale Serve、frp | 隧道方 | 没有公网 IP、不想开端口 |
| **本机反代自动证书** | Caddy 两行配置 / Traefik Docker label / nginx + certbot | 机器自己 ACME | 有固定公网 IP 和域名 |
| **自签 / 内网 CA** | Caddy `tls internal`、mkcert | 自己，需要客户端信任 | 纯内网、临时验证 |

四种对应用代码的要求完全一样：**应用只认「当前站点」**，谁是 HTTPS 终结者都无所谓。换方案时只改回源或反代，前端一行不动。每种方案的证书从哪来、怎么续、源站要不要证书，见 [docs/HTTPS.md](docs/HTTPS.md)。

两个容易踩的点：

- CDN 终结时，源站看到的是 http，所以 `COOKIE_SECURE` 要保持 `true`（浏览器侧是 https），否则会话 cookie 会被丢掉。
- SSE 怕缓冲。BFF 已经发了 `no-transform` 与 `X-Accel-Buffering: no`，并每 25 秒心跳一次；如果 CDN 仍然缓冲，前端会自动退回轮询，只是实时性从推送变 3 秒轮询。

### HTTP 能不能用

能跑，但浏览器把**非 localhost 的 http** 视为「非安全上下文」，有三处降级：

| 能力 | HTTPS / localhost | HTTP（内网 IP） |
|---|---|---|
| 同步剪贴板（文本/图片/文件） | 正常 | 正常（哈希走内置纯 JS 兜底，大文件略慢） |
| 复制文本到本机 | 正常 | 正常（退化为 `execCommand("copy")`） |
| 复制图片到本机 | 正常 | 不可用，自动改为下载 |
| PWA 安装 / 离线外壳 | 正常 | 不可用（没有 Service Worker） |
| 凭据传输 | TLS 加密 | Basic 凭据明文，同网段可嗅探 |

这些不是实现取舍，是浏览器的硬限制：`crypto.subtle` 和 `navigator.clipboard` 在非安全上下文里根本不存在。所以项目里做了两层兜底——纯 JS SHA-256（与服务端结果一致，单测覆盖了 0/55/56/63/64 等填充边界）和 `execCommand` 文本复制——让 HTTP 至少「能同步、能复制文本」，同时在界面顶部明确提示哪些能力被禁用。

结论：`http://localhost` 或一次性调试可以；只要不是本机，就上 HTTPS。内网长期使用也建议上，因为复制图片和 PWA 是日常最常用的两项。

## 协议对接

对着 `SyncClipboard.Server.Core` 的实际实现写的，不是猜的：

| 端点 | 方法 | 用途 | 关键细节 |
|---|---|---|---|
| `/api/version` `/api/capabilities` `/api/time` | GET | 探活、能力探测 | 老服务端缺字段也能降级 |
| `/SyncClipboard.json` | GET | 当前剪贴板 | 服务端有内存缓存 |
| `/SyncClipboard.json` | PUT | 发布剪贴板 | 带 `Hash` 且历史存在同 `Type-Hash` 时复用条目 |
| `/file/{name}` | PUT | 上传附件 | 裸 body，服务端先当中转区再移入持久目录 |
| `/api/history/query` | POST | 历史分页 | **multipart/form-data**，页大小固定 50 |
| `/api/history` | POST | 新建历史 | `data` 必须是最后一个 part |
| `/api/history/{Type-Hash}/data` | GET | 取附件 | 响应头回传 `X-SyncClipboard-Transfer-Data-Hash` |
| `/api/history/{Type}/{hash}` | PATCH | 星标 / 标签 / 置顶 / 删除 | 版本冲突返回 409 |
| `/api/history/statistics` | GET | 统计 | 老版本没有，失败即忽略 |

### 四个必须知道的坑

**1. 服务端没有开 CORS。** `Web.Configure` 里没有 `UseCors`，跨域请求会被浏览器直接拦掉，报错只有 `TypeError: Failed to fetch`。所以要么 BFF 同源，要么在网关放行自定义头并处理预检。

**2. SignalR 在浏览器里用不了。** Hub 带 `[Authorize]`，`BasicAuthenticationHandler` 只认 `Authorization` 头；浏览器 WebSocket 不允许自定义请求头，`@microsoft/signalr` 的 `accessTokenFactory` 发 Bearer 会被拒。所以实时性做了两层：有 BFF 时用 SSE（服务端轮询上游，浏览器只收推送），没有 BFF 时前端轮询 `/SyncClipboard.json` 并比对 `Hash + Type`。

**3. 文本有 10240 字符的附件阈值。** `TextProfile` 超阈值会把正文挪进附件：`Text` 只保留前 10240 字符、`HasData=true`、`Hash` 仍是全文 SHA-256。无脑塞全文会拿到 `400 Inline data does not match the profile hash`。

**4. 序列化约定。** MVC 默认输出 camelCase，枚举序列化为字符串（`"Text"`），但输入接受数字枚举。客户端两侧都做了归一化，服务端换策略也不会崩。发布顺序必须是**先 PUT 文件、再 PUT profile**。

## 安全模型

- **会话模式**：浏览器只拿到 `HttpOnly; SameSite=Lax` 的签名 cookie（HMAC-SHA256，30 天过期），服务端密码留在 BFF 环境变量里。
- **直连模式**：Basic 凭据存在本机 localStorage（勾选「不记住」则只存 sessionStorage）。这是浏览器直连的固有代价，产品上默认引导用 BFF。
- **CSP**：`default-src 'self'`、`object-src 'none'`、`frame-ancestors 'none'`，不加载任何第三方脚本。
- **传输**：附件走同源 `/file/`，不做二次编码，避免大文件内存翻倍。

## 浏览器边界

浏览器剪贴板是「用户手势驱动」的：读要 HTTPS 加显式操作，Safari 只允许写不允许读。所以网页版不是「后台自动同步」，而是「打开就同步、粘贴即发送」——这恰好符合临时设备的使用节奏。后台标签页的定时器会被节流，所以轮询在页面隐藏时暂停，`visibilitychange` 时立刻补一次。

## 开发与测试

```bash
npm run typecheck   # tsc --noEmit
npm test            # 61 个单元测试（vitest）
npm run build       # tsc + vite build
npm run test:e2e    # 25 个端到端断言（真实 Chrome + BFF + mock 服务端）
npm run verify      # 以上全部
```

单元测试覆盖协议层（含 10KB 阈值、camelCase 归一化、重试策略、错误码）、reducer、离线队列、i18n 键对齐、本地存储。

端到端覆盖：会话模式登录、首屏渲染、界面发送、命令面板、主题切换、星标写回、刷新保持登录、SSE 推送、离线队列补发、直连模式登录、老服务端（无历史接口）降级、子路径部署（/clip/）、控制台零错误。

## 目录结构

```
src/
├── core/          协议层：api / crypto / errors / storage / offlineQueue / poller / store
├── state/         纯 reducer（可单测）+ 初始状态
├── app/           AppProvider（动作 + 生命周期）、App 根组件
├── features/      auth / clipboard / composer / history / palette / settings / lightbox / shell
├── ui/            Button / Dialog / Field / Icon / Toasts / useObjectUrl / useHotkeys
├── i18n/          zh-CN.json / en-US.json（键集合由测试强制对齐）
└── styles/        tokens.css（主题变量）+ app.css（布局与组件）
bff/               零依赖 Node 服务：静态托管 + 反代 + 会话 + SSE
deploy/            install.sh / nginx 模板 / systemd 单元 / Caddyfile / 生产 compose
scripts/           doctor.mjs（部署体检）、gen-icons.mjs
public/            manifest / sw.js / 图标
tests/unit/        vitest 单元测试
tests/e2e/         playwright-core 端到端 + 截图脚本
mock-server.mjs   零依赖模拟服务端（行为对齐官方实现）
```

架构细节见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 路线图

1. **服务端缩略图**：列表按需拉原图，图多会慢；服务端加 `?thumb=1` 会明显改善。
2. **Web Share Target 落地**：`share_target` 已声明，还差一个 `/share` 路由把分享内容直接发布。
3. **冲突合并界面**：PATCH 已返回 409 + 最新版本，可以做「以服务端为准 / 以本地为准」。
4. **多用户**：服务端目前是 `HARD_CODED_USER_ID`，等官方支持真实用户体系后，网页版可做团队共享剪贴板。
5. **历史导出**：批量下载已具备，缺一个打包成 zip 的出口。

## 兼容性

| 服务端 | 状态 |
|---|---|
| SyncClipboard.Server 3.x（含历史同步） | 完整功能 |
| 无 `/api/history` 的老版本 | 当前剪贴板可用，历史区显示空列表 |
| WebDAV 模式 | 不支持（本项目针对 HTTP 服务端协议） |

## 许可证

[MIT](LICENSE)。更新记录见 [CHANGELOG.md](CHANGELOG.md)。

本项目是 [SyncClipboard](https://github.com/Jeric-X/SyncClipboard) 的第三方网页客户端，与上游项目无隶属关系；协议实现依据其服务端源码与官方文档。
