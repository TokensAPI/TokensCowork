# Repository instructions

This repository is a build-only superproject. Treat `desktop/`, `desktop/deepseek-harness/`, and every directory under `plugins/` as read-only Git submodules. Product changes belong in `product.json`, `build/`, `.github/workflows/`, or top-level documentation.

Never patch a submodule working tree during a product build. Assemble changes only in `.build/desktop/`, which is generated and ignored. Pin every source input by Git commit and initialize submodules recursively in CI.

Upstream overrides are registered in `build/modules/*/overlays.mjs`; `docs/overlays.md` is generated from them (`yarn product:overlay-docs`, never edit by hand). When bumping the Desktop submodule, DSH or a built-in plugin pin, follow its upstream-upgrade checklist (`yarn product:overlays --upstream-diff …`, then `--doctor`).

Never commit credentials, signing certificates, API keys, or generated installer output.
