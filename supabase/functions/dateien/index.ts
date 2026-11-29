// Anhänge für den Planer: unterschriebene Links zum Anzeigen (GET) und Hochladen (PUT) direkt bei Cloudflare R2.
// Nur für die angemeldete Besitzerin (public.is_owner() mit ihrem Login). Die Dateien selbst laufen nicht über Supabase.
import { createClient } from "npm:@supabase/supabase-js@2";
import { okId, r2ready, r2sign } from "./r2.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const ORIGINS = ["https://g0ccia.github.io", "http://localhost:8766"];
const GET_SECS = 7 * 24 * 3600; // Höchstwert für S3-Links
const PUT_SECS = 15 * 60;

function cors(req: Request) {
  const o = req.headers.get("origin") || "";
  return {
    "access-control-allow-origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "access-control-allow-headers": "authorization, apikey, x-client-info, content-type",
    "access-control-allow-methods": "POST, OPTIONS",
    "vary": "origin",
  };
}
function json(req: Request, o: unknown, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { ...cors(req), "content-type": "application/json; charset=utf-8" } });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "POST erwartet" }, 405);
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer .{20,}/.test(auth)) return json(req, { error: "nicht angemeldet" }, 401);
  const sb = createClient(URL_, req.headers.get("apikey") || ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: owner, error: oe } = await sb.rpc("is_owner");
  if (oe || owner !== true) return json(req, { error: "kein Zugriff" }, 403);
  if (!r2ready) return json(req, { error: "R2 nicht eingerichtet" }, 503);
  try {
    const body = await req.json();
    if (body.a === "sign") {
      const urls: Record<string, string> = {};
      for (const id of (body.ids || []).slice(0, 1000)) if (typeof id === "string" && okId(id)) urls[id] = await r2sign(id, "GET", GET_SECS);
      return json(req, { urls, secs: GET_SECS });
    }
    if (body.a === "put") {
      const id = String(body.id || "");
      if (!okId(id)) return json(req, { error: "bad id" }, 400);
      return json(req, { put: await r2sign(id, "PUT", PUT_SECS), get: await r2sign(id, "GET", GET_SECS), secs: GET_SECS });
    }
    return json(req, { error: "unbekannte Aktion" }, 400);
  } catch (e) {
    return json(req, { error: String(e) }, 500);
  }
});
