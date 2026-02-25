/**
 * Single source of truth for the app version.
 *
 * Convention:
 *   - Increment 0.1 for each new version release.
 *   - The repository for each release should be named: cashbridge-codex-X
 *     where X is this version number (e.g. cashbridge-codex-1.5)
 *   - The matching git branch and PR should use the same X version.
 *   - Tag the merge commit in main as:  vX  (e.g. v1.1)
 */
export const APP_VERSION = "12.3";
