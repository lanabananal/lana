// Scheduled once a day (09:00 UTC = 06:00 in Asunción): imports The Asunción Times event directory into Netlify Blobs.
// Run it by hand: Netlify UI → Logs & metrics → Functions → cb-tat-sync → "Run now",
// or POST https://theconnectup.com/api/cb-events?run=1 with header  x-cb-key: <CB_SYNC_KEY env var>  (see cb-events.mjs).
import { getStore } from "@netlify/blobs";
import { syncTat } from "../cb-tat.mjs";

export default async () => { await syncTat(getStore({ name: "cb-events", consistency: "strong" })); };

export const config = { schedule: "0 9 * * *" };
