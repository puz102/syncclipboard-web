#!/usr/bin/env bash
# SyncClipboard Web — 一键安装（从 GitHub 拉取并部署）
#
# 用法（参数顺序：本脚本自己的参数在前，其余原样透传给 deploy/install.sh）：
#   curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/deploy/bootstrap.sh | sudo bash -s -- \
#     --repo <owner>/<repo> --proxy none --mode bff --listen-port 5034 \
#     --upstream http://127.0.0.1:5032 --tls-cert /path/cert.pem --tls-key /path/key.pem
#
# 本脚本自己的参数：
#   --repo owner/name   仓库（默认见 REPO_DEFAULT）
#   --ref  main|v1.2.3  分支或 tag；tag 会优先使用 Release 里的预构建 dist
#   --source            强制从源码构建（忽略预构建产物）
#   --keep              保留临时目录，便于排查
#
# 其余参数（--mode/--proxy/--domain/--upstream/--listen-port/--tls-cert/--tls-key/
# --web-user/--web-pass/--email/--yes ...）全部交给 deploy/install.sh。

set -euo pipefail

REPO_DEFAULT="puz102/syncclipboard-web"
REF_DEFAULT="main"

REPO="$REPO_DEFAULT"
REF="$REF_DEFAULT"
FORCE_SOURCE=0
KEEP=0

log()  { printf '\033[1;34m[boot]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[warn]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[fail]\033[0m %s\n' "$*" >&2; exit 1; }

# 只解析本脚本自己的参数；遇到第一个不属于这里的参数就停下，剩下的整体透传
while [ $# -gt 0 ]; do
  case "$1" in
    --repo)   REPO="$2"; shift 2 ;;
    --ref)    REF="$2"; shift 2 ;;
    --source) FORCE_SOURCE=1; shift ;;
    --keep)   KEEP=1; shift ;;
    -h|--help)
      sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) break ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "请用 root 运行：curl ... | sudo bash -s -- ..."

command -v curl >/dev/null 2>&1 || die "需要 curl（apt-get install -y curl）"
command -v tar  >/dev/null 2>&1 || die "需要 tar"

TMP_DIR="$(mktemp -d)"
cleanup() {
  if [ "$KEEP" -eq 1 ]; then
    warn "保留临时目录：$TMP_DIR"
  else
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

log "仓库 $REPO @ $REF"
SRC_TAR="$TMP_DIR/src.tar.gz"
if ! curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$SRC_TAR"; then
  die "下载源码失败：确认 --repo $REPO 与 --ref $REF 存在，且仓库是公开的"
fi

mkdir -p "$TMP_DIR/src"
tar -xzf "$SRC_TAR" -C "$TMP_DIR/src" --strip-components=1
cd "$TMP_DIR/src"
log "源码已解压到 $TMP_DIR/src"

# ── 优先使用 Release 里的预构建 dist（tag 发布时才有）────────────
mkdir -p dist
USE_PREBUILT=0
if [ "$FORCE_SOURCE" -eq 0 ]; then
  DIST_TAR="$TMP_DIR/dist.tar.gz"
  DIST_URL="https://github.com/$REPO/releases/download/$REF/syncclipboard-web-dist.tar.gz"
  if curl -fsSL "$DIST_URL" -o "$DIST_TAR" 2>/dev/null; then
    tar -xzf "$DIST_TAR" -C dist
    USE_PREBUILT=1
    log "使用预构建产物：$DIST_URL"
  fi
fi

if [ "$USE_PREBUILT" -eq 0 ]; then
  log "没有可用预构建产物，改为从源码构建"
  command -v node >/dev/null 2>&1 || die "构建需要 Node.js 20 以上：https://nodejs.org 或 apt-get install -y nodejs"
  NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [ "$NODE_MAJOR" -lt 20 ]; then
    die "Node.js 版本过低（当前 $(node -v)），需要 20 以上"
  fi
  command -v npm >/dev/null 2>&1 || die "缺少 npm"
  log "安装依赖（约 100MB，只装构建所需）"
  npm ci --no-audit --no-fund
  log "构建前端"
  npm run build
fi

[ -f dist/index.html ] || die "构建产物缺失：dist/index.html 不存在"

log "交给 deploy/install.sh"
exec bash deploy/install.sh "$@"
