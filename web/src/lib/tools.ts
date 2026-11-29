import { isAskTool, type Item, type Question } from '../../../shared/protocol.ts';

export { toolLine, type ToolLine } from '../../../shared/toolline.ts';

/** The questions of an ask_person call, to draw it as a question (QuestionItem); null for any other tool, or input that arrived clipped. */
export function askQuestions(item: Extract<Item, { kind: 'tool' }>): Question[] | null {
  if (!isAskTool(item.name)) return null;
  const qs = (item.input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(qs) || qs.length === 0) return null;
  const ok = qs.every((q) => q && typeof q.question === 'string' && Array.isArray(q.options) && q.options.every((o: unknown) => typeof (o as { label?: unknown })?.label === 'string'));
  return ok ? (qs as Question[]) : null;
}
