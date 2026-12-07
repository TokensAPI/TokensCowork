import { createApp } from 'vue'
import App from '@/App.vue'
import { createConsoleRouter } from '@/router'
import { isPlatform, onSessionChange, restore } from '@/core/session'
import { loadCounts } from '@/core/counts'
import { shell } from '@/core/shell'
import { startTheme } from '@/core/theme'
// Element Plus's base variables and its dark set, then the console's tokens over them.
import 'element-plus/theme-chalk/base.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import '@/styles/element.css'
import '@/styles/console.css'

startTheme()
// Signing in reads the sidebar's counts; signing out forgets them with the rest of the account.
onSessionChange((signedIn) => {
  shell.counts = {}
  shell.lastRefresh = 0
  if (signedIn && isPlatform.value) void loadCounts()
})
const app = createApp(App)
app.use(createConsoleRouter())
app.mount('#app')
// Nobody signed in is the sign-in page, not an error.
restore().catch(() => {})
