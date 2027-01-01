#!/bin/sh
# Installs curio on Linux or a Mac, then starts its setup. Run it again to update.
#   curl -fsSL https://raw.githubusercontent.com/codest-be/curio/main/install.sh | sh
# Environment: CURIO_REPO=owner/curio  INSTALL_DIR=~/.local/bin  CURIO_VERSION=v0.1.0 (skip the lookup)
#              CURIO_DOWNLOAD_BASE=<folder or URL holding the files> (for testing from disk)
set -eu

REPO="${CURIO_REPO:-codest-be/curio}"
INSTALL_DIR="${INSTALL_DIR:-$HOME/.local/bin}"

info() { echo "==> $1"; }
fail() { echo "error: $1" >&2; exit 1; }

case "$(uname -s)" in
  Linux) system=linux ;;
  Darwin) system=darwin ;;
  *) fail "This script is for Linux and macOS. On Windows, run install.ps1 in PowerShell." ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) chip=x64 ;;
  arm64 | aarch64) chip=arm64 ;;
  *) fail "No curio for a $(uname -m) processor, only x64 and arm64." ;;
esac
# A terminal that runs under Rosetta says x86_64 on an Apple chip.
if [ "$system" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then chip=arm64; fi
ASSET="curio-${system}-${chip}"
if [ "$system" = linux ] && ls /lib/ld-musl-* >/dev/null 2>&1; then ASSET="${ASSET}-musl"; fi

command -v curl >/dev/null || fail "curl is needed. Install it, then run this again."

version="${CURIO_VERSION:-}"
if [ -z "$version" ]; then
  # The releases/latest page redirects to .../releases/tag/<version>; the API would be rate limited.
  url=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest") || url=""
  case "$url" in
    */releases/tag/*) version="${url##*/}" ;;
    *) fail "No release found for ${REPO}. Install from a checkout instead (see the README), or set CURIO_VERSION." ;;
  esac
fi
info "Installing curio ${version} (${ASSET})"

base="${CURIO_DOWNLOAD_BASE:-https://github.com/${REPO}/releases/download/${version}}"
case "$base" in /*) base="file://${base}" ;; esac
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
for file in "$ASSET" SHA256SUMS; do
  curl -fsSL "${base}/${file}" -o "${staging}/${file}" || fail "Could not download ${base}/${file}"
done

expected=$(awk -v f="$ASSET" '$2 == f || $2 == "*" f { print $1 }' "${staging}/SHA256SUMS")
[ -n "$expected" ] || fail "SHA256SUMS has no line for ${ASSET}. Nothing was installed."
if command -v sha256sum >/dev/null; then actual=$(sha256sum "${staging}/${ASSET}" | cut -d' ' -f1); else actual=$(shasum -a 256 "${staging}/${ASSET}" | cut -d' ' -f1); fi
[ "$actual" = "$expected" ] || fail "Checksum mismatch for ${ASSET} (expected ${expected}, got ${actual}). Nothing was installed."
info "The checksum is right"

mkdir -p "$INSTALL_DIR"
target="${INSTALL_DIR}/curio"
[ ! -d "$target" ] || fail "${target} is a folder. Move it, or set INSTALL_DIR to install somewhere else."
update=""; [ ! -e "$target" ] || update=yes
staged="${INSTALL_DIR}/.curio-new-$$"
cp "${staging}/${ASSET}" "$staged"
chmod +x "$staged"
if ! "$staged" version; then
  rm -f "$staged"
  case "$ASSET" in *-musl) echo "Alpine needs two libraries first: apk add libstdc++ libgcc" >&2 ;; esac
  fail "The downloaded curio does not run on this machine. Nothing was changed."
fi
mv -f "$staged" "$target"
info "Installed ${target}"

case ":$PATH:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    line="export PATH=\"${INSTALL_DIR}:\$PATH\""
    case "${SHELL:-}" in
      */zsh) profile="$HOME/.zshrc" ;;
      */bash) profile="$HOME/.bashrc" ;;
      *) profile="" ;;
    esac
    if [ -z "$profile" ]; then
      echo "Add it to your PATH:  $line"
    else
      grep -qsF "$line" "$profile" || printf '\n# curio\n%s\n' "$line" >> "$profile"
      info "Added ${INSTALL_DIR} to your PATH in ${profile}. New terminals know the word curio."
    fi ;;
esac

if [ -n "$update" ]; then
  if command -v claude >/dev/null; then
    info "Updating the Claude skill"
    { claude plugin marketplace update curio && claude plugin update curio@curio; } </dev/null || echo "The Claude skill is not updated. To add it: claude plugin marketplace add ${REPO} && claude plugin install curio@curio"
  fi
  if systemctl --user is-active --quiet curio-web 2>/dev/null; then
    systemctl --user restart curio-web && info "Restarted the shared page"
  fi
  info "Updated. Your folder is as it was, and the next page is made by the new version."
  echo "Not set up yet, or more sites to add?  ${target} setup"
  exit 0
fi

if command -v claude >/dev/null; then
  info "Adding the Claude skill"
  claude plugin marketplace add "$REPO" >/dev/null 2>&1 </dev/null || true   # fails when it is already added
  claude plugin install curio@curio </dev/null || skill=missing
else
  skill=missing
fi
if [ "${skill:-}" = missing ]; then
  echo "The Claude skill is not added. When claude works, run:"
  echo "  claude plugin marketplace add ${REPO}"
  echo "  claude plugin install curio@curio"
fi

# With curl | sh the questions cannot come from standard input, so ask on the terminal itself.
if [ -t 1 ] && (: </dev/tty) 2>/dev/null; then
  "$target" setup </dev/tty
else
  echo "Next, for a person at a terminal:  ${target} setup"
  echo "Next, for an agent:                ${target} init ~/my-reading"
fi
