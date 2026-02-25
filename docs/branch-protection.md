# Branch Protection (Main)

Use this minimal and stable required check set for `main`:

- `CI / required-checks (push)`

`CI / required-checks` is an aggregate gate that passes only if all of these pass:

- `CI / quality (push)`
- `CI / security-audit (push)`
- `CI / security-static (push)`

Notes:

- Keep `Security Advanced / codeql` and `Security Advanced / osv-scanner` as non-required informational checks.
- This keeps merge gates stable even when GitHub Advanced Security/SARIF upload permissions are not enabled in the repo tier.
