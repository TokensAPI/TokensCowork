import { replaceOnce } from '../../pipeline/anchors.mjs'

/** rc.3 的会话列表没有 current。输入框取得目录时才有可用的会话绑定。 */
export function bindModelActivation(client) {
  const change = (from, to) => { client = replaceOnce(client, from, to, 'session model activation') }
  change('          var composerSessionId = null', `          var composerSessionId = null
          var composerBinding
          var activationGeneration = 0
          var resetActivation = () => {
            activationGeneration += 1
            pendingActivations.clear()
            lastActivationKey = ''
          }`)
  change('            if (!sessionId || sessionId === composerSessionId) return', `            if (!sessionId) return
            var binding = scope.sessions?.binding?.(sessionId)
            if (sessionId === composerSessionId && binding === composerBinding) return`)
  change('            composerSessionId = sessionId', `            resetActivation()
            composerSessionId = sessionId
            composerBinding = binding`)
  change('              .then(() => activateDesiredSelection(true))', `              .then(() => {
                if (composerSessionId === sessionId && composerBinding === binding) return activateDesiredSelection(true)
              })`)
  // 旧版由列表提供当前会话。rc.3 的目录解析与订阅已有独立通知，列表变化可能只是删除其他会话。
  change('            stopSessionSelectionSync = scope.sessions.list.subscribe(() => {', `            stopSessionSelectionSync = scope.sessions.list.subscribe(() => {
              if (!scope.sessions.list.getSnapshot()?.current) return`)
  change('                if (stopSessionSelectionSync) stopSessionSelectionSync()', `                desiredSelectionEnabled = false
                resetActivation()
                if (stopSessionSelectionSync) stopSessionSelectionSync()`)
  change("            lastActivationKey = ''\n            ownSelectionKeys.clear()", "            resetActivation()\n            ownSelectionKeys.clear()")
  change('            var respecting = respectExisting === true', `            var respecting = respectExisting === true
            var generation = activationGeneration
            var binding = scope.sessions?.binding?.(sessionId)
            if (typeof scope.sessions?.binding === 'function' && !binding) return Promise.resolve(false)
            var isCurrent = () => generation === activationGeneration && currentSessionId() === sessionId &&
              scope.sessions?.binding?.(sessionId) === binding`)
  change('                undefined,\n                respecting,', '                { isCurrent },\n                respecting,')
  change('                if (outcome.ownSelection)', '                if (!isCurrent()) return false\n                if (outcome.ownSelection)')
  change("                if (lastActivationKey === activationKey) lastActivationKey = ''", `                if (!isCurrent()) return false
                if (lastActivationKey === activationKey) lastActivationKey = ''`)

  // 在异步边界重新核对绑定。仍在打开的会话保留原有等待上限，失效的目录不再加载或写回。
  change('      var directoryError = null', `      var isCurrent = retry?.isCurrent ?? (() => true)
      var directoryError = null`)
  change('          var candidate = modelDirectories.directoryFor(sessionId)', `          if (!isCurrent()) return false
          var candidate = modelDirectories.directoryFor(sessionId)`)
  change('          existingSelection = sessionOwnSelection(sessions, directory)', `          if (!isCurrent()) return false
          existingSelection = sessionOwnSelection(sessions, directory)`)
  change('            var loaded = await directory.load()', `            if (!isCurrent()) return false
            var loaded = await directory.load()
            if (!isCurrent()) return false`)
  change('          if (available) break', `          if (!isCurrent()) return false
          if (available) break`)
  change('      await selectDirectory(directory, { provider: provider, model: model }, true)', `      if (!isCurrent()) return false
      if (respectExisting === true) {
        var latest = sessionOwnSelection(sessions, directory)
        if (latest === undefined || latest?.model) return false
      }
      await selectDirectory(directory, { provider: provider, model: model }, true)
      if (!isCurrent()) return false`)
  return client
}
