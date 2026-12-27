// The model cites sections as [doc#section]. We check each id against what search really returned in this
// conversation, so a made-up citation never reaches the user.

export interface Source {
  id: string;
  doc: string;
  section: string;
  text: string;
}

const BRACKET = / ?\[([^[\]]*#[^[\]]*)\]/g;
const ID = /^[a-z0-9-]+#[a-z0-9-]+$/;

export function checkCitations(answer: string, retrieved: Source[]): { answer: string; citations: Source[]; invalid: string[] } {
  const known = new Map(retrieved.map((s) => [s.id, s]));
  const citations = new Map<string, Source>(); // a Map keeps first-cited order and removes repeats
  const invalid: string[] = [];

  const cleaned = answer.replace(BRACKET, (whole, inner: string) => {
    const ids = inner.split(/[,;]/).map((s) => s.trim().replace(/^`|`$/g, ""));
    if (!ids.every((id) => ID.test(id))) return whole; // ordinary text in brackets, e.g. "[invoice #12]"
    const good = ids.filter((id) => known.has(id));
    for (const id of good) citations.set(id, known.get(id)!);
    invalid.push(...ids.filter((id) => !known.has(id)));
    return good.map((id) => ` [${id}]`).join("");
  });
  return { answer: cleaned.trim(), citations: [...citations.values()], invalid };
}
