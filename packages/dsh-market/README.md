# TokensCowork plugin market (@tokensapi/dsh-market)

[中文](README.zh.md)

From 0.8, TokensCowork runs on the official DeepSeek Harness desktop (DSH 0.2.3) and its plugin market is a built-in
product plugin. As in 0.7.x, the sidebar has a single "Plugins" entry and it is the market's own page (`main` panel +
`sidebar.panellist` row): Discover / Installed / Sources, opening on Discover every time. The official Plugins page
(built-in plugin settings, experimental plugins) is reached from Settings only.

Origin: anywhere-labs `dsh-community-market` (MIT, see [LICENSE](LICENSE)) with the 39 TokensCowork 0.7.x market
overlays folded into the source, adapted to DSH 0.2.3.

## Behaviour

- **Catalog**: fixed to the product catalog on market.tokensapi.ai; with a TokensAPI Key, keyed plugins are listed. The
  Host reads the Key through the credentials service in memory only and never writes it to disk.
- **Install / update**: from the private Registry, at the version the market's rollout currently answers for the
  account; the temporary `.npmrc` an install writes is removed right after. Installs and updates happen in the market (the
  official Plugins page's install dialog cannot carry the Key or the rollout answer); cards mark installable / installed /
  updatable, an installed plugin's dialog updates it and can open it on the official Plugins page ("Manage in
  Installed"). Refreshing checks for updates again.
- **Release notes**: Chinese and English notes in the details and the update confirmation.
- **Restart needed**: a banner when a change applies at the next start; the desktop provides
  `desktopActions.requestRestart`, and "Restart now" goes through the ordinary quit confirmation (it asks only when tasks
  run).
- **Reinstalling 0.7 plugins**: the first time Discover opens after an upgrade from 0.7.x, it lists the plugins the
  desktop's migration record (`~/.tokenscowork/tokenscowork-migration.json`) names, that the current profile lacks and
  the catalog still carries, and reinstalls them one by one at the current rollout answer. The answer is kept in
  `migration/0.7/market-reinstall.json`.

The product-side changes around it (the official Plugins page leaves the sidebar, shows no "Add
plugin", hides the market bundle and the official experimental market, and keeps the built-in plugins switched on; the
desktop restart service) live in `build/modules/market/overlays.mjs`.

## Development and tests

The source lives in `packages/dsh-market` of the TokensCowork repository and is copied into the staging product
workspace (`tokenscowork/packages/dsh-market`) at build time, against the pinned DSH workspace packages.

```bash
node build/build.mjs market   # staging + install + upstream build + this package's typecheck, build and specs
```

CI: `.github/workflows/market-plugin.yml`.
