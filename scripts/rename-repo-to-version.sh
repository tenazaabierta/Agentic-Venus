#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION_FILE="$ROOT_DIR/app/version.ts"

if ! command -v gh >/dev/null 2>&1; then
  echo "gh CLI is required. Install and authenticate first."
  exit 1
fi

if [ ! -f "$VERSION_FILE" ]; then
  echo "Version file not found: $VERSION_FILE"
  exit 1
fi

APP_VERSION="$(sed -nE 's/^export const APP_VERSION = "([0-9]+\.[0-9]+)";/\1/p' "$VERSION_FILE")"
if [ -z "$APP_VERSION" ]; then
  echo "Could not parse APP_VERSION from $VERSION_FILE"
  exit 1
fi

TARGET_REPO="cashbridge-codex-$APP_VERSION"
ORIGIN_URL="$(git -C "$ROOT_DIR" remote get-url origin)"
OWNER_REPO="$(echo "$ORIGIN_URL" | sed -E 's#^https://github.com/##; s#^git@github.com:##; s#\.git$##')"

if [ -z "$OWNER_REPO" ] || [[ "$OWNER_REPO" != */* ]]; then
  echo "Could not parse owner/repo from origin URL: $ORIGIN_URL"
  exit 1
fi

OWNER="${OWNER_REPO%%/*}"
CURRENT_REPO="${OWNER_REPO##*/}"

if [ "$CURRENT_REPO" = "$TARGET_REPO" ]; then
  echo "Repository already named $OWNER/$TARGET_REPO"
  exit 0
fi

echo "Renaming GitHub repo: $OWNER/$CURRENT_REPO -> $OWNER/$TARGET_REPO"
gh repo rename "$TARGET_REPO" --repo "$OWNER/$CURRENT_REPO" --yes

git -C "$ROOT_DIR" remote set-url origin "https://github.com/$OWNER/$TARGET_REPO.git"
echo "Updated local origin to https://github.com/$OWNER/$TARGET_REPO.git"
