#!/usr/bin/env bash
# SyncClipboard Web — 一键部署到「服务端已经跑着 SyncClipboard」的 Linux 机器
#
# 两种模式：
#   static  只装静态文件 + nginx 反代（不需要 Node，最轻）
#   bff     额外跑一个 Node BFF（浏览器不接触服务端密码，带 SSE 实时推送）
#
# 用法（在仓库根目录、已 npm run build 之后）：
#   sudo ./deploy/install.sh --domain clip.example.com --upstream http://127.0.0.1:5033
#   sudo ./deploy/install.sh --domain clip.example.com --mode bff --email you@example.com
#   sudo ./deploy/install.sh --proxy none --mode bff        # HTTPS 由 CDN/源站规则终结时
#   sudo ./deploy/install.sh --proxy none --mode bff --listen-port 443 \
#        --tls-cert /etc/syncclipboard-web/origin.pem --tls-key /etc/syncclipboard-web/origin.key
#
# 只写配置、不动服务端；已有的 nginx 站点配置会先备份。

set -euo pipefail

DOMAIN=""
# 留空 = 自动探测本机服务端（探测顺序 5032 → 5033 → 5034 → 8080，优先 http）
UPSTREAM=""
MODE="static"
PROXY="auto"
TARGET_DIR="/var/www/syncclipboard-web"
BFF_DIR="/opt/syncclipboard-web"
BFF_PORT="8080"
TLS_CERT=""
TLS_KEY=""
CONFIG_DIR=""
UPSTREAM_CA=""
UPSTREAM_CA_AUTO=0
UPSTREAM_SERVERNAME=""
UPSTREAM_USER_OPT=""
UPSTREAM_PASS_OPT=""
DETECTED_UPSTREAM_USER=""
DETECTED_UPSTREAM_PASS=""
WEB_USER_OPT=""
WEB_PASS_OPT=""
EXPECT_HOST=""
EMAIL=""
NO_TLS=0
ASSUME_YES=0
SITE_NAME="syncclipboard-web"

usage() {
  sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain)     DOMAIN="$2"; shift 2 ;;
    --upstream)   UPSTREAM="$2"; shift 2 ;;
    --mode)       MODE="$2"; shift 2 ;;
    --proxy)      PROXY="$2"; shift 2 ;;
    --dir)        TARGET_DIR="$2"; shift 2 ;;
    --bff-port)   BFF_PORT="$2"; shift 2 ;;
    --listen-port) BFF_PORT="$2"; shift 2 ;;
    --config)     CONFIG_DIR="$2"; shift 2 ;;
    --tls-cert)   TLS_CERT="$2"; shift 2 ;;
    --tls-key)    TLS_KEY="$2"; shift 2 ;;
    --upstream-ca) UPSTREAM_CA="$2"; shift 2 ;;
    --upstream-sni) UPSTREAM_SERVERNAME="$2"; shift 2 ;;
    --upstream-user) UPSTREAM_USER_OPT="$2"; shift 2 ;;
    --upstream-pass) UPSTREAM_PASS_OPT="$2"; shift 2 ;;
    --expect-host) EXPECT_HOST="$2"; shift 2 ;;
    --web-user)   WEB_USER_OPT="$2"; shift 2 ;;
    --web-pass)   WEB_PASS_OPT="$2"; shift 2 ;;
    --email)      EMAIL="$2"; shift 2 ;;
    --no-tls)     NO_TLS=1; shift ;;
    --yes)        ASSUME_YES=1; shift ;;
    -h|--help)    usage; exit 0 ;;
    *) echo "未知参数：$1（--help 查看用法）" >&2; exit 2 ;;
  esac
done

log()  { printf '\033[1;34m[web]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[warn]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[fail]\033[0m %s\n' "$*" >&2; exit 1; }

SELF_DIR="$(dirname "$0")"
pushd "$SELF_DIR" >/dev/null
SCRIPT_DIR="$(pwd)"
popd >/dev/null
pushd "$SCRIPT_DIR/.." >/dev/null
REPO_DIR="$(pwd)"
popd >/dev/null

[ "$(id -u)" -eq 0 ] || die "请用 root 运行（sudo ./deploy/install.sh ...）"
if [ "$MODE" != "static" ] && [ "$MODE" != "bff" ]; then
  die "--mode 只能是 static 或 bff"
fi
if [ "$PROXY" != "auto" ] && [ "$PROXY" != "nginx" ] && [ "$PROXY" != "none" ]; then
  die "--proxy 只能是 auto / nginx / none"
fi
# 没有反向代理时只能跑 BFF（静态文件需要有人托管）
if [ "$PROXY" = "none" ] && [ "$MODE" != "bff" ]; then
  die "没有反向代理时只能用 --mode bff（静态模式需要 nginx 或其它 Web 服务器）"
fi
if [ "$PROXY" != "none" ] && [ -z "$DOMAIN" ]; then
  die "缺少 --domain；如果你的 HTTPS 由 CDN/源站规则终结，请用 --proxy none --mode bff"
fi
if [ -n "$UPSTREAM_CA" ]; then
  [ -r "$UPSTREAM_CA" ] || die "读不到上游 CA：$UPSTREAM_CA"
fi

# ── 上游地址：没给就自动探测，省掉一个必填参数 ─────────────────
# 探测某端口上是不是 SyncClipboard 服务端：
# 200 必须带 version 字样（避免被随便一个 Web 服务骗到），401 视为需要鉴权的服务端
probe_upstream() {
  local port="$1"
  local resp code
  resp="$(curl -s -m 2 -w '\n%{http_code}' "http://127.0.0.1:$port/api/version" 2>/dev/null || true)"
  code="$(printf '%s' "$resp" | tail -n1)"
  if [ "$code" = "200" ] && printf '%s' "$resp" | grep -qi 'version'; then
    echo "http://127.0.0.1:$port"
    return 0
  fi
  if [ "$code" = "401" ]; then
    echo "http://127.0.0.1:$port"
    return 0
  fi
  resp="$(curl -sk -m 2 -w '\n%{http_code}' "https://127.0.0.1:$port/api/version" 2>/dev/null || true)"
  code="$(printf '%s' "$resp" | tail -n1)"
  if [ "$code" = "200" ] && printf '%s' "$resp" | grep -qi 'version'; then
    echo "https://127.0.0.1:$port"
    return 0
  fi
  if [ "$code" = "401" ]; then
    echo "https://127.0.0.1:$port"
    return 0
  fi
  return 1
}

if [ -z "$UPSTREAM" ]; then
  command -v curl >/dev/null 2>&1 || die "自动探测需要 curl，或显式指定 --upstream http://127.0.0.1:端口"
  log "未指定 --upstream，自动探测本机 SyncClipboard 服务端…"
  # 官方默认是 http://*:5033（https 端点默认注释掉），所以 5033 优先；
  # 5032 只是有些人自己加的 http 端点，排在后面。不探测 BFF 自己的监听端口，避免回环。
  for candidate in 5033 5032 8080; do
    if [ "$candidate" = "$BFF_PORT" ]; then
      continue
    fi
    detected="$(probe_upstream "$candidate" || true)"
    if [ -n "$detected" ]; then
      UPSTREAM="$detected"
      log "探测到：$UPSTREAM"
      break
    fi
  done
  [ -n "$UPSTREAM" ] || die "没探测到服务端。请显式指定：--upstream http://127.0.0.1:端口"
fi

# 防回环：重装时上一版 BFF 可能还占着监听端口，别把它当上游
UPSTREAM_PORT="$(printf '%s' "$UPSTREAM" | sed -e 's|.*://||' -e 's|/.*||' -e 's|.*:||')"
if [ "$MODE" = "bff" ] && [ "$UPSTREAM_PORT" = "$BFF_PORT" ]; then
  die "上游端口与 BFF 监听端口相同（$BFF_PORT），会形成回环。请显式指定 --upstream http://127.0.0.1:5032"
fi

case "$UPSTREAM" in
  https://*)
    if [ -z "$UPSTREAM_CA" ]; then
      if [ -f "$REPO_DIR/deploy/ca/cloudflare-origin-rsa.pem" ]; then
        UPSTREAM_CA_AUTO=1
        log "上游是 https，未指定 --upstream-ca，将使用内置的 Cloudflare 源服务器根证书"
      else
        warn "上游是 https，且可能是私有 CA（源服务器证书/自签）。"
        warn "不给 --upstream-ca <根证书> 的话，BFF 连上游会 502。"
      fi
    fi
    ;;
  *)
    if [ -n "$UPSTREAM_CA" ]; then
      die "--upstream-ca 只在上游是 https:// 时有意义（当前 $UPSTREAM）"
    fi
    ;;
esac

# ── 证书：没给就尝试从服务端配置里读（省掉手动找路径）──────────
detect_server_cert() {
  local pid cmdline cand config parsed cert key
  local candidates=""
  config=""

  for cand in "$CONFIG_DIR" . /app/data /etc/syncclipboard /opt/syncclipboard; do
    if [ -n "$cand" ]; then
      candidates="$candidates $cand"
    fi
  done

  # 找到服务端进程：先 pgrep，没有就退回 ps
  pid=""
  if command -v pgrep >/dev/null 2>&1; then
    pid="$(pgrep -f "SyncClipboard[.]Server" 2>/dev/null | head -n1 || true)"
  fi
  if [ -z "$pid" ] && command -v ps >/dev/null 2>&1; then
    pid="$(ps -eo pid=,args= 2>/dev/null | grep "SyncClipboard[.]Server" | grep -v grep | awk '{print $1}' | head -n1 || true)"
  fi

  # 从进程命令行里挖出 contentRoot、dll 所在目录、工作目录，全部作为候选
  if [ -n "$pid" ] && [ -r "/proc/$pid/cmdline" ]; then
    cmdline="$(tr '\0' '\n' < "/proc/$pid/cmdline" 2>/dev/null || true)"
    cand="$(printf '%s\n' "$cmdline" | awk '/^--contentRoot$/{getline; print; exit}')"
    if [ -n "$cand" ]; then
      candidates="$candidates $cand"
    fi
    cand="$(printf '%s\n' "$cmdline" | sed -n 's/^--contentRoot=//p' | head -n1)"
    if [ -n "$cand" ]; then
      candidates="$candidates $cand"
    fi
    cand="$(printf '%s\n' "$cmdline" | grep -m1 "SyncClipboard.Server.dll" || true)"
    if [ -n "$cand" ]; then
      candidates="$candidates $(dirname "$cand")"
    fi
    cand="$(readlink "/proc/$pid/cwd" 2>/dev/null || true)"
    if [ -n "$cand" ]; then
      candidates="$candidates $cand"
    fi
  fi

  for cand in $candidates; do
    if [ -f "$cand/appsettings.json" ]; then
      config="$cand/appsettings.json"
      break
    fi
  done

  if [ -z "$config" ]; then
    warn "没找到 appsettings.json，试过这些目录：$candidates"
    return 1
  fi
  if ! command -v node >/dev/null 2>&1; then
    warn "找到了 $config，但没有 node，无法解析证书路径"
    return 1
  fi

  local errfile
  errfile="$(mktemp)"
  parsed="$(node "$REPO_DIR/scripts/read-server-cert.mjs" "$config" 2>"$errfile" || true)"
  if [ -z "$parsed" ]; then
    warn "解析 $config 失败："
    if [ -s "$errfile" ]; then
      while IFS= read -r line; do
        warn "  $line"
      done < "$errfile"
    fi
    rm -f "$errfile"
    return 1
  fi
  rm -f "$errfile"

  cert="$(printf '%s\n' "$parsed" | sed -n '1p')"
  key="$(printf '%s\n' "$parsed" | sed -n '2p')"
  if [ -z "$cert" ] || [ -z "$key" ] || [ ! -f "$cert" ] || [ ! -f "$key" ]; then
    warn "配置里写了证书，但文件读不到：$cert / $key"
    return 1
  fi

  TLS_CERT="$cert"
  TLS_KEY="$key"
  DETECTED_UPSTREAM_USER="$(printf '%s\n' "$parsed" | sed -n '3p')"
  DETECTED_UPSTREAM_PASS="$(printf '%s\n' "$parsed" | sed -n '4p')"
  log "使用的配置文件：$config"
  return 0
}

if [ -z "$TLS_CERT" ] && [ "$MODE" = "bff" ]; then
  log "未指定 --tls-cert，尝试从服务端 appsettings.json 自动探测…"
  if detect_server_cert; then
    log "探测到证书：$TLS_CERT"
    log "探测到私钥：$TLS_KEY"
  else
    warn "没探测到证书（服务端可能没开 HTTPS，或未安装 node）。"
    warn "需要 HTTPS 时请显式指定 --tls-cert/--tls-key，见 docs/INSTALL.md。"
  fi
fi

if [ -n "$TLS_CERT" ] || [ -n "$TLS_KEY" ]; then
  if [ -z "$TLS_CERT" ] || [ -z "$TLS_KEY" ]; then
    die "--tls-cert 与 --tls-key 必须同时提供"
  fi
  [ -r "$TLS_CERT" ] || die "读不到证书：$TLS_CERT"
  [ -r "$TLS_KEY" ] || die "读不到私钥：$TLS_KEY"
fi

if [ "$MODE" = "bff" ] && [ -z "$TLS_CERT" ]; then
  warn "没有证书，BFF 将以 http 监听 $BFF_PORT。"
  warn "Cloudflare 是 Full (strict) 时回源会 526：补 --tls-cert/--tls-key，或把 SSL 模式改成 Flexible。"
fi

# 上游是 https 但连的是回环 IP：证书 SAN 一般只写域名、不含 IP，
# 直接连会 ERR_TLS_CERT_ALTNAME_INVALID，需要指定 SNI 与校验名
if [ "$MODE" = "bff" ] && [ -z "$UPSTREAM_SERVERNAME" ]; then
  case "$UPSTREAM" in
    https://*)
      up_host="$(printf '%s' "$UPSTREAM" | sed -e 's|.*://||' -e 's|/.*||' -e 's|:.*||')"
      if [ "$up_host" = "127.0.0.1" ] || [ "$up_host" = "localhost" ] || [ "$up_host" = "::1" ]; then
        : # 回环：BFF 会跳过主机名校验，证书链仍由 CA 校验
      elif [ -n "$TLS_CERT" ] && command -v openssl >/dev/null 2>&1; then
        sni="$(openssl x509 -in "$TLS_CERT" -noout -ext subjectAltName 2>/dev/null | grep -o 'DNS:[^,]*' | sed 's/^DNS://' | grep -v '^\*' | head -n1)"
        if [ -n "$sni" ]; then
          UPSTREAM_SERVERNAME="$sni"
          log "上游是 https，用证书里的 $sni 作为 SNI 与校验名"
        else
          warn "上游是 https 且连的是 IP，证书里没有可直接使用的域名。"
          warn "请补 --upstream-sni <你的域名>（例如 clip.example.com），否则会报证书名不匹配。"
        fi
      else
        warn "上游是 https 且连的是 IP，可能需要 --upstream-sni <你的域名>，否则会报证书名不匹配。"
      fi
      ;;
  esac
fi

DIST_DIR="$REPO_DIR/dist"
[ -f "$DIST_DIR/index.html" ] || die "找不到 $DIST_DIR/index.html，先在仓库根目录执行 npm run build"

if command -v apt-get >/dev/null 2>&1; then
  PKG="apt"
elif command -v dnf >/dev/null 2>&1; then
  PKG="dnf"
else
  PKG="unknown"
fi

backup_conf() {
  local conf="$1"
  if [ -f "$conf" ]; then
    local stamp
    stamp="$(date +%s)"
    cp "$conf" "$conf.bak.$stamp"
    warn "已备份原配置：$conf.bak.$stamp"
  fi
}

ensure_nginx() {
  if command -v nginx >/dev/null 2>&1; then
    log "nginx 已安装：$(nginx -v 2>&1)"
    return
  fi
  log "安装 nginx ..."
  if [ "$PKG" = "apt" ]; then
    apt-get update -qq
    apt-get install -y -qq nginx
  elif [ "$PKG" = "dnf" ]; then
    dnf install -y -q nginx
    systemctl enable --now nginx
  else
    die "未识别的包管理器，请手动安装 nginx"
  fi
}

reload_nginx() {
  nginx -t || die "nginx -t 失败，检查 /etc/nginx/conf.d/$SITE_NAME.conf"
  systemctl reload nginx || service nginx reload
}

install_static() {
  log "部署静态文件到 $TARGET_DIR"
  mkdir -p "$TARGET_DIR"
  cp -r "$DIST_DIR/." "$TARGET_DIR/"
  chmod -R a+rX "$TARGET_DIR"

  local conf="/etc/nginx/conf.d/$SITE_NAME.conf"
  backup_conf "$conf"

  sed -e "s|__DOMAIN__|$DOMAIN|g" \
      -e "s|__UPSTREAM__|$UPSTREAM|g" \
      -e "s|__ROOT__|$TARGET_DIR|g" \
      "$SCRIPT_DIR/nginx-static.conf.template" > "$conf"

  reload_nginx
  log "静态站点已就绪：$TARGET_DIR → $conf"
}

install_bff() {
  command -v node >/dev/null 2>&1 || die "BFF 模式需要 Node.js 20 以上：https://nodejs.org"
  local node_major
  node_major="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [ "$node_major" -lt 20 ]; then
    die "Node.js 版本过低（当前 $(node -v)），需要 20 以上"
  fi

  log "部署 BFF 到 $BFF_DIR"
  mkdir -p "$BFF_DIR/dist" "$BFF_DIR/bff" /etc/syncclipboard-web
  cp -r "$DIST_DIR/." "$BFF_DIR/dist/"
  cp -r "$REPO_DIR/bff/." "$BFF_DIR/bff/"
  cp "$REPO_DIR/package.json" "$BFF_DIR/package.json"
  local svc_group
  svc_group="$(id -gn nobody 2>/dev/null || echo nogroup)"
  chown -R nobody:"$svc_group" "$BFF_DIR" 2>/dev/null || true

  local upstream_user upstream_pass
  upstream_user="$UPSTREAM_USER_OPT"
  upstream_pass="$UPSTREAM_PASS_OPT"
  if [ -z "$upstream_user" ]; then
    upstream_user="$DETECTED_UPSTREAM_USER"
  fi
  if [ -z "$upstream_pass" ]; then
    upstream_pass="$DETECTED_UPSTREAM_PASS"
  fi

  local envfile="/etc/syncclipboard-web/env"
  local secret webpass old_user old_pass old_secret
  old_user=""
  old_pass=""
  old_secret=""
  if [ -f "$envfile" ]; then
    old_user="$(sed -n 's/^WEB_USER=//p' "$envfile" | head -n1)"
    old_pass="$(sed -n 's/^WEB_PASS=//p' "$envfile" | head -n1)"
    old_secret="$(sed -n 's/^SESSION_SECRET=//p' "$envfile" | head -n1)"
    warn "$envfile 已存在：保留网页账号与会话密钥，上游/证书等按本次参数重建"
  fi
  {
    secret="$old_secret"
    if [ -z "$secret" ]; then
      secret="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    fi
    webpass="$old_pass"
    if [ -z "$webpass" ]; then
      webpass="$(head -c 12 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')"
    fi
    webuser="$old_user"
    if [ -n "$WEB_USER_OPT" ]; then
      webuser="$WEB_USER_OPT"
    fi
    if [ -z "$webuser" ]; then
      webuser="admin"
    fi
    if [ -n "$WEB_PASS_OPT" ]; then
      webpass="$WEB_PASS_OPT"
    fi
    {
      echo "# 浏览器登录用（不是 SyncClipboard 服务端账号）"
      echo "WEB_USER=$webuser"
      echo "WEB_PASS=$webpass"
      echo "# 必须保密：会话 cookie 的签名密钥"
      echo "SESSION_SECRET=$secret"
      echo "# BFF 注入给服务端的凭据"
      echo "UPSTREAM=$UPSTREAM"
      echo "UPSTREAM_USER=$upstream_user"
      echo "UPSTREAM_PASS=$upstream_pass"
      if [ -n "$UPSTREAM_SERVERNAME" ]; then
        echo "UPSTREAM_SERVERNAME=$UPSTREAM_SERVERNAME"
      fi
      if [ -n "$UPSTREAM_CA" ]; then
        # 上游用私有 CA（源服务器证书/自签）时，把 CA 一起放好，别关 TLS 校验
        install -m 644 -o root -g root "$UPSTREAM_CA" /etc/syncclipboard-web/upstream-ca.pem
        echo "UPSTREAM_CA=/etc/syncclipboard-web/upstream-ca.pem"
      elif [ "$UPSTREAM_CA_AUTO" = "1" ]; then
        # 内置的 Cloudflare 源服务器根证书（RSA + ECC 两套都放，叶子是哪套都能验）
        cat "$REPO_DIR/deploy/ca/cloudflare-origin-rsa.pem" "$REPO_DIR/deploy/ca/cloudflare-origin-ecc.pem" > /etc/syncclipboard-web/upstream-ca.pem
        # 服务端用的是自签证书时，它自己就是信任锚，一并放进去
        if [ -n "$TLS_CERT" ] && [ -f "$TLS_CERT" ]; then
          cat "$TLS_CERT" >> /etc/syncclipboard-web/upstream-ca.pem
        fi
        chmod 644 /etc/syncclipboard-web/upstream-ca.pem
        echo "UPSTREAM_CA=/etc/syncclipboard-web/upstream-ca.pem"
      fi
      echo "POLL_MS=3000"
      echo "# 前面有 HTTPS 反代时保持 true"
      echo "COOKIE_SECURE=true"
      if [ -n "$TLS_CERT" ]; then
        # 服务以 nobody 运行，证书必须让它读得到：640 + 同组读
        install -m 640 -o nobody -g "$svc_group" "$TLS_CERT" /etc/syncclipboard-web/tls.crt
        install -m 640 -o nobody -g "$svc_group" "$TLS_KEY" /etc/syncclipboard-web/tls.key
        echo "# 本进程直接终结 TLS（Cloudflare Full strict + Origin CA）"
        echo "TLS_CERT=/etc/syncclipboard-web/tls.crt"
        echo "TLS_KEY=/etc/syncclipboard-web/tls.key"
      fi
    } > "$envfile"
    chmod 600 "$envfile"
    log "已生成 $envfile"
    log "网页登录密码：$webpass"
    if [ "$upstream_user" = "your_username" ] || [ "$upstream_pass" = "your_password" ]; then
      warn "服务端配置里还是占位账号 your_username / your_password，登录会 401。"
      warn "先改服务端 appsettings.json 的 AppSettings，再重跑安装；或用 --upstream-user/--upstream-pass 指定"
    elif [ -n "$upstream_user" ]; then
      log "已注入服务端账号：$upstream_user"
    else
      warn "没拿到服务端账号，请编辑 $envfile 填入 UPSTREAM_USER / UPSTREAM_PASS"
    fi
  }

  sed -e "s|__BFF_DIR__|$BFF_DIR|g" \
      -e "s|__BFF_PORT__|$BFF_PORT|g" \
      "$SCRIPT_DIR/syncclipboard-web.service" > /etc/systemd/system/syncclipboard-web.service

  # 证书是「复用」：从服务端正在用的文件复制一份，服务端用原文件、BFF 用副本，指纹一致
  if [ -n "$TLS_CERT" ] && command -v openssl >/dev/null 2>&1; then
    log "BFF 使用的证书："
    openssl x509 -in /etc/syncclipboard-web/tls.crt -noout -subject -issuer -dates 2>/dev/null | sed 's/^/    /'
    san_text="$(openssl x509 -in /etc/syncclipboard-web/tls.crt -noout -ext subjectAltName 2>/dev/null || true)"
    printf '%s\n' "$san_text" | sed 's/^/    /'
    if [ -n "$EXPECT_HOST" ]; then
      rest="$(printf '%s' "$EXPECT_HOST" | sed 's/^[^.]*\.//')"
      if printf '%s' "$san_text" | grep -q "$EXPECT_HOST"; then
        log "证书包含 $EXPECT_HOST，回源不会 526"
      elif printf '%s' "$san_text" | grep -q "\*.$rest"; then
        log "证书通过通配符 *.$rest 覆盖 $EXPECT_HOST，回源不会 526"
      else
        warn "证书 SAN 里没有 $EXPECT_HOST，Cloudflare 回源会 526；需要重签一张包含它的证书。"
      fi
    fi
  fi

  systemctl daemon-reload
  systemctl enable syncclipboard-web >/dev/null 2>&1 || true
  # 必须 restart：服务已在运行时 enable --now 不会重启，升级会静默不生效
  systemctl restart syncclipboard-web
  log "服务已（重新）启动"
  sleep 1
  systemctl is-active --quiet syncclipboard-web || die "BFF 启动失败：journalctl -u syncclipboard-web -n 50"

  if [ "$PROXY" = "none" ]; then
    log "BFF 已就绪：0.0.0.0:$BFF_PORT（无反向代理，由 CDN 直接回源）"
    return
  fi

  local conf="/etc/nginx/conf.d/$SITE_NAME.conf"
  mkdir -p /etc/nginx/conf.d
  backup_conf "$conf"
  sed -e "s|__DOMAIN__|$DOMAIN|g" \
      -e "s|__BFF_PORT__|$BFF_PORT|g" \
      "$SCRIPT_DIR/nginx-bff.conf.template" > "$conf"

  reload_nginx
  log "BFF 已就绪：127.0.0.1:$BFF_PORT → $conf"
}

configure_tls() {
  if [ "$NO_TLS" -eq 1 ]; then
    warn "跳过 TLS（--no-tls）"
    return
  fi
  if command -v certbot >/dev/null 2>&1; then
    if [ -n "$EMAIL" ]; then
      log "申请证书：$DOMAIN"
      certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect || warn "certbot 失败，请手动配置证书"
    else
      warn "未提供 --email，跳过自动签发证书"
    fi
  else
    warn "未安装 certbot，跳过 TLS。可执行：apt-get install certbot python3-certbot-nginx"
  fi
}

if [ "$PROXY" = "auto" ]; then
  if command -v nginx >/dev/null 2>&1; then
    PROXY="nginx"
  else
    PROXY="none"
    warn "未检测到 nginx，按 --proxy none 处理（由你的 CDN / 源站规则对外提供服务）"
  fi
fi

if [ "$PROXY" = "nginx" ]; then
  ensure_nginx
fi

if [ "$ASSUME_YES" -eq 0 ]; then
  echo
  echo "  上游      : $UPSTREAM"
  echo "  模式      : $MODE"
  echo "  对外接入  : $PROXY"
  echo "  监听端口  : $BFF_PORT  （必须等于你 CDN 回源规则里的端口；默认值只是 8080）"
  if [ "$PROXY" = "nginx" ]; then
    echo "  域名      : $DOMAIN"
    echo "  静态目录  : $TARGET_DIR"
  fi
  if [ "$MODE" = "bff" ]; then
    if [ -n "$TLS_CERT" ]; then
      echo "  BFF       : 0.0.0.0:$BFF_PORT (https, cert=$TLS_CERT)"
    else
      echo "  BFF       : 0.0.0.0:$BFF_PORT (http)"
    fi
  fi
  echo
  printf "继续？[y/N] "
  read -r answer
  case "$answer" in
    y|Y|yes|YES) ;;
    *) echo "已取消"; exit 0 ;;
  esac
fi

if [ "$MODE" = "bff" ]; then
  install_bff
else
  install_static
fi

if [ "$PROXY" = "nginx" ]; then
  configure_tls
fi

echo
if [ "$PROXY" = "nginx" ]; then
  log "完成。打开 https://$DOMAIN 登录。"
  echo "  回滚：rm -f /etc/nginx/conf.d/$SITE_NAME.conf* && systemctl reload nginx"
else
  if [ -n "$TLS_CERT" ]; then
    log "完成。BFF 正在 https://0.0.0.0:$BFF_PORT 监听（证书：$TLS_CERT）。"
    echo "  Cloudflare 侧：SSL/TLS 模式设为 Full (strict)，回源端口 $BFF_PORT。"
  else
    log "完成。BFF 正在 0.0.0.0:$BFF_PORT 监听（http）。"
    echo "  下一步：在你的 CDN / 源站规则里，把对外域名的请求指向这台机器的 $BFF_PORT 端口。"
  fi
  echo "  HTTPS 由谁终结都可以（CDN 回源、Tunnel、Traefik、Caddy…），本服务不关心域名。"
  echo "  子路径部署（https://host/clip/）请在 /etc/syncclipboard-web/env 里加 BASE_PATH=/clip 后重启服务。"
  echo "  回滚：systemctl disable --now syncclipboard-web && rm -f /etc/systemd/system/syncclipboard-web.service"
fi
echo "  体检：node $REPO_DIR/scripts/doctor.mjs --upstream $UPSTREAM --user <服务端账号> --pass <密码>"
