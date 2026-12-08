// City Banana: daily import of The Asunción Times event directory (https://asunciontimes.com/event-directory/).
// The site runs WordPress + EventON. Sources, in order of preference:
//   1. EventON's calendar export (ICS): every event with UID "<post id>-<repeat no.>", start/end in UTC, location, URL
//   2. schema.org Event JSON-LD on the directory page and, when missing there, on each event page:
//      venue name vs address, price text, organiser, description, image
// No HTML scraping of the listing itself. Pure code (no storage) so it runs the same in a Netlify function and in Node.
export const UA = "CityBananaEventSync/1.0 (+https://theconnectup.com/citybanana/; once a day)";
export const TAT_DIR = "https://asunciontimes.com/event-directory/";
export const TATSRC = "The Asunción Times What’s On";
const TZ = "America/Asuncion";
const FALLBACK_KEY = "63d00cd9a2";   // EventON export key printed on the directory page (read fresh each run)

const sleep = ms => new Promise(r => setTimeout(r, ms));
const slug = s => String(s).toLowerCase().normalize("NFD").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "");
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", hellip: "…" };
export const strip = s => String(s ?? "").replace(/<\/p>|<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")
  .replace(/&#(\d+);/g, (_, c) => String.fromCodePoint(+c)).replace(/&#x([0-9a-f]+);/gi, (_, c) => String.fromCodePoint(parseInt(c, 16)))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m).replace(/\s+/g, " ").trim();
// "Venue to be confirmed", "TBC", "A confirmar" = no venue yet
export const noVenue = v => !v || /^(venue )?(to be (confirmed|announced)|tb[ac]|tba|a confirmar|por confirmar|lugar a confirmar)\b/i.test(String(v).trim());

// ---------- dates: everything in Asunción time ----------
const PARTS = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const local = ms => { const p = Object.fromEntries(PARTS.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }; };
// ICS: 20261208T210000Z (UTC) or 20261208T180000 / 20261208 (floating = Asunción)
const icsMs = v => { const m = String(v || "").match(/(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?/); if (!m) return NaN;
  const utc = Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  return m[7] ? utc : utc - offsetMs(utc); };
const offsetMs = utc => { const l = local(utc), back = Date.UTC(+l.date.slice(0, 4), l.date.slice(5, 7) - 1, +l.date.slice(8, 10), +l.time.slice(0, 2), +l.time.slice(3, 5)); return back - utc; };
// JSON-LD from EventON: "2026-12-8T18:00-3:00"
const ldMs = v => { const m = String(v || "").match(/(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{2})(?:([+-])(\d{1,2}):?(\d{2}))?/); if (!m) return NaN;
  const utc = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]); if (!m[6]) return utc - offsetMs(utc);
  return utc - (m[6] === "-" ? -1 : 1) * (+m[7] * 60 + +m[8]) * 6e4; };

// ---------- ICS ----------
export function parseIcs(txt) {
  const lines = String(txt).replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/), out = []; let cur = null;
  const un = v => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
  for (const l of lines) {
    if (l === "BEGIN:VEVENT") { cur = {}; continue; } if (l === "END:VEVENT") { if (cur) out.push(cur); cur = null; continue; } if (!cur) continue;
    const i = l.indexOf(":"); if (i < 0) continue; const [name, ...params] = l.slice(0, i).split(";");
    cur[name] = un(l.slice(i + 1)); if (params.length) cur[name + ";"] = params.join(";");
  }
  return out;
}
// RRULE (rare on this site: EventON usually exports one VEVENT per repeat). Daily / weekly / monthly, with COUNT, UNTIL, INTERVAL, BYDAY.
const DAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
export function expandRule(startMs, rule, untilMs) {
  const r = Object.fromEntries(String(rule).split(";").map(x => x.split("="))), step = +(r.INTERVAL || 1), max = +(r.COUNT || 500), stop = Math.min(untilMs, r.UNTIL ? icsMs(r.UNTIL) : Infinity);
  const by = r.BYDAY ? r.BYDAY.split(",").map(d => DAYS[d.slice(-2)]) : null, out = [];
  for (let k = 0, n = 0; n < max && k < 800; k++) {
    let t; if (r.FREQ === "DAILY") t = startMs + k * step * 864e5;
    else if (r.FREQ === "WEEKLY") { if (!by) t = startMs + k * step * 7 * 864e5; else { const wk = Math.floor(k / 7), d = k % 7; if (wk % step) continue; t = startMs + (wk * 7 + d) * 864e5; if (!by.includes(new Date(t - 3 * 36e5).getUTCDay())) continue; } }
    else if (r.FREQ === "MONTHLY") { const d = new Date(startMs); d.setUTCMonth(d.getUTCMonth() + k * step); t = +d; }
    else break;
    if (t > stop) break; out.push(t); n++;
  }
  return out.length ? out : [startMs];
}

// ---------- JSON-LD ----------
export function jsonLd(html) {
  const out = [];
  for (const m of String(html).matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    let j; try { j = JSON.parse(m[1].replace(/[\n\r\t]/g, " ")); } catch { continue; }
    for (const x of [].concat(j["@graph"] || j)) if (x && x["@type"] === "Event") out.push(x);
  }
  return out;
}
const postId = x => (String(x["@id"] || "").match(/(\d+)_(\d+)/) || []).slice(1);   // "event_38434_0" -> ["38434","0"]

// ---------- one tidy record per date ----------
const TAT_ORG = "The Asunción Times";
function organiser(ld, title, desc) {
  const named = [].concat(ld?.organizer || []).map(o => strip(o?.name || o)).filter(Boolean)[0];
  if (named) return /asunci[oó]n times/i.test(named) ? TAT_ORG : named;
  if (/organi[sz]ed by the asunci[oó]n times|organizado por the asunci[oó]n times/i.test(desc) || /^the asunci[oó]n times\b/i.test(title)) return TAT_ORG;
  return "";
}
const short = (s, n = 320) => { const t = strip(s).replace(/\[\.\.\]|\[…\]/g, "…").replace(/\s*https?:\/\/\S+$/, "");
  if (t.length <= n) return t; const cut = t.slice(0, n), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > 80 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "") + "…"; };
const dmy = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const hoodFromAddress = a => (String(a).split(",").map(s => s.trim()).filter(s => s && !/asunci[oó]n|paraguay|\d/i.test(s)).pop()) || "";

export function toEvents({ ics = [], ld = [], fromMs = Date.now() - 864e5, toMs = Date.now() + 180 * 864e5 }) {
  const byKey = new Map(), byUrl = new Map();
  for (const x of ld) { const [id, n] = postId(x); if (id) byKey.set(id + "-" + (n || 0), x); if (x.url && !byUrl.has(x.url)) byUrl.set(x.url, x); }
  const rows = [];
  for (const v of ics) {
    const [, id, n] = String(v.UID || "").match(/^(\d+)-(\d+)/) || [];
    const url = v.URL || (String(v.DESCRIPTION || "").match(/https:\/\/asunciontimes\.com\/events\/[^\s]+/) || [])[0] || "";
    const x = (id && byKey.get(id + "-" + n)) || byUrl.get(url) || null;
    let s = icsMs(v.DTSTART), e = icsMs(v.DTEND || v.DTSTART); if (isNaN(s)) continue; if (isNaN(e) || e < s) e = s;
    if (x) { const ls = ldMs(x.startDate), le = ldMs(x.endDate); if (!isNaN(ls) && Math.abs(ls - s) < 36e5 * 26) { s = ls; if (!isNaN(le) && le >= ls) e = le; } }
    const starts = v.RRULE ? expandRule(s, v.RRULE, toMs) : [s];
    for (const [k, st] of starts.entries()) rows.push({ v, x, id: id || slug(v.UID || url), n: v.RRULE ? `${n || 0}r${k}` : (n || "0"), url: x?.url || url, s: st, e: st + (e - s) });
  }
  // JSON-LD events the export doesn't carry (rare): still list them
  const seen = new Set(rows.map(r => r.id + "-" + r.n));
  for (const [key, x] of byKey) if (!seen.has(key)) { const s = ldMs(x.startDate), e = ldMs(x.endDate); if (!isNaN(s)) { const [id, n] = key.split("-"); rows.push({ v: {}, x, id, n, url: x.url, s, e: isNaN(e) || e < s ? s : e }); } }

  const out = [], ids = new Set();
  for (const { v, x, id, n, url, s, e } of rows) {
    if (e < fromMs || s > toMs) continue;
    const title = strip(x?.name || v.SUMMARY); if (!title) continue;
    const loc = [].concat(x?.location || [])[0] || {}, icsLoc = strip(v.LOCATION);
    let venue = strip(loc.name || ""), addr = strip(loc.address?.streetAddress || loc.address || "");
    if (!venue && icsLoc && !noVenue(icsLoc)) { const [a0, ...rest] = icsLoc.split(/,\s*/); venue = a0; if (!addr) addr = rest.join(", "); }   // export only: "Name, Street, Hood" in one string
    if (noVenue(venue)) venue = ""; if (addr && venue && addr.startsWith(venue)) addr = addr.slice(venue.length).replace(/^[\s,]+/, "");
    const descFull = strip(x?.description || v.DESCRIPTION || ""), price = strip(x?.offers?.price || "");
    const free = /^(free|gratis)\b|entrada libre/i.test(price), org = organiser(x, title, descFull);
    const a = local(s), z = local(e), allDay = a.time === "00:00" && (z.time >= "23:59" || z.time === "00:00");
    // a multi-day run (fair, festival): one card per day; an evening that ends after midnight stays one card
    const days = []; let d = a.date;
    const lastDay = z.time <= "06:00" && z.date > a.date ? local(e - 864e5).date : z.date;
    while (d <= lastDay && days.length < 31) { days.push(d); d = local(Date.parse(d + "T12:00:00Z") + 864e5).date; }
    for (const [i, day] of days.entries()) {
      if (Date.parse(day + "T23:59:00-03:00") < fromMs) continue;
      const key = `tat-${id}-${n}${days.length > 1 ? "-d" + i : ""}`; if (ids.has(key)) continue; ids.add(key);
      out.push({ _sheet: TATSRC, _src: "tat-live", _uid: v.UID || `${id}-${n}`, _id: key, _title: title, _date: dmy(day), _time: allDay || i > 0 ? "" : a.time,
        _end: days.length > 1 || z.time >= "23:55" || z.time === a.time ? "" : z.time, _multi: days.length > 1 ? { day: i + 1, of: days.length, from: dmy(days[0]), to: dmy(days.at(-1)) } : null,
        _venue: venue, _addr: addr, _hood: hoodFromAddress(addr), _entry: free ? "" : price, _free: free, _org: org,
        _desc: short(descFull), _img: typeof x?.image === "string" ? x.image : x?.image?.url || "", _tat: url, _ticket: x?.offers?.url || url,
        _lang: "", _status: "Confirmed", _genre: "", _cat: "" });
    }
  }
  return out.sort((p, q) => (p._date.split("/").reverse().join("") + p._time).localeCompare(q._date.split("/").reverse().join("") + q._time));
}

// ---------- fetch everything (about 3 requests + a few event pages, once a day) ----------
export async function fetchTat({ fetchImpl = fetch, budgetMs = 22000, log = console.log } = {}) {
  const t0 = Date.now(), get = async (u, type = "text") => { const r = await fetchImpl(u, { headers: { "User-Agent": UA, Accept: type === "ics" ? "text/calendar,*/*" : "text/html,*/*" } });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${u}`); return r.text(); };
  const dir = await get(TAT_DIR);
  const key = (dir.match(/export-events\/[^"'?]+\?key=([0-9a-f]+)/i) || [])[1] || FALLBACK_KEY;
  let ics = [];
  try { ics = parseIcs(await get(`https://asunciontimes.com/export-events/all/?key=${key}`, "ics")); }
  catch (e) { log("ICS export failed, using the directory page only: " + e.message); }
  const ld = jsonLd(dir), have = new Set(ld.map(x => x.url)), now = Date.now();
  // upcoming events the directory page doesn't describe: read their own page for venue, price and organiser
  const missing = [...new Set(ics.filter(v => icsMs(v.DTEND || v.DTSTART) >= now - 864e5 && v.URL && !have.has(v.URL)).map(v => v.URL))];
  for (const u of missing.slice(0, 25)) {
    if (Date.now() - t0 > budgetMs) { log("time budget reached; " + missing.length + " pages wanted"); break; }
    await sleep(250); try { ld.push(...jsonLd(await get(u))); } catch (e) { log("event page skipped: " + u + " (" + e.message + ")"); }
  }
  if (!ics.length && !ld.length) throw new Error("no events found on the directory page or in the export (layout change?)");
  return { events: toEvents({ ics, ld }), stats: { ics: ics.length, ld: ld.length, pages: missing.length, ms: Date.now() - t0 } };
}

// One run: fetch, and only replace the stored list when the new one looks sane. Never wipes events.
export async function syncTat(store, { log = console.log, fetchImpl } = {}) {
  const prev = (await store.get("tat", { type: "json" }).catch(() => null)) || null, at = new Date().toISOString();
  try {
    const { events, stats } = await fetchTat({ fetchImpl, log });
    const prevN = prev?.events?.length || 0;
    if (!events.length && prevN) throw new Error("import returned 0 upcoming events (had " + prevN + "); keeping the last good list");
    const doc = { ok: true, source: TAT_DIR, fetchedAt: at, lastGoodAt: at, count: events.length, stats, events, lastError: prev?.lastError || null, lastErrorAt: prev?.lastErrorAt || null };
    await store.setJSON("tat", doc); log(`Asunción Times import: ${events.length} events (${JSON.stringify(stats)})`); return doc;
  } catch (e) {
    const doc = { ...(prev || { events: [], count: 0, lastGoodAt: null }), ok: false, fetchedAt: at, lastError: String(e.message || e), lastErrorAt: at };
    await store.setJSON("tat", doc).catch(() => {}); console.error("Asunción Times import FAILED, kept " + (prev?.events?.length || 0) + " events:", e); return doc;
  }
}
