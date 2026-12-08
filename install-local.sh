#!/usr/bin/env bash
# Build the local .vsix once and install it into every VS Code-based editor found: VS Code and Cursor.
# VSCODE_BIN overrides the search with one or more editor CLIs, separated by colons.
set -euo pipefail

package_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

# One line per editor: its name, then the CLIs to try in order, separated by tabs.
if [[ -n "${VSCODE_BIN:-}" ]]; then
  editors=()
  IFS=: read -r -a paths <<< "$VSCODE_BIN"
  for path in "${paths[@]}"; do [[ -n "$path" ]] && editors+=("$path"$'\t'"$path"); done
else
  editors=(
    "VS Code"$'\t'"$(command -v code || true)"$'\t'"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
    "Cursor"$'\t'"$(command -v cursor || true)"$'\t'"/Applications/Cursor.app/Contents/Resources/app/bin/cursor"
  )
fi

found_names=()
found_clis=()
for editor in ${editors[@]+"${editors[@]}"}; do
  IFS=$'\t' read -r -a fields <<< "$editor"
  name="${fields[0]}"
  cli=""
  for candidate in "${fields[@]:1}"; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then cli="$candidate"; break; fi
  done
  if [[ -z "$cli" ]]; then
    echo "$name: not found"
    continue
  fi
  found_names+=("$name")
  found_clis+=("$cli")
done

if [[ ${#found_clis[@]} -eq 0 ]]; then
  echo "No editor found. Add code or cursor to PATH, or set VSCODE_BIN to the editor's CLI." >&2
  exit 1
fi

cd -- "$package_dir"
npm run package
vsix="$package_dir/$(node -p 'const p = require("./package.json"); `${p.name}-${p.version}.vsix`')"

for index in "${!found_clis[@]}"; do
  if "${found_clis[$index]}" --install-extension "$vsix" --force >/dev/null; then
    echo "${found_names[$index]}: installed (${found_clis[$index]})"
  else
    echo "${found_names[$index]}: not installed, ${found_clis[$index]} --install-extension failed"
  fi
done
echo "Run Developer: Reload Window in each open editor window."
