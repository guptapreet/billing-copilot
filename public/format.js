// Turns the model's small markdown (paragraphs, headings, bullet lists, **bold**, `code`, [doc#section]) into plain
// data. It never makes HTML: app.js draws the data with textContent, so model output can't inject a tag or script.

const INLINE = /\*\*(.+?)\*\*|`([^`]+)`| ?\[([a-z0-9-]+#[a-z0-9-]+)\]/g;

/** "Pay **now** [refunds#x]" -> [{ text }, { bold }, { text }, { cite }] */
export function parseInline(line) {
  const parts = [];
  let end = 0;
  for (const m of line.matchAll(INLINE)) {
    if (m.index > end) parts.push({ text: line.slice(end, m.index) });
    if (m[1] !== undefined) parts.push({ bold: m[1].replaceAll("`", "") });
    else if (m[2] !== undefined) parts.push({ code: m[2] });
    else parts.push({ cite: m[3] });
    end = m.index + m[0].length;
  }
  if (end < line.length) parts.push({ text: line.slice(end) });
  return parts;
}

/** Splits an answer into { type: "p" | "h3", parts } and { type: "ul", items } blocks. */
export function parseAnswer(text) {
  const blocks = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const item = /^\s*[-*]\s+(.*)/.exec(line);
    const heading = /^#{1,6}\s+(.*)/.exec(line);
    if (item) {
      const last = blocks.at(-1);
      if (last?.type === "ul") last.items.push(parseInline(item[1]));
      else blocks.push({ type: "ul", items: [parseInline(item[1])] });
    } else if (heading) blocks.push({ type: "h3", parts: parseInline(heading[1]) });
    else blocks.push({ type: "p", parts: parseInline(line) });
  }
  return blocks;
}

/** "failedAttempts" -> "Failed attempts" */
export function label(key) {
  const words = key.replace(/([A-Z])/g, " $1").toLowerCase();
  return words[0].toUpperCase() + words.slice(1);
}
