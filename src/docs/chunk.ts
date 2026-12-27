// Splits a markdown doc into one chunk per heading. Policy sections are short and self-contained,
// so a heading is a better boundary than "every N characters", and it gives each citation a real name.

export interface Chunk {
  id: string; // "refunds#approval-limits"
  docTitle: string;
  section: string; // "Approval limits"; nested headings read "Parent > Child"
  content: string;
}

const MAX_CHARS = 1500; // only a safety net: a very long section would blur its embedding

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "section";

export function chunkMarkdown(docName: string, markdown: string, maxChars = MAX_CHARS): Chunk[] {
  let docTitle = docName;
  const sections: { path: string[]; lines: string[] }[] = [{ path: ["Overview"], lines: [] }]; // text above the first ##
  let parents: string[] = [];
  let inFence = false;

  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const heading = inFence ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line); // "# x" inside a code block is not a heading
    if (!heading) {
      sections[sections.length - 1].lines.push(line);
    } else if (heading[1].length === 1) {
      docTitle = heading[2];
    } else {
      parents = [...parents.slice(0, heading[1].length - 2), heading[2]];
      sections.push({ path: parents.filter(Boolean), lines: [] });
    }
  }

  const used = new Set<string>();
  const chunks: Chunk[] = [];
  for (const s of sections) {
    const text = s.lines.join("\n").trim();
    if (!text) continue;
    for (const content of splitLong(text, maxChars)) {
      // Repeated headings and split sections get -2, -3, so an id always points at exactly one chunk.
      const base = `${docName}#${s.path.map(slug).join("-")}`;
      let id = base;
      for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
      used.add(id);
      chunks.push({ id, docTitle, section: s.path.join(" > "), content });
    }
  }
  return chunks;
}

/** Packs whole paragraphs up to maxChars. A single longer paragraph stays whole: never cut a rule mid-sentence. */
function splitLong(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    const last = out[out.length - 1];
    if (last !== undefined && last.length + para.length + 2 <= maxChars) out[out.length - 1] = `${last}\n\n${para}`;
    else out.push(para);
  }
  return out;
}
