// Schnittstelle nur für Claude: Anhänge hoch- und herunterladen, Dokumente in einem Rutsch schreiben, Sicherung ziehen.
// Zugang über einen Sitzungsschlüssel, dessen SHA-256 Claude vorher über den Connector in private.claude_tokens hinterlegt.
// Seit 29.11.2026 liegen die Anhänge in Cloudflare R2 (Bucket planer-anhaenge, EU). Der alte Supabase-Bucket "anhaenge"
// bleibt als Rückfall erhalten: get liest dort, wenn R2 die Datei nicht hat; put schreibt nur dorthin, solange R2 fehlt.
import { createClient } from "npm:@supabase/supabase-js@2";
import { okId, r2del, r2get, r2head, r2list, r2put, r2ready, r2sign } from "./r2.ts";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const OLD = "anhaenge";
const KEEP_DAYS = 30;

function json(o: unknown, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

async function allowed(t: string | null) {
  if (!t || t.length < 32) return false;
  const { data, error } = await sb.rpc("claude_token_ok", { t });
  return !error && data === true;
}
async function backupAllowed(k: string | null) {
  if (!k || k.length < 32) return false;
  const { data, error } = await sb.rpc("backup_key_ok", { k });
  return !error && data === true;
}

async function dumpDocs() {
  const out: unknown[] = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await sb.from("docs").select("path,data,updated_at").order("path").range(off, off + 999);
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

// Eine Datei aus dem alten Supabase-Bucket nach R2 kopieren.
async function copyOne(id: string) {
  const { data, error } = await sb.storage.from(OLD).download(id);
  if (error || !data) return { id, error: error?.message || "nicht im alten Speicher" };
  const type = data.type || "application/octet-stream";
  const buf = new Uint8Array(await data.arrayBuffer());
  await r2put(id, buf, type);
  return { id, bytes: buf.byteLength, type };
}

async function backup() {
  const rows = await dumpDocs();
  const gz = await new Response(new Blob([JSON.stringify(rows)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
  const day = new Date().toISOString().slice(0, 10);
  const key = `sicherung/docs-${day}.json.gz`;
  await r2put(key, new Uint8Array(gz), "application/gzip");
  const cut = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString().slice(0, 10);
  const removed: string[] = [];
  for (const o of await r2list("sicherung/")) {
    const d = /docs-(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(o.name)?.[1];
    if (d && d < cut) { await r2del(o.name); removed.push(o.name); }
  }
  return { key, rows: rows.length, bytes: gz.byteLength, removed };
}

Deno.serve(async (req: Request) => {
  const u = new URL(req.url);
  const a = u.searchParams.get("a");
  const id = u.searchParams.get("id");
  if (a === "backup" && (await backupAllowed(req.headers.get("x-backup-key")))) {
    try { return json(await backup()); } catch (e) { return json({ error: String(e) }, 500); }
  }
  if (!(await allowed(req.headers.get("x-claude-token")))) return json({ error: "forbidden" }, 403);
  try {
    if (a === "put" && id && req.method === "POST") {
      if (!okId(id)) return json({ error: "bad id" }, 400);
      const ct = req.headers.get("content-type") || "application/octet-stream";
      const body = new Uint8Array(await req.arrayBuffer());
      if (r2ready) await r2put(id, body, ct);
      else {
        const { error } = await sb.storage.from(OLD).upload(id, body, { contentType: ct, upsert: true });
        if (error) return json({ error: error.message }, 500);
      }
      return json({ id, contentType: ct, sizeBytes: body.byteLength, store: r2ready ? "r2" : "supabase" });
    }
    if (a === "get" && id) {
      if (r2ready && (okId(id) || /^sicherung\/docs-\d{4}-\d{2}-\d{2}\.json\.gz$/.test(id))) {
        const r = await r2get(id);
        if (r) return new Response(r.body, { headers: { "content-type": r.headers.get("content-type") || "application/octet-stream" } });
      }
      const { data, error } = await sb.storage.from(OLD).download(id);
      if (error || !data) return json({ error: error?.message || "not found" }, 404);
      return new Response(data, { headers: { "content-type": data.type || "application/octet-stream" } });
    }
    if (a === "list") {
      if (r2ready && u.searchParams.get("src") !== "supabase") return json(await r2list(u.searchParams.get("prefix") || ""));
      const out: unknown[] = [];
      for (let off = 0; ; off += 1000) {
        const { data, error } = await sb.storage.from(OLD).list("", { limit: 1000, offset: off, sortBy: { column: "name", order: "asc" } });
        if (error) return json({ error: error.message }, 500);
        for (const o of data) out.push({ name: o.name, size: o.metadata?.size ?? null, type: o.metadata?.mimetype ?? null });
        if (data.length < 1000) break;
      }
      return json(out);
    }
    if (a === "sign" && req.method === "POST") {
      if (!r2ready) return json({ error: "R2 nicht eingerichtet" }, 503);
      const { ids, method } = await req.json();
      const urls: Record<string, string> = {};
      for (const k of (ids || []).slice(0, 1000)) if (okId(k)) urls[k] = await r2sign(k, method === "PUT" ? "PUT" : "GET", method === "PUT" ? 900 : 604800);
      return json({ urls });
    }
    if (a === "head" && id) {
      if (!r2ready) return json({ error: "R2 nicht eingerichtet" }, 503);
      return json({ id, size: await r2head(id) });
    }
    if (a === "migrate" && req.method === "POST") {
      if (!r2ready) return json({ error: "R2 nicht eingerichtet" }, 503);
      const { ids } = await req.json();
      const list: string[] = (ids || []).filter((k: string) => okId(k)).slice(0, 200);
      const done: unknown[] = [];
      for (let i = 0; i < list.length; i += 8) {
        done.push(...(await Promise.all(list.slice(i, i + 8).map((k) => copyOne(k).catch((e) => ({ id: k, error: String(e) }))))));
      }
      return json({ done });
    }
    if (a === "backup") {
      if (!r2ready) return json({ error: "R2 nicht eingerichtet" }, 503);
      return json(await backup());
    }
    if (a === "docs" && req.method === "POST") {
      const rows = await req.json();
      if (!Array.isArray(rows)) return json({ error: "expected array" }, 400);
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500).map((r: { path: string; data: unknown }) => ({ path: r.path, data: r.data }));
        const { error } = await sb.from("docs").upsert(chunk);
        if (error) return json({ error: error.message, at: i }, 500);
      }
      return json({ upserted: rows.length });
    }
    // Ein einzelnes Dokument (seit 04.12.2026, fürs Papier-Gespräch: Claude schaut alle paar Sekunden nach, ohne alles zu laden)
    if (a === "doc") {
      const path = u.searchParams.get("path") || "";
      if (!/^[a-z]+\/[A-Za-z0-9._-]{1,120}$/.test(path)) return json({ error: "bad path" }, 400);
      const { data, error } = await sb.from("docs").select("path,data,updated_at").eq("path", path).maybeSingle();
      if (error) return json({ error: error.message }, 500);
      return data ? json(data) : json({ error: "not found" }, 404);
    }
    if (a === "dump") return json(await dumpDocs());
    if (a === "del" && id && req.method === "POST") {
      // löscht nur in R2; die alte Kopie im Supabase-Bucket bleibt vorerst als Rückfall
      if (r2ready) await r2del(id);
      else {
        const { error } = await sb.storage.from(OLD).remove([id]);
        if (error) return json({ error: error.message }, 500);
      }
      return json({ removed: id });
    }
    if (a === "status") return json({ r2: r2ready });
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
