export type ChecklistItem = { line: number; checked: boolean; text: string };

const ITEM = /^\s*[-*+]\s+\[(?<mark>[ xX])\](?:\s+(?<text>.*))?$/;
const FENCE = /^\s{0,3}(?<fence>`{3,}|~{3,})/;

const BLOCK_START = /^(?:[-*+](?:\s|$)|1[.)]\s|#{1,6}(?:\s|$)|>|[-*_]{3,}$)/;

function continuedLabel(next: string | undefined): string {
  const text = next?.trim() ?? "";
  return FENCE.test(text) || BLOCK_START.test(text) ? "" : text;
}

export function checklistItems(body: string): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  let openFence: string | null = null;
  const lines = body.split("\n");
  for (const [line, content] of lines.entries()) {
    const fence = FENCE.exec(content)?.groups?.fence;
    if (fence !== undefined) {
      if (openFence === null) openFence = fence;
      else if (fence.startsWith(openFence)) openFence = null;
      continue;
    }
    if (openFence !== null) continue;
    const groups = ITEM.exec(content)?.groups;
    if (!groups) continue;
    const text = groups.text?.trim() || continuedLabel(lines[line + 1]);
    if (text) items.push({ line, checked: groups.mark !== " ", text });
  }
  return items;
}

export function toggleChecklistItem(body: string, line: number): string {
  const item = checklistItems(body).find((candidate) => candidate.line === line);
  if (!item) return body;
  const lines = body.split("\n");
  lines[line] = (lines[line] ?? "").replace(/\[[ xX]\]/, item.checked ? "[ ]" : "[x]");
  return lines.join("\n");
}
