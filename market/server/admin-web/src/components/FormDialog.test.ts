import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import FormDialog from '@/components/FormDialog.vue'
import FormField from '@/components/FormField.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { ElInput } from '@/core/ui'
import { fieldError, positiveId } from '@/core/form'
import { answer, dialogOf, isOpen, settle } from '@/core/test-support'

let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

/** A dialog with a required name (≤ 5 characters) and an id, as a page writes one. */
async function mountDialog({ dirty = false, pending = false } = {}) {
  const open = ref(true), name = ref(''), id = ref(''), submitted = ref(0)
  wrapper = mount(defineComponent({
    setup: () => () => [
      h(FormDialog, { open: open.value, id: 'sample', title: '示例', closeLabel: '关闭示例', dirty, pending, onSubmit: () => submitted.value++, onClose: () => (open.value = false) }, {
        default: () => [
          h(FormField, { label: '名称', for: 'sample-name', value: name.value, required: true, max: 5 }, () => h(ElInput, { id: 'sample-name', modelValue: name.value, 'onUpdate:modelValue': (v: string) => (name.value = v) })),
          h(FormField, { label: '组织 ID', for: 'sample-id', value: id.value, check: positiveId('组织 ID'), hint: '可不填' }, () => h(ElInput, { id: 'sample-id', modelValue: id.value, 'onUpdate:modelValue': (v: string) => (id.value = v) })),
        ],
        footer: () => h('span', { class: 'sample-note' }, '下一步：上架'),
      }),
      h(ConfirmDialog),
    ],
  }), { attachTo: document.body })
  await settle()
  return { page: wrapper, open, name, id, submitted }
}

describe('the field rules', () => {
  it('read the value trimmed, then required, length, pattern and their own check', () => {
    expect(fieldError('  ', { label: '名称', required: true })).toBe('请填写名称')
    expect(fieldError('', { label: '备注', max: 3 })).toBe('')
    expect(fieldError(' 一二三 ', { label: '备注', max: 3 })).toBe('')
    expect(fieldError('一二三四', { label: '备注', max: 3 })).toBe('备注最多 3 个字符')
    expect(fieldError('ab', { label: 'ID', pattern: /^[0-9]+$/u, patternMessage: '只能是数字' })).toBe('只能是数字')
    expect(fieldError('0', { label: '组织 ID', check: positiveId('组织 ID') })).toBe('组织 ID须为正整数')
    expect(fieldError(7, { label: '组织 ID', check: positiveId('组织 ID') })).toBe('')
  })
})

describe('the edit dialog', () => {
  it('shows each mistake under its field, focuses the first, and sends nothing until they are fixed', async () => {
    const { page, name, id, submitted } = await mountDialog()
    const dialog = dialogOf(page, 'sample')
    expect(dialog.find('label[for="sample-name"]').classes()).toContain('required')
    expect(dialog.find('label[for="sample-id"]').classes()).not.toContain('required')
    id.value = 'x'
    await settle()
    await dialog.find('form').trigger('submit')
    expect(dialog.findAll('.field-error').map((node) => node.text())).toEqual(['请填写名称', '组织 ID须为正整数'])
    expect(document.activeElement?.id).toBe('sample-name')
    expect(submitted.value).toBe(0)
    // A change clears that field's message.
    name.value = '一二三四五六'
    await settle()
    expect(dialog.findAll('.field-error').map((node) => node.text())).toEqual(['组织 ID须为正整数'])
    await dialog.find('form').trigger('submit')
    expect(dialog.findAll('.field-error').map((node) => node.text())).toEqual(['名称最多 5 个字符', '组织 ID须为正整数'])
    name.value = '  示例  '
    id.value = '12'
    await settle()
    await dialog.find('form').trigger('submit')
    expect(submitted.value).toBe(1)
  })

  it('asks before closing when it holds changes, and stays open when told to keep editing', async () => {
    const { page, open } = await mountDialog({ dirty: true })
    const dialog = dialogOf(page, 'sample')
    await dialog.find('.dialog-cancel').trigger('click')
    await settle()
    expect(dialogOf(page, 'confirm').find('.confirm-title').text()).toBe('放弃未保存的修改？')
    await answer(page, false)
    expect(open.value).toBe(true)
    await dialog.find('.btn-close').trigger('click')
    await settle()
    await answer(page, true)
    expect(open.value).toBe(false)
  })

  it('opens again without the messages it showed last time', async () => {
    const { page, open } = await mountDialog()
    const dialog = dialogOf(page, 'sample')
    await dialog.find('form').trigger('submit')
    expect(dialog.findAll('.field-error')).toHaveLength(1)
    await dialog.find('.dialog-cancel').trigger('click')
    await settle()
    expect(open.value).toBe(false)
    // The draft is unchanged (still empty), so only the reopening can clear the message.
    open.value = true
    await settle()
    expect(dialogOf(page, 'sample').findAll('.field-error')).toHaveLength(0)
  })

  it('closes at once without changes', async () => {
    const { page, open } = await mountDialog()
    await dialogOf(page, 'sample').find('.dialog-cancel').trigger('click')
    await settle()
    expect(isOpen(dialogOf(page, 'confirm'))).toBe(false)
    expect(open.value).toBe(false)
  })

  it('keeps 取消 and the save button together after the page\'s note, and disables both while saving', async () => {
    const { page } = await mountDialog({ pending: true })
    const footer = dialogOf(page, 'sample').find('.dialog-footer')
    expect(footer.find('.dialog-footer-note').text()).toBe('下一步：上架')
    expect(footer.find('.dialog-footer-actions').findAll('button').map((button) => button.text())).toEqual(['取消', '保存'])
    expect(footer.find('.dialog-submit').attributes('disabled')).toBeDefined()
    expect(footer.find('.dialog-cancel').attributes('disabled')).toBeDefined()
  })
})
