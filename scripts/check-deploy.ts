// Checks a running server from the outside: npm run check:deploy -- https://your-app.onrender.com
// Makes no model calls, so it costs no quota. It uses up your own request limit for one minute.
const base = process.argv[2]?.replace(/\/$/, "");
if (!base) {
  console.error("Usage: npm run check:deploy -- <url>");
  process.exit(1);
}
let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
};
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

const page = await fetch(base + "/");
check("page loads", page.status === 200);
check("security headers are set", (page.headers.get("content-security-policy") ?? "").includes("default-src 'none'") && page.headers.has("strict-transport-security"), "is NODE_ENV=production?");
check("healthz answers", (await fetch(base + "/healthz")).status === 200);
const ready = await fetch(base + "/readyz");
check("database is ready", ready.status === 200, await ready.text());

const { tenants } = await (await fetch(base + "/api/me")).json();
const cookie = (await post("/api/login", { tenantId: tenants[0].id })).headers.get("set-cookie") ?? "";
check("cookie is HttpOnly, SameSite=Strict and Secure", /HttpOnly/.test(cookie) && /SameSite=Strict/.test(cookie) && /Secure/.test(cookie), "is NODE_ENV=production?");
check("asking without a session is refused", (await post("/api/ask", { question: "hi" })).status === 401);
check("a changed tenant in the cookie is refused", (await post("/api/ask", { question: "hi" }, { cookie: cookie.split(";")[0].replace(/^sid=\d+/, "sid=999") })).status === 401);

// Pretend to be a new visitor on every request. If the limit never triggers, it can be dodged by faking that header.
// A 403 is fine too: it means the host itself refuses requests that carry a fake header.
for (const header of ["cf-connecting-ip", "x-forwarded-for", "x-real-ip"]) {
  let status = 0;
  for (let i = 1; i <= 80 && status !== 429 && status !== 403; i++) status = (await fetch(base + "/readyz", { headers: { [header]: `203.0.113.${i}` } })).status;
  check(`a fake ${header} does not dodge the rate limit`, status === 429 || status === 403, "visitors can set this header: remove CLIENT_IP_HEADER");
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
