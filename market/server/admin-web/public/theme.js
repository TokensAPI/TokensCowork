// Runs before styles paint, so a dark theme never flashes light first. The same preference as the
// docs center (localStorage 'tokenscowork-market-theme': light, dark or system); the page's
// theme control (src/core/theme.ts) takes over once it is running. No account or credential data here.
;(() => {
  let preference = 'system'
  try {
    const saved = localStorage.getItem('tokenscowork-market-theme')
    if (saved === 'light' || saved === 'dark') preference = saved
  } catch {}
  const theme = preference === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : preference
  document.documentElement.dataset.theme = theme
  document.documentElement.dataset.bsTheme = theme
  // Element Plus reads its dark variables under html.dark.
  document.documentElement.classList.toggle('dark', theme === 'dark')
})()
