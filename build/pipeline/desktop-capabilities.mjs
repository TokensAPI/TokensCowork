// 反查表独立于子模块签出状态。上游源码覆盖率另由构建测试按固定版本核对。
export const capabilityStates = {
  gap: '已确认缺口', fixed: '源码已修', verified: '组件通过', partial: '部分验证',
  check: '待验证', hidden: '产品关闭', changed: '产品调整',
  optional: '可选启用', upstream: '上游限制', kept: '保留登记',
}
export const capabilityKinds = { rows: '组合配置', packages: '官方包', desktop: '桌面壳' }

export function validateCapabilities(audit, product, features, entries) {
  const errors = []
  if (audit.harness !== product.harness.commit) errors.push('底座版本已变，请重新核对 DSH 原生能力')
  const points = new Set(features.chapters.flatMap(c => c.sections.flatMap(s => s.points.map(p => p.id))))
  const seen = new Set()
  for (const { title, state, entry, scope } of audit.featureAccess ?? []) {
    if (![title, state, entry, scope].every(value => value?.trim())) errors.push('功能入口登记不完整')
  }
  for (const { kind, status, title, note, links, items, result, evidence } of audit.groups) {
    if ((['gap', 'verified', 'partial'].includes(status) || result || evidence) &&
        (!result?.trim() || !evidence?.trim())) errors.push(`缺少验证结果或依据：${title}`)
    if (!Object.hasOwn(capabilityKinds, kind) || !Object.hasOwn(capabilityStates, status) ||
        !title?.trim() || !note?.trim() || !items?.length) errors.push(`原生能力登记不完整：${title}`)
    for (const item of items) {
      const key = kind + '/' + item
      if (!item.trim() || seen.has(key)) errors.push(`原生能力条目重复或为空：${key}`)
      seen.add(key)
    }
    for (const id of links) if (!points.has(id)) errors.push(`${title} 关联未知差异点 ${id}`)
  }
  for (const { id, category } of entries) {
    if (category === 'config' && id !== 'config.pin.harness' && !seen.has('rows/' + id.split('.').at(-1))) {
      errors.push(`配置变更未纳入原生能力反查：${id}`)
    }
  }
  return errors
}
