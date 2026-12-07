import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import RemoteSelect from '@/components/RemoteSelect.vue'
import FoldedList from '@/components/FoldedList.vue'
import FoldedNames from '@/components/FoldedNames.vue'
import { ElSelect } from '@/core/ui'
import { settle } from '@/core/test-support'
import { foldNames, localSearch, type PickerItem } from '@/shared/picker'

const PLUGINS: PickerItem[] = Array.from({ length: 45 }, (_, i) => ({ id: `p${i}`, label: `插件 ${String(i).padStart(2, '0')}`, detail: `@demo/p${i}` }))
let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

function mountSelect(props: Record<string, unknown> = {}) {
  const value = ref<string | number>('')
  const changes: (PickerItem | null)[] = []
  const search = vi.fn(localSearch(() => PLUGINS))
  wrapper = mount(defineComponent({
    setup: () => () => h(RemoteSelect, { modelValue: value.value, label: '选择插件', search, ...props,
      'onUpdate:modelValue': (next: string | number) => (value.value = next), onChange: (item: PickerItem | null) => changes.push(item) }),
  }), { attachTo: document.body })
  const select = wrapper.findComponent(ElSelect)
  const labels = () => select.findAll('.remote-option-label').map((node) => node.text())
  return { page: wrapper, select, value, changes, search, labels }
}
const wait = async () => {
  await new Promise((done) => setTimeout(done, 300))
  await settle()
}

describe('the one-item picker', () => {
  it('reads nothing until opened, then a page at a time with 加载更多', async () => {
    const { select, search, labels } = mountSelect()
    await settle()
    expect(search).not.toHaveBeenCalled()
    select.vm.$emit('visible-change', true)
    await settle()
    expect(search).toHaveBeenCalledWith('', 1)
    expect(labels()).toHaveLength(20)
    expect(select.find('.remote-select-count').text()).toBe('共 45 个，已列出 20 个')
    await select.find('.remote-select-more').trigger('click')
    await settle()
    expect(labels()).toHaveLength(40)
  })

  it('searches what is typed, picks one, and names the chosen one before any search', async () => {
    const { select, value, changes, labels } = mountSelect({ selected: { id: 'p7', label: '插件 07' }, modelValue: 'p7' })
    expect(labels()).toEqual(['插件 07'])
    select.props('remoteMethod')!('插件 4')
    await wait()
    expect(labels()).toEqual(['插件 07', '插件 40', '插件 41', '插件 42', '插件 43', '插件 44'])
    select.vm.$emit('update:modelValue', 'p41')
    await settle()
    expect(value.value).toBe('p41')
    expect(changes.at(-1)?.label).toBe('插件 41')
  })

  it('offers what was typed when allowed, and waits for a keyword when one is needed', async () => {
    const created = mountSelect({ allowCreate: true })
    created.select.props('remoteMethod')!('demo-large')
    await wait()
    expect(created.labels()[0]).toBe('使用「demo-large」')
    created.select.vm.$emit('update:modelValue', 'demo-large')
    await settle()
    expect(created.changes.at(-1)).toEqual({ id: 'demo-large', label: 'demo-large' })
    wrapper!.unmount()
    const keyword = mountSelect({ needsKeyword: true })
    keyword.select.vm.$emit('visible-change', true)
    await settle()
    expect(keyword.search).not.toHaveBeenCalled()
    expect(keyword.select.find('.remote-select-empty').text()).toBe('输入关键词搜索')
  })
})

describe('folded names', () => {
  it('show the first twelve, then 还有 N 个, and fold again with 收起', async () => {
    const names = Array.from({ length: 15 }, (_, i) => `名字${i + 1}`)
    wrapper = mount(FoldedList, { props: { items: names }, slots: { default: '<template #default="{ item }">{{ item }}</template>' } })
    expect(wrapper.findAll('li:not(.folded-toggle)')).toHaveLength(12)
    expect(wrapper.find('.folded-more').text()).toBe('还有 3 个')
    await wrapper.find('.folded-more').trigger('click')
    expect(wrapper.findAll('li:not(.folded-toggle)')).toHaveLength(15)
    expect(wrapper.find('.folded-more').text()).toBe('收起')
    await wrapper.find('.folded-more').trigger('click')
    expect(wrapper.findAll('li:not(.folded-toggle)')).toHaveLength(12)
  })
  it('run together with 、 in a cell, 「—」 for none, and fold in a sentence', () => {
    wrapper = mount(FoldedNames, { props: { names: ['甲', '乙', '丙'], limit: 2 } })
    expect(wrapper.text()).toBe('甲、乙还有 1 个')
    wrapper.unmount()
    wrapper = mount(FoldedNames, { props: { names: [] } })
    expect(wrapper.text()).toBe('—')
    expect(foldNames(['甲', '乙', '丙'], 2)).toBe('甲、乙 等 3 个')
    expect(foldNames([])).toBe('无')
  })
})
