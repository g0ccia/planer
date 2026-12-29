// Kurzbefehle vom iPhone.
// 1) a=aufgabe|termin|notiz|habit|handschrift|journal: meldet eine Aktion an, die die Web-App beim nächsten Öffnen ausführt
//    (webapp:// öffnet die Web-App nur, ohne Adresse oder #, deshalb dieser Umweg). Schreibt nur config/pending.
// 2) a=fund (seit 28.12.2026, POST aus dem Teilen-Menü): legt PDF, Bild, Link oder Text als Fundstück an (Notiz unter „Fundstücke“).
// 3) a=gedanke (seit 29.12.2026, POST mit diktiertem Text, z. B. von der Apple Watch): Zettel im Journal von heute oder, wenn der Text
//    mit „Aufgabe“ anfängt, eine Aufgabe.
// Der Schlüssel darf nur anlegen, nichts lesen, ändern oder löschen. Zugang über einen eigenen Schlüssel (SHA-256 in
// private.shortcut_tokens), als ?k=… oder Kopfzeile x-kurzbefehl; zum Testen auch mit einem Sitzungsschlüssel von Claude.
import { createClient } from "npm:@supabase/supabase-js@2";
import { ausText, erkenne, kopf, oeffentlich, sniff, titelAus, type Stueck } from "./fund.ts";
import { deute, lesen, ortszeit } from "./gedanke.ts";
import { r2put, r2ready } from "./r2.ts";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const ACTS = new Set(["aufgabe", "termin", "notiz", "habit", "handschrift", "journal"]);
const WURZEL = "notiz-fundstuecke";
const MAX = 45 * 1024 * 1024;

function text(s: string, status = 200) {
  return new Response(s, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}
const hex = () => crypto.randomUUID().replace(/-/g, "");

async function lies(r: Response, max: number) {
  const out: Uint8Array[] = [];
  let n = 0;
  const rd = r.body!.getReader();
  while (true) {
    const { done, value } = await rd.read();
    if (done) break;
    out.push(value);
    n += value.byteLength;
    if (n >= max) { await rd.cancel(); break; }
  }
  const b = new Uint8Array(n);
  let o = 0;
  for (const x of out) { b.set(x, o); o += x.byteLength; }
  return b;
}
/* Weiterleitungen selbst verfolgen, damit auch das Ziel eine öffentliche Adresse sein muss */
async function hole(u: string, max: number, accept: string) {
  let url = u;
  for (let i = 0; i < 6; i++) {
    if (!oeffentlich(url)) return null;
    const r = await fetch(url, {
      redirect: "manual", signal: AbortSignal.timeout(8000),
      headers: { accept, "accept-language": "de-DE,de;q=0.9", "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" },
    });
    const loc = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && loc) { await r.body?.cancel(); url = new URL(loc, url).href; continue; }
    if (!r.ok || !r.body) { await r.body?.cancel(); return null; }
    return { url, type: (r.headers.get("content-type") || "").split(";")[0].toLowerCase(), body: await lies(r, max) };
  }
  return null;
}
/* Link: Überschrift, Kurztext und Vorschaubild holen, wenn die Seite sie hergibt (klappt es nicht, bleibt der nackte Link) */
async function linkInfo(s: Extract<Stueck, { art: "link" }>, probe = false): Promise<{ s: Stueck; bild: string | null }> {
  let bild: string | null = null;
  try {
    if (!s.bild) {
      const p = await hole(s.url, 700000, "text/html,application/pdf,image/*;q=0.9,*/*;q=0.5");
      if (p && /^(application\/pdf|image\/)/.test(p.type)) {
        /* Link direkt auf eine Datei: die Datei selbst holen */
        const f = await hole(s.url, MAX, "*/*");
        if (f && f.body.byteLength < MAX) return { s: { art: "datei", name: decodeURIComponent(new URL(f.url).pathname.split("/").pop() || ""), type: f.type, body: f.body }, bild: null };
      } else if (p) {
        const m = kopf(new TextDecoder().decode(p.body), p.url);
        s = { ...s, titel: m.titel || s.titel, bild: m.bild, text: m.text };
      }
    }
    if (s.bild) {
      const b = await hole(s.bild, 6000000, "image/*");
      const ty = b ? sniff(b.body, b.type, "") : "";
      if (b && /^image\/(png|jpeg|gif|webp)$/.test(ty) && b.body.byteLength > 1500 && b.body.byteLength < 6000000) {
        bild = hex();
        if (!probe) await r2put(bild, b.body, ty);
      }
    }
  } catch { bild = null; }
  return { s, bild };
}
async function anlegen(st0: Stueck, warum: string) {
  let st = st0, bild: string | null = null;
  if (st.art === "link") ({ s: st, bild } = await linkInfo(st));
  const now = new Date().toISOString(), id = "fund-" + hex().slice(0, 12);
  const fund: Record<string, unknown> = { v: 1, at: now };
  const it: Record<string, unknown> = {
    kind: "notiz", title: "", emoji: "", date: null, start: null, end: null, est: null, until: null, tags: [], note: warum || "",
    parent: WURZEL, order: Math.floor(Date.now() / 1000), done: false, attachments: [], fund, createdAt: now, updatedAt: now, source: "teilen",
  };
  if (st.art === "datei") {
    const aid = hex(), pdf = st.type === "application/pdf";
    await r2put(aid, st.body, st.type);
    const name = st.name || (pdf ? "Dokument.pdf" : /^image\//.test(st.type) ? "Bild" : "Datei");
    it.attachments = [{ id: aid, name, type: st.type, size: st.body.byteLength }];
    it.title = titelAus(name) || (pdf ? "PDF" : /^image\//.test(st.type) ? "Bild" : name);
    if (!titelAus(name)) fund.namenlos = true;
  } else if (st.art === "link") {
    fund.url = st.url;
    it.title = st.titel || new URL(st.url).hostname.replace(/^www\./, "");
    if (st.text) fund.text = st.text;
    if (bild) fund.t = bild;
  } else {
    it.title = st.text.split("\n")[0].slice(0, 80);
    it.note = (warum ? warum + "\n\n" : "") + st.text;
    fund.nurText = true;
  }
  const r = await sb.from("docs").insert({ path: "items/" + id, data: it });
  if (r.error) throw new Error(r.error.message);
  return String(it.title);
}
async function fund(req: Request, u: URL, probe: boolean) {
  if (req.method !== "POST") return text("Bitte mit POST schicken: Methode auf „POST“ stellen.", 405);
  if (!r2ready) return text("Der Dateispeicher ist gerade nicht erreichbar.", 503);
  if (Number(req.headers.get("content-length") || 0) > MAX) return text("Zu groß: höchstens 45 MB.", 413);
  const list: Stueck[] = [], ct = req.headers.get("content-type") || "";
  let warum = "";
  const nimm = (s: Stueck | null) => { if (s && list.length < 10) list.push(s); };
  if (/multipart\/form-data/i.test(ct)) {
    for (const [k, v] of await req.formData()) {
      if (typeof v !== "string") nimm(erkenne(v.name, v.type, new Uint8Array(await v.arrayBuffer())));
      else if (k === "warum") warum = v.trim().slice(0, 2000);
      else nimm(ausText(v));
    }
  } else {
    const b = new Uint8Array(await req.arrayBuffer());
    if (/application\/json/i.test(ct)) {
      const o = JSON.parse(new TextDecoder().decode(b));
      for (const v of Object.values(o)) if (typeof v === "string") nimm(ausText(v));
    } else nimm(erkenne(u.searchParams.get("n") || "", ct, b));
  }
  if (!list.length) return text("Es kam nichts an. Prüf im Kurzbefehl, ob bei „datei“ die Kurzbefehleingabe steht.", 400);
  /* Derselbe Link als Datei und als Text: nur einmal */
  const seen = new Set<string>(), uniq = list.filter((s) => s.art !== "link" || !seen.has(s.url) && !!seen.add(s.url));
  if (probe) {
    /* nur für Claude zum Testen: zeigen, was erkannt würde, ohne etwas anzulegen */
    const o = [];
    for (const s of uniq) { const x = s.art === "link" ? (await linkInfo(s, true)).s : s; o.push(x.art === "datei" ? { ...x, body: x.body.byteLength } : x); }
    return text(JSON.stringify(o));
  }
  const w = await sb.from("docs").select("path").eq("path", "items/" + WURZEL).maybeSingle();
  if (!w.error && !w.data) {
    const now = new Date().toISOString();
    await sb.from("docs").upsert({ path: "items/" + WURZEL, data: { kind: "notiz", title: "Fundstücke", emoji: "🧲", date: null, start: null, end: null, est: null, until: null, tags: ["Me"], note: "", parent: null, order: 50, done: false, attachments: [], createdAt: now, updatedAt: now, source: "teilen" } }, { onConflict: "path", ignoreDuplicates: true });
  }
  const ti: string[] = [];
  for (const s of uniq) ti.push(await anlegen(s, warum));
  return text(ti.length === 1 ? `Im Planer: ${ti[0]}` : `Im Planer: ${ti.length} Fundstücke`);
}

async function gedanke(req: Request, probe: boolean) {
  if (req.method !== "POST") return text("Bitte mit POST schicken: Methode auf „POST“ stellen.", 405);
  const jetzt = new Date(), now = jetzt.toISOString(), { ds, hm } = ortszeit(jetzt);
  const g = deute(await lesen(req), ds);
  if (!g) return text("Es kam kein Text an. Prüf im Kurzbefehl, ob beim Feld „Diktierter Text“ steht.", 400);
  if (probe) return text(JSON.stringify(g));
  if (g.art === "aufgabe") {
    const r = await sb.from("docs").insert({ path: `items/${g.ds}-gesprochen-${hex().slice(0, 6)}`, data: {
      kind: "aufgabe", title: g.titel, emoji: "", date: g.ds, start: null, end: null, est: null, until: null, tags: [], note: "",
      parent: null, order: Math.floor(Date.now() / 1000) % 100000, done: false, doneAt: null, attachments: [], createdAt: now, updatedAt: now, source: "gesprochen",
    } });
    if (r.error) throw new Error(r.error.message);
    return text(`Aufgabe für ${g.wort}: ${g.titel}`);
  }
  const path = "pkal/t-" + ds;
  /* Gibt es das Journal-Gespräch von heute noch nicht, leer anlegen; dann den Zettel hineinmischen */
  const a = await sb.from("docs").upsert({ path, data: { v: 1, kind: "journal-talk", date: ds, talk: {}, createdAt: now } }, { onConflict: "path", ignoreDuplicates: true });
  if (a.error) throw new Error(a.error.message);
  const u = await sb.rpc("doc_update", { p_path: path, p_patch: {
    talk: { ["d-" + Date.now().toString(36)]: { text: g.text, at: now, kind: "diktat", label: `Gesprochen ${hm}` } }, updatedAt: now,
  } });
  if (u.error) throw new Error(u.error.message);
  return text("Steht im Journal.");
}

Deno.serve(async (req: Request) => {
  const u = new URL(req.url), act = (u.searchParams.get("a") || "").toLowerCase();
  const k = u.searchParams.get("k") || req.headers.get("x-kurzbefehl"), ct = req.headers.get("x-claude-token");
  let frei = false, claude = false;
  if (k && k.length >= 32) { const ok = await sb.rpc("shortcut_token_ok", { t: k }); frei = !ok.error && ok.data === true; }
  if (!frei && (act === "fund" || act === "gedanke") && ct && ct.length >= 32) { const ok = await sb.rpc("claude_token_ok", { t: ct }); frei = claude = !ok.error && ok.data === true; }
  if (!frei) return text("forbidden", 403);
  if (act === "fund") {
    try { return await fund(req, u, claude && u.searchParams.has("probe")); } catch (e) { return text("Das hat nicht geklappt: " + String((e as Error)?.message || e).slice(0, 200), 500); }
  }
  if (act === "gedanke") {
    try { return await gedanke(req, claude && u.searchParams.has("probe")); } catch (e) { return text("Das hat nicht geklappt: " + String((e as Error)?.message || e).slice(0, 200), 500); }
  }
  if (!ACTS.has(act)) return text("unbekannte Aktion", 400);
  const r = await sb.from("docs").upsert({ path: "config/pending", data: { act, at: new Date().toISOString() } });
  if (r.error) return text("Fehler: " + r.error.message, 500);
  return text("ok");
});
