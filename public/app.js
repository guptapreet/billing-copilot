import { label, parseAnswer } from "./format.js";

const app = document.getElementById("app");
const who = document.getElementById("who");
const switchButton = document.getElementById("switch");

const SAMPLES = {
  "Customer data": ["Who failed payment twice or more this month?", "UPI vs card revenue last quarter?", "Which trials end this week?"],
  "Billing policy": ["How does proration work on a trial upgrade?", "How long does a UPI refund take?"],
  "Both together": ["How many subscriptions are past due, and what happens after the last retry?"],
};
const TOOL_NAMES = {
  getFailedPayments: "Looked up failed payments",
  getSubscriptionsByStatus: "Looked up subscriptions",
  getRevenueSummary: "Added up revenue",
  searchBillingDocs: "Searched the billing docs",
};

/** Builds an element. Strings become text nodes, so nothing from the server or the model is ever read as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c !== null && c !== undefined));
  return node;
}

class ApiError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.code = data?.code; this.requestId = data?.requestId; }
}

async function api(path, body, signal) {
  let res;
  try {
    res = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal } : { signal });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new ApiError("Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null); // a proxy may answer with an HTML error page
  if (!res.ok || !data) throw new ApiError(data?.error ?? "The server isn't answering properly. Please try again.", res.status, data);
  return data;
}

// ---------- pages ----------

let running = null; // the AbortController of the question being answered, if any

async function start(notice) {
  running?.abort();
  try {
    const me = await api("/api/me");
    switchButton.hidden = !me.tenant;
    const date = new Date(me.today).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    who.textContent = me.tenant ? `${me.tenant.name}, data as of ${date}` : "";
    if (me.tenant) showChat(me.tenant);
    else showSignIn(me.tenants, notice);
  } catch (err) {
    app.replaceChildren(errorBox(err, () => start()));
  }
}

function showSignIn(tenants, notice) {
  const message = el("p", { className: "error", role: "alert" }, notice ?? "");
  const signIn = async (id) => {
    try {
      await api("/api/login", { tenantId: id });
      await start();
    } catch (err) {
      message.textContent = err.message;
    }
  };
  app.replaceChildren(
    el("section", { className: "intro" },
      el("h2", {}, "Ask billing questions in plain English"),
      el("p", {}, "An AI agent for support teams at subscription companies. It looks up the numbers in Postgres, finds the rule in the policy docs, and shows where each answer came from."),
      el("ul", {},
        el("li", {}, "It can only read data, through four fixed tools. It never writes its own SQL."),
        el("li", {}, "The server decides which company you can see, not the model."),
        el("li", {}, "If the docs don't cover a question, it should say so instead of guessing."),
      ),
    ),
    el("h2", {}, "Pick a company to sign in"),
    el("p", {}, "You will only see that company's billing data. This demo has no passwords."),
    el("div", { className: "companies" }, tenants.map((t) => el("button", { type: "button", onclick: () => signIn(t.id) }, t.name))),
    message,
  );
}

function showChat(tenant) {
  const input = el("input", { id: "q", name: "question", placeholder: "Ask a billing question", autocomplete: "off", maxLength: 500, enterKeyHint: "send" });
  const button = el("button", { className: "primary" }, "Ask");
  // role="log" makes screen readers read out new answers as they arrive.
  const log = el("div", { id: "log", role: "log" });
  log.setAttribute("aria-label", "Conversation");
  const form = el("form", {}, el("label", { htmlFor: "q", className: "sr-only" }, "Your question"), input, button);
  const welcome = el("div", {},
    el("h2", {}, `Ask about billing at ${tenant.name}`),
    el("p", {}, "Answers come from billing records and policy docs, with the evidence shown. Each question is answered on its own."),
    el("div", { className: "samples" }, Object.entries(SAMPLES).map(([title, questions]) =>
      el("section", {}, el("h3", {}, title), questions.map((q) => el("button", { type: "button", onclick: () => askQuestion(q) }, q))))),
  );

  // Not on touch screens, where it would open the keyboard over the page.
  const focusInput = () => matchMedia("(pointer: fine)").matches && input.focus({ preventScroll: true });

  async function askQuestion(question) {
    if (running) return;
    const controller = (running = new AbortController());
    welcome.hidden = true;
    button.textContent = "Stop";
    focusInput(); // the sample button that was clicked is hidden now
    const seconds = el("span", { ariaHidden: "true" }); // hidden from screen readers, or they would read every tick
    const box = el("article", { className: "answer" }, el("p", { className: "muted" }, "Looking this up… ", seconds));
    log.append(el("p", { className: "question" }, question), box);
    box.scrollIntoView({ block: "nearest" });
    const began = Date.now();
    const ticker = setInterval(() => (seconds.textContent = `${Math.round((Date.now() - began) / 1000)} s`), 1000);
    try {
      box.replaceChildren(...renderAnswer(await api("/api/ask", { question }, controller.signal)));
    } catch (err) {
      if (err.status === 401) return void start(err.message);
      if (err.name === "AbortError") box.replaceChildren(el("p", { className: "muted" }, "Stopped."));
      else box.replaceChildren(errorBox(err, () => askQuestion(question)));
    } finally {
      clearInterval(ticker);
      if (running === controller) running = null;
      button.textContent = "Ask";
    }
    box.scrollIntoView({ block: "nearest" });
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    if (running) return running.abort(); // the button says "Stop" now; the server stops working on it too
    const question = input.value.trim();
    if (!question) return;
    input.value = "";
    askQuestion(question);
  };
  app.replaceChildren(welcome, log, form);
  focusInput();
}

// ---------- pieces ----------

function errorBox(err, retry) {
  return el("div", { role: "alert" },
    el("p", { className: "error" }, err.message),
    err.requestId ? el("p", { className: "muted" }, `Reference: ${err.requestId}`) : null,
    err.code === "daily_limit" ? null : el("button", { type: "button", onclick: retry }, "Try again"));
}

function renderAnswer({ answer, citations, trace, usage, ms }) {
  const sources = citations.map((c, i) => el("details", {}, el("summary", {}, `${i + 1}. ${c.doc}: ${c.section}`), el("p", {}, c.text)));

  // The server already removed ids that search never returned, so every number has a source to open.
  const inline = (parts) => parts.map((p) => {
    if (p.bold) return el("strong", {}, p.bold);
    if (p.code) return el("code", {}, p.code);
    if (!p.cite) return p.text;
    const i = citations.findIndex((c) => c.id === p.cite);
    if (i < 0) return null;
    const open = () => { sources[i].open = true; sources[i].firstChild.focus(); };
    return el("button", { type: "button", className: "cite", ariaLabel: `Source ${i + 1}: ${citations[i].doc}, ${citations[i].section}`, onclick: open }, String(i + 1));
  });
  const blocks = parseAnswer(answer).map((b) => (b.type === "ul" ? el("ul", {}, b.items.map((parts) => el("li", {}, inline(parts)))) : el(b.type, {}, inline(b.parts))));

  return [
    ...blocks,
    sources.length ? el("section", { className: "evidence" }, el("h3", {}, "Sources"), sources) : null,
    trace.length ? el("section", { className: "evidence" }, el("h3", {}, "How it got this"), trace.map(renderStep)) : null,
    el("p", { className: "muted" }, `${(ms / 1000).toFixed(1)} s, ${usage.modelCalls} chat model calls, ${(usage.inputTokens + usage.outputTokens).toLocaleString("en-IN")} tokens`),
  ].filter(Boolean);
}

/** One tool call: what was asked for, and the rows that came back, so the answer can be checked. */
function renderStep({ tool, input, ok, result }) {
  const inputs = Object.entries(input ?? {}).map(([k, v]) => `${label(k)}: ${v}`).join(", ");
  const summary = el("summary", {}, `${ok ? "✓" : "✗"} ${TOOL_NAMES[tool] ?? tool}`, ok ? "" : " (failed)");
  const details = el("details", {}, summary, el("p", {}, el("code", {}, tool), ` ${inputs}`));
  if (!ok) details.append(el("p", { className: "error" }, String(result)));
  else if (tool === "searchBillingDocs") details.append(el("p", {}, result.sections.length ? `Found: ${result.sections.map((s) => `${s.doc}, ${s.section}`).join("; ")}` : "Nothing relevant found."));
  else {
    const rows = Object.values(result).find(Array.isArray) ?? [];
    details.append(rows.length ? table(rows, input) : el("p", {}, "No matching rows."));
  }
  return details;
}

function table(rows, input) {
  const keys = Object.keys(rows[0]).filter((k) => !k.endsWith("Paise")); // the same amounts are there in rupees
  // Focusable, so keyboard users can scroll a wide table sideways.
  const scroll = el("div", { className: "scroll", tabIndex: 0, role: "region", ariaLabel: "Rows returned" });
  scroll.append(el("table", {},
    el("thead", {}, el("tr", {}, keys.map((k) => el("th", { scope: "col" }, label(k === "key" ? input.groupBy : k))))),
    el("tbody", {}, rows.map((r) => el("tr", {}, keys.map((k) => el("td", {}, String(r[k] ?? ""))))))));
  return scroll;
}

switchButton.onclick = async () => {
  await api("/api/logout", {}).catch(() => {}); // if it fails, start() still shows the real state
  start();
};
start();
