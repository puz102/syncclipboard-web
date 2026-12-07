# 证书从哪来：四种 HTTPS 方案的证书获取路径

一句话：**证书永远属于「浏览器到谁」的那一段**，跟 SyncClipboard 服务端无关。服务端跑的是明文 HTTP，TLS 只发生在浏览器和「终结者」之间。所以选方案 = 选终结者 = 选证书从哪来。

| 方案 | 证书签发者 | 你要做什么 | 验证方式 | 续期 | 源站要证书吗 |
|---|---|---|---|---|---|
| CDN / 源站规则 | CDN 平台 | 域名托管过去，等自动签发 | 平台自动（DNS） | 平台自动 | 否（回源可 http） |
| Cloudflare Tunnel | Cloudflare 边缘 | 一条命令建隧道 | 平台自动 | 平台自动 | 否，完全不需要 |
| Tailscale Serve / Funnel | Let's Encrypt（Tailscale 代申请） | 控制台开 HTTPS，跑一条命令 | Tailscale 自动（DNS-01） | 自动 | 否 |
| Caddy | Let's Encrypt / ZeroSSL | 两行 Caddyfile | HTTP-01 或 TLS-ALPN-01 | 自动（到期前 30 天） | 不适用 |
| Traefik | Let's Encrypt | 配置 acme resolver | HTTP-01 或 DNS-01 | 自动 | 不适用 |
| nginx + certbot | Let's Encrypt | `certbot --nginx -d 域名` | HTTP-01（80）或 DNS-01 | systemd timer 自动 | 不适用 |
| mkcert / 内网 CA | 你自己的根 CA | 生成并分发根证书 | 无（自签） | 长期有效 | 不适用 |
| Caddy `tls internal` | Caddy 自建根 CA | 分发 root.crt | 无 | 自动 | 不适用 |

## 1. CDN / 源站规则

证书由 CDN 平台自动签发，你不需要下载任何文件：

- **Cloudflare**：Universal SSL 免费、自动签发（Let's Encrypt / Google Trust Services / Sectigo），覆盖 `example.com` 与 `*.example.com`（一级通配，`*.*.example.com` 不支持）。前提是域名 NS 已托管到 Cloudflare。要自定义证书得上 Advanced Certificate Manager。
- **腾讯云 / 阿里云 CDN**：免费 DV 证书（有效期已普遍缩到 90 天，注意续期），或上传自有证书。

回源这一段单独说，因为它是唯一可能踩坑的地方：

| 回源方式 | 源站证书 | 说明 |
|---|---|---|
| Flexible（仅 http） | 不需要 | 最省事，但 CDN→源站是明文，公网回源有风险 |
| Full | 需要，可自签 | CDN 校验不严格 |
| Full (strict) | 需要可信证书 | Cloudflare 提供 **Origin CA** 证书（15 年、只被 Cloudflare 信任），装到源站即可 |
| Tunnel | 不需要 | 隧道内已加密，源站不用开任何端口 |

源站只提供 http 时对应 Flexible 或 Full + 自签；源站已配证书则可直接用 Full (strict)。若 CDN 与源站之间经过公网，建议改用 Tunnel 或 Full (strict)。

## 2. 隧道

```bash
# Cloudflare Tunnel：源站零证书、零端口
cloudflared tunnel login                 # 浏览器里授权域名
cloudflared tunnel create syncclipboard
cloudflared tunnel route dns syncclipboard clip.example.com
cloudflared tunnel run --url http://127.0.0.1:8080 syncclipboard
```

证书由 Cloudflare 边缘提供（同 Universal SSL），你什么都不用装。

```bash
# Tailscale：给 ts.net 域名签一张浏览器原生信任的证书
# 先在 admin 控制台打开 HTTPS Certificates
tailscale serve https / http://127.0.0.1:8080
```

Tailscale 用 DNS-01 代你向 Let's Encrypt 申请 `machine.tailnet-name.ts.net` 的证书，浏览器天然信任——这是内网「可信 HTTPS」最省事的做法，不用给每台设备装根证书。

frp 只是端口映射，不提供证书；要么在 frps 上配证书，要么套一层上面任意方案。

## 3. 本机反代 + ACME

ACME 有三种验证方式，决定你需要什么条件：

| 验证 | 需要 | 能签通配符 | 适合 |
|---|---|---|---|
| HTTP-01 | 80 端口对外开放 + 域名解析到本机 | 否 | 有公网 IP |
| TLS-ALPN-01 | 443 端口对外开放 | 否 | 80 被占用 |
| DNS-01 | DNS 服务商 API token | 是 | 无公网 IP、内网、要通配符 |

```bash
# Caddy：自动 ACME，证书存在 /var/lib/caddy/.local/share/caddy
clip.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

```bash
# nginx + certbot（HTTP-01）
certbot --nginx -d clip.example.com --non-interactive --agree-tos -m you@example.com --redirect
# 证书文件：/etc/letsencrypt/live/clip.example.com/{fullchain.pem,privkey.pem}
# 续期：systemctl list-timers | grep certbot，或 certbot renew --dry-run 验证

# 没有 80 端口 / 要通配符：DNS-01
certbot certonly --dns-cloudflare --dns-cloudflare-credentials ~/.secrets/cf.ini -d clip.example.com -d "*.clip.example.com"
```

Let's Encrypt 证书有效期 90 天，所有工具都会自动续。Traefik 同理，只是把 ACME 配置写进静态配置、把 `tls.certresolver` 写到容器 label 上。

## 4. 自签 / 内网 CA

```bash
# mkcert：本地建根 CA 并装进系统信任库，再给内网 IP 签证书
mkcert -install
mkcert clip.lan 192.168.1.10 localhost 127.0.0.1
```

```bash
# Caddy 自建 CA（不依赖外网）
{
    local_certs
}
clip.lan {
    reverse_proxy 127.0.0.1:8080
}
# 根证书在 /var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt，分发到各客户端导入
```

自签的关键不是「签出来」，而是「客户端信任」：根证书没导入的设备会看到红色警告。绕过警告后多数浏览器仍把它当安全上下文，但不同版本行为不一致，别依赖这个——要么导入根证书，要么用 Tailscale。

## 一个只在 BFF 场景才会踩的坑

如果 `UPSTREAM` 填的是 https（BFF 到服务端之间也加密），而服务端用自签证书，Node 的 fetch 会直接拒绝。正确做法是把 CA 喂给它，而不是关校验：

```bash
# systemd 单元里加：
Environment=NODE_EXTRA_CA_CERTS=/etc/syncclipboard-web/origin-ca.pem

# 不要用这个（等于关闭全部 TLS 校验）：
# Environment=NODE_TLS_REJECT_UNAUTHORIZED=0
```

服务端如果也走 Cloudflare，直接装 Cloudflare Origin CA 的那张 15 年证书即可。
## 落到 Full (strict) + Origin CA 上

前提：Cloudflare 会用**严格校验**去连源站，所以源站必须在 Cloudflare 回源的端口上，用 **Origin CA 证书**完成 TLS 握手。证书从哪来：

1. Cloudflare Dashboard → SSL/TLS → **Origin Server** → Create Certificate（默认 15 年，RSA 2048 或 ECDSA P-256）。
2. 保存两个文件到源站，权限收紧：
   ```bash
   install -m 600 -o root -g root origin.pem /etc/syncclipboard-web/origin.pem
   install -m 600 -o root -g root origin.key /etc/syncclipboard-web/origin.key
   ```
3. 让源站用它们响应。三条路，按你现有环境选：

| 源站现状 | 做法 | 改动量 |
|---|---|---|
| 已有反代/面板占着 443（nginx、Caddy、宝塔等） | 加一段反代到 BFF 的 8080，证书仍由它持有 | 最小 |
| 只有 SyncClipboard 服务端占着 443 | 让 BFF 接管 443（自带 TLS），服务端退回 127.0.0.1:5033 | 中 |
| 不想动任何现有监听 | 换 Cloudflare Tunnel，源站零证书零端口 | 小，但要装 cloudflared |

让 BFF 自己终结 TLS 的命令（对应第二种）：

```bash
sudo ./deploy/install.sh --proxy none --mode bff \
  --listen-port 443 \
  --upstream http://127.0.0.1:5033 \
  --tls-cert /etc/syncclipboard-web/origin.pem \
  --tls-key  /etc/syncclipboard-web/origin.key
```

install.sh 会把 `TLS_CERT` / `TLS_KEY` 写进 `/etc/syncclipboard-web/env`，systemd 单元已经带 `CAP_NET_BIND_SERVICE`，所以非 root 用户也能绑 443。

4. Cloudflare 侧确认：SSL/TLS → Overview 选 **Full (strict)**；回源端口不是 443 时，用 **Origin Rules** 改写目的端口。

5. 验证（注意：Origin CA 证书只被 Cloudflare 信任，浏览器和 curl 都不认，所以要显式指定 CA）：

```bash
# 从源站本机验证 TLS 与健康检查
curl -sS --cacert /etc/syncclipboard-web/origin.pem \
     --resolve clip.example.com:443:127.0.0.1 \
     https://clip.example.com/healthz

# 看证书链与有效期
echo | openssl s_client -connect 127.0.0.1:443 -servername clip.example.com 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates
```

浏览器侧看到的永远是 Cloudflare 边缘的证书（Universal SSL），不是这张 Origin CA——这是正常的，别拿浏览器的锁标去判断源站证书。

6. 轮换：Origin CA 证书 15 年有效，不需要 ACME。要换证书时替换两个文件 + `systemctl restart syncclipboard-web` 即可，不重新构建、不改代码。

一个常见误解：Origin CA 证书**不能**用来让浏览器或其它客户端直连源站 IP —— 它的信任链只存在于 Cloudflare 内部。想让源站 IP 也能直连 HTTPS，得用 Let's Encrypt 或自签 + 导入根证书。

## 自检：确认当前的证书终结形态

在源站机器上跑这四条，基本能把形态钉死：

```bash
# 1) 谁在监听 443 / 8443 / 8080
sudo ss -lntp | grep -E ':(443|8443|8080)\b'

# 2) 源站自己出示的是什么证书（issuer 是 Cloudflare Origin 就说明用了 Origin CA）
echo | openssl s_client -connect 127.0.0.1:443 -servername clip.example.com 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates

# 3) 回源是否接受明文（能返回响应说明该 hostname 走的是 Flexible）
curl -sSI http://127.0.0.1:443/ -H 'Host: clip.example.com' | head -1

# 4) 边缘是否在转发（有 cf-ray 说明经过了 Cloudflare）
curl -sSI https://clip.example.com/ | grep -i 'cf-ray\|server'
```

| 观察结果 | 说明 |
|---|---|
| 第 2 条 issuer 是 `Cloudflare Origin SSL Certificate` | 源站用的是 Origin CA，配合 Full (strict) 成立 |
| 第 1 条进程是 `dotnet` / `SyncClipboard*` | 服务端自己终结 TLS（Kestrel 直接开 HTTPS） |
| 第 1 条进程是 `caddy` / `traefik` / `nginx` / 面板进程 | 由反代终结 TLS |
| 第 3 条返回 200 | 该 hostname 回源是明文（Flexible），与 Full (strict) 矛盾 |

## Full (strict) 下的一个硬约束

Cloudflare 的 SSL/TLS 模式默认是 **zone 级**（较新的 Configuration Rules 可以按 hostname 覆盖，但没必要为此加复杂度）。也就是说：只要你的 zone 是 Full (strict)，**这个域名下所有被代理的 hostname 回源都必须说 HTTPS**，包括网页客户端。

连带两条容易踩的：

1. **回源端口有白名单。** 代理流量只支持固定端口：HTTPS 是 `443 / 2053 / 2083 / 2087 / 2096 / 8443`，HTTP 是 `80 / 8080 / 8880 / 2052 / 2082 / 2086 / 2095`。所以 BFF 想用 TLS 回源，监听 `8443` 而不是 `8080`（8080 只在 http 回源时可用）。
2. **Origin CA 证书覆盖 `example.com` 与 `*.example.com`。** 新加 `web.example.com` 之类的子域不用重新签，同一张证书就够。

所以典型组合是：SyncClipboard 服务端继续占 443（或退到 127.0.0.1:5033），BFF 用同一张 Origin CA 证书监听 8443，Cloudflare 用 Origin Rules 把网页域名的回源端口改写成 8443。两边互不干扰，也不动现有服务。

## 证书路径从你自己的服务端配置里读（非 Docker 部署）

官方非 Docker 部署是 `dotnet SyncClipboard.Server.dll --contentRoot ./`，TLS 完全由 `appsettings.json` 的 Kestrel 段决定：

```jsonc
"Kestrel": {
  "Endpoints": {
    "http":  { "Url": "http://*:5032" },
    "https": { "Url": "https://*:5033" }
  },
  "Certificates": {
    "Default": {
      "Path": "/path/to/pem",        // 证书（PEM，可含链）
      "KeyPath": "/path/to/pem_key"  // 私钥（PEM）
    }
  }
}
```

三个要点：

1. **没有固定文件名。** 官方示例写的就是 `/path/to/pem` 和 `/path/to/pem_key`，具体叫什么由你部署时填的路径决定。别照抄别人文档里的 `origin.pem`。
2. **同时开 HTTP 和 HTTPS 必须是不同端口**（官方文档原文要求），所以 `5032` + `5033` 是标准做法。
3. Kestrel 的 PEM 配置是 `Path` + `KeyPath`；如果你用的是 PFX，则改成 `Path` + `Password`，BFF 那边需要先转成 PEM。

读出你自己配置里的真实路径：

```bash
# 1) 找到正在运行的服务端与它的 contentRoot
ps -o args= -C dotnet | grep SyncClipboard

# 2) 打印 Kestrel 里的证书路径（去掉 jsonc 注释后解析）
python3 - "/path/to/appsettings.json" <<'PY'
import json, re, sys
raw = open(sys.argv[1], encoding='utf-8').read()
raw = re.sub(r'(?m)^\s*//.*$', '', raw)
cfg = json.loads(raw)
d = cfg['Kestrel']['Certificates']['Default']
print('cert:', d.get('Path'))
print('key :', d.get('KeyPath') or ('PFX password 已配置' if d.get('Password') else '缺失'))
PY
```

PFX 转 PEM（Kestrel 用 PFX 时）：

```bash
openssl pkcs12 -in cert.pfx -clcerts -nokeys -out tls.crt
openssl pkcs12 -in cert.pfx -nocerts -nodes -out tls.key
```

拿到两个真实路径后，部署网页端时直接复用它们：

```bash
sudo ./deploy/install.sh --proxy none --mode bff \
  --listen-port 5034 --upstream http://127.0.0.1:5032 \
  --tls-cert "$(python3 -c "import json,re,sys;print(json.loads(re.sub(r'(?m)^\s*//.*$','',open(sys.argv[1]).read()))['Kestrel']['Certificates']['Default']['Path'])" /path/to/appsettings.json)" \
  --tls-key  "$(python3 -c "import json,re,sys;print(json.loads(re.sub(r'(?m)^\s*//.*$','',open(sys.argv[1]).read()))['Kestrel']['Certificates']['Default']['KeyPath'])" /path/to/appsettings.json)"
```

install.sh 会把它们复制成 `/etc/syncclipboard-web/tls.crt|key`（640，属组为 nobody 的主组），所以服务端继续用原文件、BFF 用副本，两边互不影响，轮换时替换即可。

## 关于「Origin CA」这个叫法

Cloudflare 后台的产品名是**源服务器证书（Origin Server Certificate）**，签发者 CN 是 `Cloudflare Origin SSL Certificate Authority`，所以社区简称 Origin CA。说的是一回事，但对不上号容易误以为要另找一张证书。

## 换端口 / 只留单端口怎么办

`--upstream` 不是编译进代码的东西，它只是写进 `/etc/syncclipboard-web/env` 的一行：

```bash
grep UPSTREAM /etc/syncclipboard-web/env
# UPSTREAM=http://127.0.0.1:5032
```

改端口就是改这一行，然后重启服务，**不用重新构建、不用改代码**：

```bash
sudo sed -i 's|^UPSTREAM=.*|UPSTREAM=http://127.0.0.1:5033|' /etc/syncclipboard-web/env
sudo systemctl restart syncclipboard-web
curl -s localhost:5034/healthz   # upstream 字段应变成新地址
```

### 三种单端口形态

| 你的服务端只剩 | 怎么填 | 说明 |
|---|---|---|
| 只有 https（例如只留 5033） | ```--upstream https://127.0.0.1:5033 --upstream-ca /path/to/cert.pem``` | 私有 CA（源服务器证书/自签）必须给 CA，BFF 用 `UPSTREAM_CA` 信任它 |
| 只有 http（任意端口） | ```--upstream http://127.0.0.1:PORT``` | 最省事，同机回环明文 |
| 服务端搬到别的机器 | ```--upstream http://10.0.0.5:5033``` | 只改地址，其余不动 |

`UPSTREAM_CA` 只影响 BFF → 上游这一段，跟浏览器看到的证书无关；`install.sh --upstream-ca` 会把它复制成 `/etc/syncclipboard-web/upstream-ca.pem`（644）。

### 不知道填什么就先探测

```bash
node scripts/doctor.mjs --discover --ports 5032,5033 --user <用户名> --pass <密码>
```

它会逐个端口试 http 与 https，认出哪个是 SyncClipboard 服务端、是公共 CA 还是私有 CA、需不需要认证，然后直接打印该填的 `--upstream` 组合。401 也算命中——说明服务端在，只是要认证。



### 关于 `--upstream-ca` 要哪张证书

要的是**签发你服务端那张证书的根**，不是 Kestrel 配置里那张叶子证书——叶子证书自己当 CA 用是验证不过的。

| 你服务端的证书 | 该给 `--upstream-ca` 的文件 |
|---|---|
| Cloudflare 源服务器证书（RSA） | https://developers.cloudflare.com/ssl/static/origin_ca_rsa_root.pem |
| Cloudflare 源服务器证书（ECC） | https://developers.cloudflare.com/ssl/static/origin_ca_ecc_root.pem |
| mkcert 签发 | `$(mkcert -CAROOT)/rootCA.pem` |
| 自签（自己做的 CA） | 你自己的 CA 证书 |
| Let's Encrypt / 公共 CA | 不需要，留空即可 |

```bash
# 下载 Cloudflare 源服务器证书的根（RSA 版）
curl -fsSL https://developers.cloudflare.com/ssl/static/origin_ca_rsa_root.pem -o /etc/syncclipboard-web/origin-ca-root.pem
```
