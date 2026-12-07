# 安装（最短路径）

你只需要决定 **1 个值**：网页端的监听端口（必须等于 CDN 回源规则里配的那个）。

**上游地址自动探测**——安装脚本会试本机 5032 / 5033 / 8080，优先用 http 那个。
**证书自动探测**——从正在运行的服务端进程的 `appsettings.json` 里读 `Kestrel:Certificates:Default` 的 `Path` / `KeyPath`，读到就直接复用。

> `8080` 只是 `--listen-port` 的**默认值**，与 CDN 回源规则无关。回源端口是多少，`--listen-port` 就写多少。
> 探测列表里的 `8080` 是另一回事——那是在猜服务端可能监听在哪，探不到就跳过，不会成为对外端口。

---

## 情况 A：服务端和网页端在同一台机器

```bash
curl -fsSL https://raw.githubusercontent.com/puz102/syncclipboard-web/main/deploy/bootstrap.sh | sudo bash -s -- \
  --proxy none --mode bff --listen-port 5034
```

证书会自动从服务端配置里读出来，日志里会打印 `探测到证书：…`。探测失败（服务端没开 HTTPS、没装 node、配置文件不在默认位置）时，再显式指定：

```bash
  --config /服务端工作目录 \
  # 或
  --tls-cert /证书路径 --tls-key /私钥路径
```

装完看一眼状态：

```bash
sudo systemctl status syncclipboard-web --no-pager
```

终端会打印一个随机网页密码，浏览器打开 `https://你的网页域名` 用它登录（和服务端账号解耦）。

## 情况 B：服务端在另一台机器

多加一个 `--upstream`：

```bash
curl -fsSL https://raw.githubusercontent.com/puz102/syncclipboard-web/main/deploy/bootstrap.sh | sudo bash -s -- \
  --proxy none --mode bff --listen-port 5034 \
  --upstream http://服务端IP:5033
```

跨机器时证书不在本机，需要把服务端那两个文件拷过来再用 `--tls-cert/--tls-key` 指过去，或者让那一层 TLS 由别的组件终结。

## 情况 C：先在本机试，不上 HTTPS

```bash
sudo ./deploy/install.sh --proxy none --mode bff --listen-port 8080
# 打开 http://localhost:8080
```

HTTP 下复制图片和 PWA 会被浏览器禁用，其余功能正常（同步、文本复制都有兜底）。

---

## 装完验证

```bash
node scripts/doctor.mjs --client https://你的网页域名
```

逐项打勾：边缘、BFF、运行期配置、静态资源、上游代理。失败会直接说原因（521/526/502 分别对应什么）。

## 装错了怎么办

```bash
# 看日志
sudo journalctl -u syncclipboard-web -n 50 --no-pager

# 只改上游（最常见）
sudo sed -i 's|^UPSTREAM=.*|UPSTREAM=http://127.0.0.1:5032|' /etc/syncclipboard-web/env
sudo systemctl restart syncclipboard-web

# 卸载
sudo systemctl disable --now syncclipboard-web
sudo rm -f /etc/systemd/system/syncclipboard-web.service
sudo rm -rf /opt/syncclipboard-web /etc/syncclipboard-web
```

---

## 所有参数（想微调再看）

| 参数 | 默认 | 说明 |
|---|---|---|
| `--mode bff\|static` | `static` | `bff` 会跑一个 Node 进程（推荐，带 SSE 与凭据隔离） |
| `--proxy auto\|nginx\|none` | `auto` | `none` = 不装 nginx，交给 CDN 回源 |
| `--listen-port` | `8080` | BFF 监听端口。**必须**改成 Cloudflare 回源规则里的那个端口（你是 5034） |
| `--tls-cert` / `--tls-key` | 自动探测 | 给了就用 HTTPS 监听；不给则从服务端 `appsettings.json` 读 |
| `--config` | 空 | 服务端配置所在目录（自动探测失败时用） |
| `--upstream` | 自动探测 | 服务端地址 |
| `--upstream-ca` | 空 | 上游是 https 且私有 CA 时，给根证书 |
| `--web-user` / `--web-pass` | `admin` / 随机 | 浏览器登录用 |
| `--upstream-user` / `--upstream-pass` | 自动探测 | 服务端账号；不给就从服务端 `appsettings.json` 的 `AppSettings` 读 |
| `--domain` / `--email` | 空 | 只有 `--proxy nginx` 时用得到（自动签证书） |
| `--yes` | 关 | 跳过确认 |

---

## 端口是两条独立的链路（最容易混的地方）

```
浏览器 ──HTTPS──▶ Cloudflare ──回源──▶ 源站
                                     ├─ clip.example.com    → 5033  SyncClipboard 服务端（https）
                                     └─ webclip.example.com → 5034  BFF（https）──▶ 127.0.0.1:5032 服务端（http）
```

| 端口 | 由什么决定 | 改它要动什么 |
|---|---|---|
| 5033 | 服务端 `appsettings.json` 的 https 端点 | 服务端配置 + Cloudflare 回源规则 |
| 5034 | 你给网页域名配的 Cloudflare 回源规则 | `install.sh --listen-port` + Cloudflare 规则 |
| 5032 | 服务端 `appsettings.json` 的 http 端点 | 服务端配置；BFF 的 `UPSTREAM` 指向它 |

**5034 是「网页域名的回源口」，不是「服务端在哪」。** 两者互不影响：服务端换端口，网页端不用动；网页端换端口，服务端也不用动。

### 如果服务端只剩一个 https 端口（5033）

- 网页端**仍然是 5034**，回源规则不用改
- 只改 BFF 的上游：`--upstream https://127.0.0.1:5033`
- **根证书不用自己准备**：仓库内置了 Cloudflare 源服务器根证书（RSA + ECC 两套，`deploy/ca/`），上游是 https 且没给 `--upstream-ca` 时会自动用上
- 如果你用的是自签或别的私有 CA，再显式给 `--upstream-ca /path/to/root.pem`
- 连的是 IP（`127.0.0.1`）而证书 SAN 只写了域名时，会报 `ERR_TLS_CERT_ALTNAME_INVALID`；脚本会从证书里自动挑一个域名做 SNI，挑不出来时用 `--upstream-sni clip.example.com` 指定
- 代价：BFF → 服务端多一次 TLS 握手，但都在本机回环，影响可忽略

### 如果想把「网页 + API」合并到一个对外端口

让 BFF 占 5033，服务端退回 `127.0.0.1:5032` 只监听本机，两个域名都回源到 5033：

```bash
sudo ./deploy/install.sh --proxy none --mode bff \
  --listen-port 5033 --upstream http://127.0.0.1:5032 \
  --tls-cert /证书路径 --tls-key /私钥路径
```

这样对外只开一个端口，BFF 成为唯一入口（桌面客户端也走它）。代价是 BFF 挂了全站不可用，所以一般推荐上面那种两个端口分开。

---

## 证书是「复用」，不是重新申请

`--tls-cert` / `--tls-key` 就填服务端正在用的那两个文件（`appsettings.json` 里 `Kestrel:Certificates:Default` 的 `Path` 和 `KeyPath`）。install.sh 只做三件事：

1. 复制成 `/etc/syncclipboard-web/tls.crt` 与 `tls.key`（权限 640，属组取 `nobody` 的主组）
2. 把这两个路径写进 `/etc/syncclipboard-web/env`
3. 打印证书的 subject / issuer / 有效期 / SAN

**原文件不动**，服务端继续用自己那份；BFF 用副本。两个进程出示的是同一张证书，指纹完全一致，Cloudflare 的 Full (strict) 对两边都校验通过。

装的时候建议带上期望域名，脚本会直接告诉你会不会 526：

```bash
sudo ./deploy/install.sh --proxy none --mode bff --listen-port 5034 \
  --tls-cert /证书路径 --tls-key /私钥路径 \
  --expect-host webclip.example.com
```

输出会是这样：

```
[web] BFF 使用的证书：
    subject=CN=example.com
    issuer=C=US, O="Cloudflare, Inc.", CN=Cloudflare Origin SSL Certificate Authority
    notBefore=..., notAfter=...
    X509v3 Subject Alternative Name:
        DNS:example.com, DNS:*.example.com
[web] 证书通过通配符 *.example.com 覆盖 webclip.example.com，回源不会 526
```

### 换证书的时候

```bash
# 方式一：只换 BFF 那份（服务端不动）
sudo install -m 640 -o nobody -g "$(id -gn nobody)" 新证书 /etc/syncclipboard-web/tls.crt
sudo install -m 640 -o nobody -g "$(id -gn nobody)" 新私钥 /etc/syncclipboard-web/tls.key
sudo systemctl restart syncclipboard-web

# 方式二：直接重跑 install.sh（幂等；env 里已有的密钥和密码会保留）
```

### 确认两边是同一张

```bash
sudo openssl x509 -in /etc/syncclipboard-web/tls.crt -noout -fingerprint -sha256
sudo openssl s_client -connect 127.0.0.1:5034 -servername webclip.example.com </dev/null 2>/dev/null \
  | openssl x509 -noout -fingerprint -sha256
```

两个指纹相同即一致。

---

## GitHub 连不上（国内网络）

典型报错：`curl: (35) OpenSSL SSL_connect: Connection reset by peer`。三条路，按顺手程度排：

**1. 用 jsDelivr 取脚本**（jsDelivr 在国内通常可直连，脚本内部还会自动回退镜像下载源码与产物）：

```bash
curl -fsSL https://cdn.jsdelivr.net/gh/puz102/syncclipboard-web@v1.0.4/deploy/bootstrap.sh -o /tmp/bootstrap.sh
sudo bash /tmp/bootstrap.sh --ref v1.0.4 --proxy none --mode bff --listen-port 5034
```

**2. 指定自己的加速前缀**：

```bash
sudo bash /tmp/bootstrap.sh --ref v1.0.4 --mirror https://ghproxy.net/ --proxy none --mode bff --listen-port 5034
```

内置会依次尝试 `ghproxy.net`、`ghfast.top`、`gh-proxy.com`；`--mirror none` 表示只走直连。

**3. 有代理就直接走代理**：

```bash
export https_proxy=http://127.0.0.1:7890 http_proxy=http://127.0.0.1:7890
curl -fsSL https://raw.githubusercontent.com/puz102/syncclipboard-web/main/deploy/bootstrap.sh | sudo -E bash -s -- --ref v1.0.4 --proxy none --mode bff --listen-port 5034
```

注意 `sudo -E` 才会把代理变量传进去。

实在都不通的话，把仓库打包拷到服务器（`scp` 一份工作目录即可），直接跑 `sudo ./deploy/install.sh --proxy none --mode bff --listen-port 5034`，完全不依赖网络。
