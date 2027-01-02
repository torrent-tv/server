#!/usr/bin/env bash
# The checks that need no secret: main.yml runs them one step each, so a run shows
# which one failed; dependencies.yml runs `all` on every commit it prepares.
#
#   bash scripts/check.sh tools | test | image | yq-install
#   bash scripts/check.sh all
set -euo pipefail
cd "$(dirname "$0")/.."

tools() {
  # Security rule 6: Node (.node-version) and npm (packageManager) are exact versions,
  # and the runner provides exactly those. npm is the one bundled with that Node.
  local node_want npm_want
  node_want="v$(tr -d '[:space:]' < .node-version)"
  npm_want=$(node -p 'require("./package.json").packageManager.replace(/^npm@/, "")')
  if [ "$(node --version)" != "$node_want" ] || [ "$(npm --version)" != "$npm_want" ]; then
    echo "::error::node $(node --version) and npm $(npm --version) run here; the repository pins node $node_want and npm $npm_want"
    return 1
  fi
  echo "node $node_want and npm $npm_want"
}

tests() {
  # `biome lint .` and `node --test` (package.json "test").
  npm test
}

image() {
  # The image checks itself in its last stage (`server.js --check`): a build that
  # succeeds loaded every module and registered every route.
  docker build -t torrent-tv-server .
}

YQ_VERSION=4.54.1
# SHA-256 of yq_linux_amd64 of that release (mikefarah/yq, MIT): the line for it in the release's
# `checksums-bsd` file, equal to `shasum -a 256` of the downloaded file. `yq_install` refuses any
# other file. The base is overridden only by the self-test, with a `file://` directory.
YQ_SHA256=8e34fc298390875de416e6a4afcb8cabeceb25d9aa8506c1a2f9353cf702ea5f
YQ_DOWNLOAD_BASE=${YQ_DOWNLOAD_BASE:-https://github.com/mikefarah/yq/releases/download}

# yq reads the server image lines of infra's docker-compose.yml in the job `install` of main.yml. It is installed at
# the pinned version by `check.sh yq-install`; the rules are in ../AGENTS.md ("Security" rule 6).

yq_install() {
  # Installs yq $YQ_VERSION from its release into ${YQ_BIN_DIR:-$RUNNER_TEMP/yq-bin} and puts that
  # directory on the PATH of the later steps ($GITHUB_PATH). GitHub owns the preinstalled copy and
  # changed it (4.54.1 to 4.54.3; the first failed run is of 2026-11-13, torrent-tv/meta#472), so a pin compared with that
  # copy breaks when GitHub changes it. The digest is committed here: a checksum file taken from the
  # same release would also match a tampered release. A file with another digest is deleted and
  # nothing is installed (Security rule 6).
  local dir=${YQ_BIN_DIR:-$RUNNER_TEMP/yq-bin} tool have
  for tool in curl sha256sum; do
    command -v "$tool" > /dev/null || { echo "::error::yq cannot be installed: $tool is not installed"; return 1; }
  done
  mkdir -p "$dir"
  rm -f "$dir/yq.part"
  if ! curl --fail --silent --show-error --location --retry 3 --output "$dir/yq.part" "$YQ_DOWNLOAD_BASE/v$YQ_VERSION/yq_linux_amd64"; then
    rm -f "$dir/yq.part"
    echo "::error::yq_linux_amd64 v$YQ_VERSION cannot be downloaded"
    return 1
  fi
  # The digest is compared as text: it is the first field of the output of `sha256sum`.
  have=$(sha256sum "$dir/yq.part") || have=
  if [ "${have%% *}" != "$YQ_SHA256" ]; then
    rm -f "$dir/yq.part"
    echo "::error::yq_linux_amd64 v$YQ_VERSION does not match the pinned SHA-256"
    return 1
  fi
  chmod +x "$dir/yq.part"
  mv -f "$dir/yq.part" "$dir/yq"
  if [ -n "${GITHUB_PATH:-}" ]; then echo "$dir" >> "$GITHUB_PATH"; fi
  "$dir/yq" --version
}

case "${1:-}" in
  tools) tools ;;
  test) tests ;;
  image) image ;;
  yq-install) yq_install ;;
  all) tools && tests && image ;;
  *) echo "usage: bash scripts/check.sh tools|test|image|yq-install|all" >&2; exit 2 ;;
esac
