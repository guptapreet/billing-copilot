// Starts the web app and stops it cleanly. The routes are in app.ts.
import { ask } from "./agent.js";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { pool } from "./db.js";
import { GEMINI_MODEL } from "./llm.js";
import { log } from "./log.js";
import { SEED_TODAY } from "./seedDate.js";
import { store } from "./store.js";

const config = loadConfig(process.env);
const server = createApp({ config, store, ask, log, today: SEED_TODAY });

server.listen(config.port, config.host, () =>
  log("info", "started", { url: `http://localhost:${config.port}`, production: config.production, model: GEMINI_MODEL, dailyModelCalls: config.dailyModelCalls }),
);

// Hosts send SIGTERM before replacing the app. Stop taking new requests, let running questions finish, then exit.
let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log("info", "stopping", { signal });
  // A question can take 25 s at most, and Render kills the process after 30 s, so 28 s lets every question end first.
  setTimeout(() => process.exit(1), 28_000).unref();
  server.close(async () => {
    await pool.end();
    log("info", "stopped");
    process.exit(0);
  });
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
