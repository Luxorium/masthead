#!/usr/bin/env bash
# Isolated installer smoke test: no build, network, real service manager, or installed files.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
source_dir="$tmp/source"
fake_bin="$tmp/bin"
test_home="$tmp/home with spaces"
mkdir -p "$source_dir/scripts" "$source_dir/packaging" "$fake_bin" "$test_home"
cp "$repo/scripts/install.sh" "$repo/scripts/path.sh" "$source_dir/scripts/"
cp "$repo/packaging/masthead.desktop" "$repo/packaging/masthead.svg" "$source_dir/packaging/"
cp "$repo/package.json" "$repo/package-lock.json" "$source_dir/"

cat > "$fake_bin/node" <<'STUB'
#!/usr/bin/env bash
if [ "${1:-}" = -e ]; then
  echo 0 # Both the version check and the simulated health check succeed without network access.
else
  printf '%s\n' "$@" > "$CAPTURE_ARGS"
fi
STUB
cat > "$fake_bin/npm" <<'STUB'
#!/usr/bin/env bash
if [ "$1" = ci ]; then mkdir -p node_modules; else mkdir -p dist/server; touch dist/server/main.js; fi
STUB
cat > "$fake_bin/systemctl" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CAPTURE_SYSTEMCTL"
exit 1 # Model an unavailable user service manager.
STUB
chmod +x "$fake_bin/node" "$fake_bin/npm" "$fake_bin/systemctl"

export HOME="$test_home" PATH="$fake_bin:/usr/bin:/bin" MASTHEAD_PORT=65321
export CAPTURE_ARGS="$tmp/args" CAPTURE_SYSTEMCTL="$tmp/systemctl"
unset XDG_DATA_HOME XDG_CONFIG_HOME
bash "$source_dir/scripts/install.sh" > "$tmp/output" 2>&1

grep -Fx 'Exec=masthead open' "$source_dir/packaging/masthead.desktop" >/dev/null
grep -Fx "Exec=\"$test_home/.local/bin/masthead\" open" "$test_home/.local/share/applications/masthead.desktop" >/dev/null
grep -E '^ExecStart=.*main\.js" serve$' "$test_home/.config/systemd/user/masthead.service" >/dev/null
grep -Fx 'systemd user services are not available here; start it with: masthead serve' "$tmp/output" >/dev/null
grep -Fx 'Done. Open it with: masthead open' "$tmp/output" >/dev/null
grep -Fx -- '--user show-environment' "$CAPTURE_SYSTEMCTL" >/dev/null
[ "$(wc -l < "$CAPTURE_SYSTEMCTL")" -eq 1 ]
"$test_home/.local/bin/masthead" open
printf '%s\n' '--disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED' "$test_home/.local/lib/masthead/dist/server/main.js" open > "$tmp/expected-args"
cmp "$tmp/expected-args" "$CAPTURE_ARGS"
echo 'Installer launcher smoke test passed.'
