#!/usr/bin/env bash
# SyncClipboard Web — 一键安装（从 GitHub 拉取并部署）
#
# 用法（本脚本自己的参数在前，其余原样透传给 deploy/install.sh）：
#   curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/deploy/bootstrap.sh | sudo bash -s -- \
#     --repo <owner>/<repo> --proxy none --mode bff --listen-port 5034
#
# 本脚本自己的参数：
#   --repo owner/name   仓库（默认见 REPO_DEFAULT）
#   --ref  main|v1.2.3  分支或 tag；tag 会优先使用 Release 里的预构建 dist
#   --source            强制从源码构建（忽略预构建产物）
#   --mirror PREFIX     自定义 GitHub 加速前缀，如 https://ghproxy.net/
#                       传 none 表示只走直连；不传则自动尝试内置镜像
#   --keep              保留临时目录，便于排查
#
# 其余参数（--mode/--proxy/--domain/--upstream/--listen-port/--tls-cert/--tls-key/
# --config/--web-user/--web-pass/--email/--yes ...）全部交给 deploy/install.sh。
#
# 国内网络拉不动 raw.githubusercontent.com 时，可先用 jsDelivr 取本脚本：
#   curl -fsSL https://cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/deploy/bootstrap.sh -o /tmp/bootstrap.sh
#   sudo bash /tmp/bootstrap.sh --ref <ref> --proxy none --mode bff --listen-port 5034

set -euo pipefail
trap 'printf "\033[1;31m[fail]\033[0m 命令执行失败（第 %s 行）：%s\n" "$LINENO" "$BASH_COMMAND" >&2' ERR

REPO_DEFAULT="puz102/syncclipboard-web"
# 留空 = 自动解析最新发布版本，用它的预构建产物，不需要 Node、不需要构建
REF_DEFAULT=""
MIRRORS_DEFAULT="https://ghproxy.net/ https://ghfast.top/ https://gh-proxy.com/"

REPO="$REPO_DEFAULT"
REF="$REF_DEFAULT"
FORCE_SOURCE=0
KEEP=0
MIRRORS="$MIRRORS_DEFAULT"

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
    --mirror)
      if [ "$2" = "none" ]; then
        MIRRORS=""
      else
        MIRRORS="$2"
      fi
      shift 2
      ;;
    -h|--help)
      sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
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

# 依次尝试多个 URL，第一个成功的就留下
try_fetch() {
  local out="$1"
  shift
  local url
  for url in "$@"; do
    if [ -z "$url" ]; then
      continue
    fi
    if curl -fsSL --retry 2 --retry-delay 2 --connect-timeout 10 --max-time 180 "$url" -o "$out" 2>/dev/null; then
      log "下载成功：$url"
      return 0
    fi
    warn "下载失败：$url"
  done
  return 1
}

# 没指定 --ref 就解析最新发布版本：默认走预构建产物，而不是从源码构建
if [ -z "$REF" ]; then
  log "未指定 --ref，解析最新发布版本…"
  LATEST="$(curl -fsSL --retry 2 --retry-delay 1 -m 15 "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null | grep -o '"tag_name": *"[^"]*"' | head -n1 | sed 's/.*"tag_name": *"//' | sed 's/"$//' || true)"
  if [ -n "$LATEST" ]; then
    REF="$LATEST"
    log "使用最新发布：$REF"
  else
    REF="main"
    warn "解析不到最新发布版本，回退到 main 分支（将从源码构建，需要 Node 20+）"
  fi
fi

log "仓库 $REPO @ $REF"

# ── 源码包 ────────────────────────────────────────────────────
SRC_TAR="$TMP_DIR/src.tar.gz"
if ! try_fetch "$SRC_TAR" \
  "https://codeload.github.com/$REPO/tar.gz/$REF" \
  "https://github.com/$REPO/archive/$REF.tar.gz"; then
  OK=0
  for M in $MIRRORS; do
    if try_fetch "$SRC_TAR" "$M""https://github.com/$REPO/archive/$REF.tar.gz"; then
      OK=1
      break
    fi
  done
  if [ "$OK" -ne 1 ]; then
    die "下载源码失败。可换用镜像：--mirror https://ghproxy.net/ ，或先手动 clone 再跑 deploy/install.sh"
  fi
fi

mkdir -p "$TMP_DIR/src"
tar -xzf "$SRC_TAR" -C "$TMP_DIR/src" --strip-components=1
cd "$TMP_DIR/src"
log "源码已解压到 $TMP_DIR/src"

# ── 预构建产物（只有 tag 发布时才有）──────────────────────────
mkdir -p dist
USE_PREBUILT=0
IS_TAG=0
case "$REF" in
  v[0-9]*) IS_TAG=1 ;;
esac
if [ "$FORCE_SOURCE" -eq 0 ] && [ "$IS_TAG" -eq 1 ]; then
  DIST_TAR="$TMP_DIR/dist.tar.gz"
  log "下载预构建产物（约 400KB）…"
  DIST_PATH="https://github.com/$REPO/releases/download/$REF/syncclipboard-web-dist.tar.gz"
  # 刚打的 tag 可能还没上传完产物，releases/latest 只有产物就绪时才存在
  DIST_LATEST="https://github.com/$REPO/releases/latest/download/syncclipboard-web-dist.tar.gz"
  if try_fetch "$DIST_TAR" "$DIST_PATH" "$DIST_LATEST"; then
    USE_PREBUILT=1
  else
    for M in $MIRRORS; do
      if try_fetch "$DIST_TAR" "$M$DIST_PATH"; then
        USE_PREBUILT=1
        break
      fi
    done
  fi
  if [ "$USE_PREBUILT" -eq 1 ]; then
    tar -xzf "$DIST_TAR" -C dist
    log "使用预构建产物"
  fi
fi

if [ "$USE_PREBUILT" -eq 0 ]; then
  if [ "$IS_TAG" -eq 0 ]; then
    log "分支 $REF 没有预构建产物，只能从源码构建（去掉 --ref 就会用最新发布的产物）"
  fi
  log "改为从源码构建"
  command -v node >/dev/null 2>&1 || die "构建需要 Node.js 20 以上：https://nodejs.org 或 apt-get install -y nodejs"
  NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [ "$NODE_MAJOR" -lt 20 ]; then
    die "Node.js 版本过低（当前 $(node -v)），需要 20 以上。想跳过构建：加 --ref <最新 tag>（用 Release 预构建产物）"
  fi
  command -v npm >/dev/null 2>&1 || die "缺少 npm"
  log "安装依赖（约 100MB，几分钟，取决于网络）"
  npm ci --no-audit --no-fund
  log "构建前端"
  npm run build
fi

[ -f dist/index.html ] || die "构建产物缺失：dist/index.html 不存在"

log "交给 deploy/install.sh"
exec bash deploy/install.sh "$@"
