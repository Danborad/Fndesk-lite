#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
UGCLI_URL="https://osswaf.ugnas.com/pro/ugcli/download/ugcli-v1.1.0.25-linux-amd64"
UGCLI_CACHE_DIR="/tmp/ugcli-cache"
UGCLI_BIN="${UGCLI_CACHE_DIR}/ugcli"

if command -v ugcli >/dev/null 2>&1; then
    UGCLI="$(command -v ugcli)"
else
    mkdir -p "${UGCLI_CACHE_DIR}"
    if [ ! -s "${UGCLI_BIN}" ]; then
        echo "==> 下载绿联官方 ugcli 打包工具..."
        curl -fL --retry 3 --connect-timeout 15 -o "${UGCLI_BIN}.tmp" "${UGCLI_URL}"
        chmod +x "${UGCLI_BIN}.tmp"
        mv -f "${UGCLI_BIN}.tmp" "${UGCLI_BIN}"
    fi
    UGCLI="${UGCLI_BIN}"
fi

echo "==> 交叉编译零依赖 Go 原生二进制 (amd64 & arm64)..."
BUILD_NUM_VAL="${UPK_BUILD_NUM:-3}"
mkdir -p "${ROOT_DIR}/rootfs_amd64/bin" "${ROOT_DIR}/rootfs_arm64/bin"
(cd "${ROOT_DIR}" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w -X main.appBuild=${BUILD_NUM_VAL}" -o "${ROOT_DIR}/rootfs_amd64/bin/ugdesk" ./cmd/ugdesk)
(cd "${ROOT_DIR}" && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -ldflags="-s -w -X main.appBuild=${BUILD_NUM_VAL}" -o "${ROOT_DIR}/rootfs_arm64/bin/ugdesk" ./cmd/ugdesk)
(cd "${ROOT_DIR}" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "${ROOT_DIR}/rootfs_amd64/bin/ugdesk-stub" ./cmd/ugdesk-stub)
(cd "${ROOT_DIR}" && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -ldflags="-s -w" -o "${ROOT_DIR}/rootfs_arm64/bin/ugdesk-stub" ./cmd/ugdesk-stub)
cp -f "${UGCLI}" "${ROOT_DIR}/rootfs_amd64/bin/ugcli"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT
chmod 755 "${WORK_DIR}"

PROJ_DIR="${WORK_DIR}/ugdesk-upk"
mkdir -p "${PROJ_DIR}"
cp -a "${ROOT_DIR}/project.yaml" "${PROJ_DIR}/"
cp -a "${ROOT_DIR}/rootfs_common" "${PROJ_DIR}/"
cp -a "${ROOT_DIR}/rootfs_amd64" "${PROJ_DIR}/"
cp -a "${ROOT_DIR}/rootfs_arm64" "${PROJ_DIR}/"
rm -rf "${PROJ_DIR}/rootfs_common/bin"

find "${PROJ_DIR}" -type d -exec chmod 755 {} +
find "${PROJ_DIR}" -type f -exec chmod 644 {} +
chmod 755 "${PROJ_DIR}/rootfs_amd64/bin/ugdesk" "${PROJ_DIR}/rootfs_amd64/bin/ugdesk-stub" "${PROJ_DIR}/rootfs_amd64/bin/ugcli" "${PROJ_DIR}/rootfs_arm64/bin/ugdesk" "${PROJ_DIR}/rootfs_arm64/bin/ugdesk-stub"

echo "==> 执行 ugcli check & pack..."
(
    cd "${PROJ_DIR}"
    "${UGCLI}" check
    "${UGCLI}" pack --arch all --build "${UPK_BUILD_NUM:-3}"
)

mkdir -p "${ROOT_DIR}/build_dir/pkgs/upk"
cp -f "${PROJ_DIR}/build_dir/pkgs/upk/"*.upk "${ROOT_DIR}/build_dir/pkgs/upk/"
ls -lh "${ROOT_DIR}/build_dir/pkgs/upk/"*.upk
