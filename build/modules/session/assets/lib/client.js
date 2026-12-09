// TokensCowork product bundle, browser half: the Session menu's "Delete" row and its confirmation.
//
// The row joins the official Session context menu (right-click on a Session, or its "..." button)
// after Archive, in the destructive style. Confirming first runs upstream's own stop-and-archive
// (which also clears the Session when it is on screen), then asks the Host route
// /tokens/session/delete (./index.js) to remove it for good. Cancelling sends nothing.
//
// Hand-written in the lazy-CJS bundle protocol (window.__ModuleLoader__.load with a factory
// returning cordis-plugin exports), like the built-in TokensAPI plugins: no build step; React and
// the host UI primitives come from the loader.
window.__ModuleLoader__.load({
  id: '@tokenscowork/desktop-product',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    /** Must match SESSION_DELETE_PATH in ./index.js. */
    var DELETE_PATH = '/tokens/session/delete'

    var TEXT = {
      zh: {
        menu: '删除',
        title: '删除会话？',
        desc: '将永久删除“{title}”及其全部记录（包括它的子智能体对话），删除后无法恢复。',
        untitled: '未命名会话',
        running: '该会话仍有正在进行的工作，删除前会先停止。',
        cancel: '取消',
        confirm: '永久删除',
        pending: '正在删除…',
        close: '关闭',
        failed: '删除失败：{reason}',
        unavailable: '当前窗口不能删除会话。',
      },
      en: {
        menu: 'Delete',
        title: 'Delete session?',
        desc: 'This permanently deletes “{title}” and all of its history, including its subagent conversations. This can’t be undone.',
        untitled: 'Untitled session',
        running: 'Work still in progress in this session will be stopped first.',
        cancel: 'Cancel',
        confirm: 'Delete permanently',
        pending: 'Deleting…',
        close: 'Close',
        failed: 'Couldn’t delete the session: {reason}',
        unavailable: 'Sessions can’t be deleted from this window.',
      },
    }

    /** The app's language is the one the locale plugin publishes on <html lang>. */
    function t(key, values) {
      var lang = typeof document === 'undefined' ? '' : String(document.documentElement.lang || '')
      var table = /^zh\b/i.test(lang) || lang === '' && /^zh\b/i.test(String(navigator.language || '')) ? TEXT.zh : TEXT.en
      var text = table[key] || TEXT.en[key] || key
      return text.replace(/\{(\w+)\}/g, function (_, name) { return values && values[name] !== undefined ? String(values[name]) : '' })
    }

    /** One pending confirmation, or null; a tiny external store for useSyncExternalStore. */
    function createRequestStore() {
      var value = null
      var listeners = new Set()
      return {
        get: function () { return value },
        set: function (next) { value = next; listeners.forEach(function (listener) { listener() }) },
        subscribe: function (listener) { listeners.add(listener); return function () { listeners.delete(listener) } },
      }
    }

    /** Ask the Host to remove the Session; the body names the refusal when it has one. */
    async function postDelete(sessionId) {
      var response = await fetch(DELETE_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionId }),
      })
      if (response.ok) return response.json()
      var message = 'HTTP ' + String(response.status)
      try {
        var body = await response.json()
        if (body && typeof body.error === 'string' && body.error !== '') message = body.error
      } catch (_error) { /* keep the status line */ }
      throw new Error(message)
    }

    function DeleteDialog(React, primitives, store, confirmDelete) {
      var h = React.createElement
      function Form(props) {
        var request = props.request
        var deleting = React.useState(false)
        var error = React.useState(null)
        var close = function () { if (!deleting[0]) store.set(null) }
        var confirm = function () {
          deleting[1](true)
          error[1](null)
          confirmDelete(request.sessionId).then(function () {
            deleting[1](false)
            store.set(null)
          }, function (reason) {
            deleting[1](false)
            error[1](t('failed', { reason: reason instanceof Error ? reason.message : String(reason) }))
          })
        }
        var title = request.displayTitle === '' ? t('untitled') : request.displayTitle
        return h(primitives.Modal, {
          open: true,
          onClose: close,
          closeLabel: t('close'),
          title: t('title'),
          description: t('desc', { title: title }),
          footer: h(React.Fragment, null,
            h(primitives.Button, { variant: 'outline', disabled: deleting[0], onClick: close }, t('cancel')),
            h(primitives.Button, {
              variant: 'outline',
              disabled: deleting[0],
              onClick: confirm,
              'data-tokenscowork-action': 'confirm-session-delete',
              style: deleting[0] ? undefined : { color: 'var(--dsw-alias-state-error-primary)' },
            }, t('confirm'))),
        },
        request.running ? h('p', null, t('running')) : null,
        deleting[0] ? h('div', { role: 'status' }, t('pending')) : null,
        error[0] !== null ? h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)' } }, error[0]) : null)
      }
      return function TokensCoworkSessionDeleteDialog() {
        var request = React.useSyncExternalStore(store.subscribe, store.get)
        if (request === null) return null
        return h(Form, { key: request.sessionId, request: request })
      }
    }

    function isComponent(value) {
      // Exotic components (forwardRef, memo) are objects carrying React's $$typeof tag.
      return typeof value === 'function' || (typeof value === 'object' && value !== null && '$$typeof' in value)
    }

    /** Modal and Button come from the host UI primitives' client entry (the root entry carries fewer). */
    function loadPrimitives(load, failures) {
      for (var name of ['@deepseek-ai/dsh-client-ui-primitives/client', '@deepseek-ai/dsh-client-ui-primitives']) {
        try {
          var candidate = load(name)
          // Components may be forwardRef / memo objects as well as functions.
          if (isComponent(candidate?.Modal) && isComponent(candidate?.Button)) return candidate
          if (failures !== undefined) failures.push(name + ' has ' + typeof candidate?.Modal + ' Modal, ' + typeof candidate?.Button + ' Button, keys ' + Object.keys(candidate ?? {}).slice(0, 12).join(','))
        } catch (error) {
          if (failures !== undefined) failures.push(name + ': ' + String(error))
        }
      }
      return undefined
    }

    function apply(ctx) {
      if (typeof ctx.inject !== 'function') return
      ctx.inject(['contextMenus', 'slots'], function (scope) {
        var React = require('react')
        var failures = []
        var primitives = loadPrimitives(require, failures)
        if (primitives === undefined) {
          console.error('[tokenscowork] session delete skipped: host UI primitives are unavailable (' + failures.join('; ') + ')')
          return
        }
        var store = createRequestStore()

        var confirmDelete = async function (sessionId) {
          var workspace = scope.get('uiWorkspace')
          if (workspace === undefined) throw new Error(t('unavailable'))
          // Upstream's own stop-and-archive: stops running work, blocks later wakes, and clears
          // the Session when it is the one on screen.
          await workspace.archiveSession(sessionId, { stopActivity: true })
          await postDelete(sessionId)
          var sessions = scope.get('sessions')
          if (sessions !== undefined && typeof sessions.refresh === 'function') await sessions.refresh()
        }

        var allowed = function (sessionId) {
          var access = scope.get('remoteAccess')
          if (access === undefined) return true
          return access.source('session', sessionId, 'workspace/archiveSession').getSnapshot()
            || access.source('session', sessionId, 'workspace/unarchiveSession').getSnapshot()
        }

        scope.effect(function () {
          return scope.contextMenus.register({
            id: 'tokenscowork.session-delete',
            target: 'session',
            order: 650,
            observe: function (target) {
              var access = scope.get('remoteAccess')
              var locale = scope.get('locale')
              return [
                ...(locale !== undefined && typeof locale.subscribe === 'function' ? [locale] : []),
                ...(access === undefined ? [] : [
                  access.source('session', target.sessionId, 'workspace/archiveSession'),
                  access.source('session', target.sessionId, 'workspace/unarchiveSession'),
                ]),
              ]
            },
            resolve: function (target) {
              if (!allowed(target.sessionId)) return []
              return [{
                id: 'delete',
                label: t('menu'),
                icon: { key: 'workspace.delete' },
                danger: true,
                afterContent: true,
                run: function () {
                  var list = scope.get('sessions')?.list?.getSnapshot?.()
                  var summary = list?.byId?.[target.sessionId]
                  store.set({ sessionId: target.sessionId, displayTitle: target.displayTitle || '', running: summary?.running === true })
                },
              }]
            },
          })
        }, 'tokenscowork: session delete menu')

        var Dialog = DeleteDialog(React, primitives, store, confirmDelete)
        scope.slots.inject('shell.overlay', function* () {
          yield scope.slots.register({ name: 'shell.overlay', id: 'tokenscowork.session-delete', inject: function () { return {} } }, Dialog)
        })
      })
    }

    exports.name = 'tokenscowork-session-delete'
    exports.apply = apply
    exports.inject = []
    // Exposed for the outer tests only; not part of the plugin contract.
    exports.__sessionDelete = { t: t, postDelete: postDelete, createRequestStore: createRequestStore, loadPrimitives: loadPrimitives }
    return module.exports
  },
})
