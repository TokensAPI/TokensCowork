# Repository instructions

This repository is a build-only superproject. `master` is the 0.8 line on the official DeepSeek Harness desktop: treat `deepseek-harness/` and every directory under `plugins/` as read-only Git submodules. Product changes belong in `product.json`, `build/` (overlays in `build/modules/*/overlays.mjs`), `packages/`, `.github/workflows/`, or top-level documentation. The 0.7.x line (old `desktop/` submodule, `.build/desktop`) lives on the `release/0.7` branch.

Never patch a submodule working tree during a product build. Assemble changes only in `.build/official/`, which is generated and ignored. Pin every source input by Git commit and initialize submodules recursively in CI.

Never commit credentials, signing certificates, API keys, or generated installer output.
