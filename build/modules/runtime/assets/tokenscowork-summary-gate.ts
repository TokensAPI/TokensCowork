/**
 * TokensCowork: the output gate on a compaction summary. A model sometimes answers the checkpoint instruction with an
 * acknowledgement ("好的", "Sure, here is…" and nothing more) or a refusal ("无法完成", "I can't help with that");
 * landed as the checkpoint, that text would replace the whole compacted span and the conversation would lose its
 * history. Such a reply is short and opens with, or consists of, an acknowledgement or a refusal; it is rejected the
 * same way the summarizer rejects an empty or truncated one, so the history stays and compaction tries again later.
 * 0.7.x guarded the same failure (runtime.compaction-summary); this keeps the cache-reusing summarization call.
 */

/** Longest text the gate judges; a real checkpoint of a compactable span is longer than this. */
export const SUMMARY_GATE_MAX_CHARS = 400

const ACKNOWLEDGEMENT = /^(?:好的|好|嗯|行|明白|明白了|收到|了解|没问题|可以|当然|ok|okay|sure|got it|understood|alright|certainly|noted|will do)(?=$|[\s,，。.!！:：;；~～-])/iu
const REFUSAL = /无法|不能完成|做不到|抱歉|对不起|很遗憾|i can(?:no|['’])t|i(?: am|['’]m) (?:sorry|unable)|unable to|cannot (?:help|assist|comply|complete)/iu

/**
 * @param text - the summary's text blocks joined.
 * @returns why the text is not a usable checkpoint, or undefined when it is.
 */
export function unusableSummaryReason(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0 || trimmed.length > SUMMARY_GATE_MAX_CHARS) return undefined
  if (ACKNOWLEDGEMENT.test(trimmed)) return 'an acknowledgement, not a checkpoint'
  if (REFUSAL.test(trimmed.slice(0, 200))) return 'a refusal, not a checkpoint'
  return undefined
}

/**
 * @param text - the summary's text blocks joined.
 * @throws an error with code `SUMMARY_REJECTED` when the text is an acknowledgement or a refusal.
 */
export function assertUsableSummary(text: string): void {
  const reason = unusableSummaryReason(text)
  if (reason === undefined) return
  const error = new Error(`summarization produced ${reason}; the history is kept`) as Error & { code?: string }
  error.code = 'SUMMARY_REJECTED'
  throw error
}
