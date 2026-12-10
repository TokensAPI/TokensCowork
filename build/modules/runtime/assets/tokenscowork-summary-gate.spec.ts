import { describe, expect, it } from 'vitest'
import { assertUsableSummary, unusableSummaryReason } from '../src/tokenscowork-summary-gate.ts'

const CHECKPOINT = [
  '## 当前进度', '- 已完成 A 模块的重构，测试全部通过。', '## 关键决定', '- 保留旧接口一版，下个版本删除。',
  '## 下一步', '- 补 B 模块的用例；更新文档。',
].join('\n')

describe('TokensCowork compaction summary gate', () => {
  it.each(['好的', '好的。', 'OK', 'Sure, here is the summary.', '收到，我来总结。', 'Understood!', '明白'])(
    'rejects the acknowledgement %j', (text) => {
      expect(unusableSummaryReason(text)).toMatch(/acknowledgement/)
      expect(() => { assertUsableSummary(text) }).toThrow(expect.objectContaining({ code: 'SUMMARY_REJECTED' }))
    })

  it.each(['抱歉，我无法完成这个任务。', '无法完成', "I can't help with that.", "I'm sorry, but I cannot comply."])(
    'rejects the refusal %j', (text) => {
      expect(unusableSummaryReason(text)).toMatch(/refusal/)
    })

  it('keeps real checkpoints, including short ones and ones that mention a refusal later', () => {
    expect(unusableSummaryReason(CHECKPOINT)).toBeUndefined()
    expect(unusableSummaryReason('summary')).toBeUndefined()
    expect(unusableSummaryReason('Okinawa trip planning: flights booked, hotel pending.')).toBeUndefined()
    expect(unusableSummaryReason(`${CHECKPOINT}\n- 用户说过：无法接受超过 3 秒的延迟。`.repeat(4))).toBeUndefined()
    expect(() => { assertUsableSummary(CHECKPOINT) }).not.toThrow()
  })
})
