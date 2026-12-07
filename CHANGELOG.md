# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.0.13] - 2026-12-07

### 修复

- 默认不再从源码构建：未指定 `--ref` 时自动解析最新发布版本，直接使用 Release 预构建产物（不需要 Node、不需要构建）
- 只有显式 `--ref <分支>` 或 `--source` 时才走源码构建

## [1.0.12] - 2026-12-07

### 修复

- 分支（如 `main`）没有预构建产物时不再白试 4 次 Release 下载，直接提示改为源码构建
- 新增 ERR trap：任何命令失败都打印失败的行号与命令，不再静默退出
- README 主命令改为带 `--ref`，默认走预构建产物（不需要 Node、不需要构建）

## [1.0.11] - 2026-12-07

### 新增

- 服务端账号自动探测：从服务端 `appsettings.json` 的 `AppSettings.UserName/Password` 读出并写入 BFF，装完即可登录，不用再手动编辑 env
- 新增 `--upstream-user` / `--upstream-pass` 覆盖自动探测值
- 探测到占位账号 `your_username` / `your_password` 时明确警告会 401

## [1.0.10] - 2026-12-07

### 改进

- 上游是本机回环（127.0.0.1 / ::1 / localhost）时，BFF 自动跳过主机名匹配——证书链仍然校验，只是不再要求证书 SAN 里含 127.0.0.1
- 自动 CA 里追加服务端自身证书，自签证书也能直接验证
- 安装时若没有证书会明确警告 526 风险

### 结果

同机 https 上游不再需要 `--upstream-sni`，安装命令回到「只给监听端口」：

```bash
sudo bash bootstrap.sh --ref v1.0.10 --proxy none --mode bff --listen-port 5034
```

## [1.0.9] - 2026-12-07

### 修复

- BFF 新增 `UPSTREAM_SERVERNAME`：上游是 https 且连的是 `127.0.0.1` 时，用指定域名做 SNI 与证书校验，解决 `ERR_TLS_CERT_ALTNAME_INVALID`（Origin CA 证书的 SAN 只有域名、没有 IP）
- 安装脚本新增 `--upstream-sni`，并在 https + 回环 IP 时自动从服务端证书的 SAN 里挑一个域名

## [1.0.8] - 2026-12-07

### 新增

- 内置 Cloudflare 源服务器根证书（`deploy/ca/cloudflare-origin-{rsa,ecc}.pem`）
- 上游是 https 且未指定 `--upstream-ca` 时自动使用内置根证书，连本机 https 服务端不再需要手动准备 CA

## [1.0.7] - 2026-12-07

### 修复

- 上游探测顺序改为 `5033 → 5032 → 8080`：官方 `appsettings.json` 默认就是 `http://*:5033`（https 端点默认注释），之前把 5032 排在前面会误判
- 探测增加校验：`/api/version` 返回 200 时必须带 `version` 字样才算命中，避免被同端口上的其它 Web 服务骗到；401 仍视为服务端

## [1.0.6] - 2026-12-07

### 修复

- 解析服务端配置前先去掉 UTF-8 BOM（Windows 编辑器常见，会导致 JSON.parse 直接失败）
- JSON 解析失败时输出出错位置附近的原文片段，便于定位

## [1.0.5] - 2026-12-07

### 修复

- 证书解析器容忍尾逗号（JSONC 常见写法），并对 Kestrel 的键大小写不敏感
- 支持端点级证书写法 `Kestrel:Endpoints:<https>:Certificate`
- 探测失败时把具体原因（JSON 解析失败 / 没有证书段 / PFX 需转 PEM / 文件不存在）逐行打印出来，不再是一句笼统提示
- 单元测试覆盖上述场景（10 个文件 73 个用例）

## [1.0.4] - 2026-12-07

### 新增

- 安装脚本支持 GitHub 加速镜像：源码包与 Release 产物下载失败时自动依次尝试 `ghproxy.net` / `ghfast.top` / `gh-proxy.com`
- 新增 `--mirror PREFIX` 指定自有加速前缀，`--mirror none` 强制直连
- 文档补充国内网络下的三种安装方式（jsDelivr 取脚本 / 指定镜像 / 走代理）

## [1.0.3] - 2026-12-07

### 修复

- 证书自动探测不再只依赖进程工作目录：从 `/proc/<pid>/cmdline` 解析 `--contentRoot`、`--contentRoot=`、dll 所在目录，再退回 `cwd`
- 没有 `pgrep` 时退回 `ps -eo pid=,args=`，兼容精简系统
- 探测失败时打印试过的目录、以及是「找不到配置」「没有 node」还是「配置里没有证书」，不再一句笼统提示

## [1.0.2] - 2026-12-07

### 新增

- 安装脚本自动探测服务端 TLS 证书：从运行中的服务端 `appsettings.json` 读取 `Kestrel:Certificates:Default` 的 `Path` / `KeyPath` 并复用，不再需要手动查找
- 新增 `--config` 参数，指定服务端配置所在目录
- 新增 `scripts/read-server-cert.mjs`：解析 JSONC 配置（保留字符串里的 `//`），支持相对路径与 PFX 检测，附带单元测试

### 变更

- 文档简化：安装只需决定监听端口，上游与证书均可自动探测

## [1.0.1] - 2026-12-07

### 变更

- 端到端测试使用的自签证书改为运行时生成，仓库中不再包含任何私钥文件
- `selfsigned` 作为开发依赖引入，仅用于测试

## [1.0.0] - 2026-12-07

首个正式版本。

### 剪贴板

- 文本 / 图片 / 文件三种类型的实时展示与发送
- 超过 10240 字符的文本按服务端约定走附件通道，按需加载全文
- 一键复制到本机（文本、图片）、下载原文件、图片灯箱缩放

### 历史

- 分页查询、类型筛选、全文搜索（可含标题）、星标、标签、置顶
- 批量多选：批量删除、批量打标签
- 把任意历史条目设为当前剪贴板（走服务端 Hash 复用，不重复上传）
- 详情面板：创建时间、最后访问、大小、版本、Hash

### 体验

- 命令面板（⌘K）：搜历史直接设为当前剪贴板，或执行刷新 / 设置 / 主题 / 补发
- 快捷键：`/` 聚焦搜索、`R` 刷新、`Esc` 关闭
- 深色 / 浅色 / 跟随系统，简体中文 / English
- PWA：可安装、离线外壳、`share_target` 预留
- 响应式：桌面双栏，移动端上下堆叠

### 可靠性

- SSE 推送优先，不可用时自动降级为轮询（页面隐藏时暂停）
- 离线队列：IndexedDB 暂存，恢复网络自动补发
- 错误按 401 / 403 / 404 / 409 / 422 / 5xx / 网络 / 超时分类提示
- 服务端能力探测：无历史接口的旧版本自动隐藏历史区

### 部署

- `deploy/bootstrap.sh`：从 GitHub 一键安装，优先使用 Release 预构建产物
- `deploy/install.sh`：`static` / `bff` 两种模式，支持 nginx、无代理（CDN 回源）、自带 TLS
- 提供 nginx / Caddy / systemd / docker compose 模板
- `scripts/doctor.mjs`：服务端体检、网页端链路体检、本机上游探测
- 运行期配置 `config.json`：域名与上游不进代码，换服务器 / 换域名只改环境变量

### 兼容

- SyncClipboard.Server 3.x（含历史接口）完整功能；更早版本自动降级
- 支持子路径部署（`BASE_PATH`）与任意域名、任意 CDN
- HTTP（非安全上下文）可用：内置纯 JS SHA-256 与 `execCommand` 文本复制兜底

### 测试

- 61 个单元测试 + 31 条真实浏览器端到端断言
- CI：typecheck、单测、构建、端到端全流程
