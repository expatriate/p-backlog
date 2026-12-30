export type ChecklistItem = { line: number; checked: boolean; text: string };

const ITEM = /^\s*[-*+]\s+\[(?<mark>[ xX])\](?:\s+(?<text>.*))?$/;
const FENCE = /^\s{0,3}(?<fence>`{3,}|~{3,})(?<info>[^\n]*)$/;

const BLOCK_START = /^(?:[-*+](?:\s|$)|1[.)]\s|#{1,6}(?:\s|$)|>|[-*_]{3,}$)/;

function openingFence(text: string): string | undefined {
  const groups = FENCE.exec(text)?.groups;
  if (groups?.fence?.startsWith("`") && groups.info?.includes("`")) return undefined;
  return groups?.fence;
}

function continuedLabel(next: string | undefined): string {
  const text = next?.trim() ?? "";
  return openingFence(text) !== undefined || BLOCK_START.test(text) ? "" : text;
}

export function checklistItems(body: string): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  let openFence: string | null = null;
  const lines = body.split("\n");
  for (const [line, content] of lines.entries()) {
    if (openFence !== null) {
      const closing = FENCE.exec(content)?.groups;
      if (closing?.fence?.startsWith(openFence) && !closing.info?.trim()) openFence = null;
      continue;
    }
    openFence = openingFence(content) ?? null;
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
