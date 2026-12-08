// GET  /api/cb-events          -> the last good import of The Asunción Times events (JSON), cached 30 min at the edge.
//                                  If nothing was imported in the last 26 h it runs the import first.
// GET  /api/cb-events?status=1 -> when it last ran, how many events, last error (no events)
// POST /api/cb-events?run=1    -> run the import now; needs header x-cb-key equal to the CB_SYNC_KEY environment variable
import { getStore } from "@netlify/blobs";
import { syncTat } from "../cb-tat.mjs";

const json = (body, status = 200, cache = "no-store") => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache } });

export default async req => {
  const url = new URL(req.url), store = getStore({ name: "cb-events", consistency: "strong" });
  if (req.method === "POST" && url.searchParams.has("run")) {
    const key = globalThis.Netlify?.env?.get?.("CB_SYNC_KEY") ?? process.env.CB_SYNC_KEY;
    if (!key || req.headers.get("x-cb-key") !== key) return json({ error: "forbidden" }, 403);
    const doc = await syncTat(store); return json({ ok: doc.ok, count: doc.count, fetchedAt: doc.fetchedAt, lastError: doc.lastError });
  }
  if (req.method !== "GET") return json({ error: "GET only" }, 405);
  let doc = await store.get("tat", { type: "json" }).catch(() => null);
  // first visit after a deploy, or the daily job hasn't run for 26 h: run it once here (still about one run a day)
  if (!doc || Date.now() - Date.parse(doc.fetchedAt || 0) > 26 * 36e5) doc = await syncTat(store);
  if (!doc) return json({ ok: false, events: [], note: "not imported yet" }, 200, "public, max-age=300");
  if (url.searchParams.has("status")) { const { events, ...rest } = doc; return json(rest); }
  return json({ ok: doc.ok, fetchedAt: doc.fetchedAt, lastGoodAt: doc.lastGoodAt, count: doc.count, events: doc.events }, 200, "public, max-age=600, s-maxage=1800");
};

export const config = { path: "/api/cb-events" };
