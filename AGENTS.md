# Repository instructions

This repository is a build-only superproject. Treat `desktop/`, `desktop/deepseek-harness/`, and every directory under `plugins/` as read-only Git submodules. Product changes belong in `product.json`, `build/`, `.github/workflows/`, or top-level documentation.

Never patch a submodule working tree during a product build. Assemble changes only in `.build/desktop/`, which is generated and ignored. Pin every source input by Git commit and initialize submodules recursively in CI.

Every way TokensCowork differs from upstream is registered: code overlays in `build/modules/*/overlays.mjs`, configuration differences in `build/modules/config-differences.json`, workarounds inside built-in plugins in `build/modules/plugin-workarounds.json`. `docs/upstream-differences.html` (「与上游的差异」) is generated from them (`yarn product:upstream-differences`, never edit by hand); `yarn test:build` fails when a difference lacks why / retire condition / re-check steps, when a plugin patch disables or adds an upstream row nobody registered, or when the page is stale. When bumping the Desktop submodule, DSH or a built-in plugin pin, follow the page's upstream-upgrade checklist (`yarn product:overlays --upstream-diff …`, then `--doctor`).

Never commit credentials, signing certificates, API keys, or generated installer output.
