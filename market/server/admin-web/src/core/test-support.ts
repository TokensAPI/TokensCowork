import { vi } from 'vitest'
import type { DOMWrapper } from '@vue/test-utils'

/** One fake /api/v1 answer: a status and a JSON body. */
export interface Reply {
  status?: number
  body: unknown
  headers?: Record<string, string>
}
export type Route = (url: string, init: RequestInit) => Reply | Promise<Reply>

/**
 * Replaces fetch with `route`, and records each call (method, path, parsed body) so a test can
 * say what the page asked the market for.
 */
export function fakeMarket(route: Route) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input)
    calls.push({ method: init.method ?? 'GET', path, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body ? '(binary)' : undefined })
    const reply = await route(path, init)
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'content-type': 'application/json', ...reply.headers } })
  })
  vi.stubGlobal('fetch', fetch)
  return { calls, fetch }
}

/** A promise and the hands that settle it, for answers that arrive out of order. */
export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

/** Lets pending promises, the routes' lazily loaded pages and Vue's re-render run. */
export const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0))
  await vi.dynamicImportSettled()
  for (let i = 0; i < 3; i++) await new Promise((done) => setTimeout(done, 0))
}

/** Types into the picker's search box (components/EntityPicker.vue), then waits out its pause and the answer. */
export async function searchPicker(wrapper: { find: (selector: string) => DOMWrapper<Element> }, text: string) {
  await wrapper.find('.picker-search input').setValue(text)
  await new Promise((done) => setTimeout(done, 300))
  await settle()
}
/** The picker's results, one line each: its mark, name, second line, badge and state, spaced apart. */
export const pickerOptions = (wrapper: { findAll: (selector: string) => DOMWrapper<Element>[] }) =>
  wrapper.findAll('.picker-option').map((node) => [...node.element.querySelectorAll('span')]
    .filter((span) => !span.children.length).map((span) => span.textContent!.trim()).filter(Boolean).join(' '))

/** An open-or-closed Element Plus dialog by the id its FormDialog was given (`confirm` for the confirmation). */
export const dialogOf = (wrapper: { find: (selector: string) => DOMWrapper<Element> }, id: string): DOMWrapper<Element> => wrapper.find(`.el-dialog[data-dialog="${id}"]`)
/** Whether that dialog is showing. */
export const isOpen = (dialog: { exists: () => boolean; isVisible: () => boolean }) => dialog.exists() && dialog.isVisible()
/** Answers the confirmation: its confirm button, or 取消 / 继续编辑. */
export async function answer(wrapper: { find: (selector: string) => DOMWrapper<Element> }, confirmed: boolean) {
  await dialogOf(wrapper, 'confirm').find(confirmed ? '.confirm-ok' : '.confirm-cancel').trigger('click')
  await settle()
}
