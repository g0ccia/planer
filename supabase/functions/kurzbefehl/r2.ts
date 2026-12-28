// Zugriff auf Cloudflare R2 (S3-Schnittstelle). Schlüssel kommen aus den Edge-Function-Secrets.
import { AwsClient } from "npm:aws4fetch@1";

const BUCKET = Deno.env.get("R2_BUCKET") || "planer-anhaenge";
let END = (Deno.env.get("R2_ENDPOINT") || "").trim().replace(/\/+$/, "");
if (END.endsWith("/" + BUCKET)) END = END.slice(0, -(BUCKET.length + 1));
const KEY = Deno.env.get("R2_ACCESS_KEY_ID") || "";
const SECRET = Deno.env.get("R2_SECRET_ACCESS_KEY") || "";

export const r2ready = !!(END && KEY && SECRET);
const aws = new AwsClient({ accessKeyId: KEY, secretAccessKey: SECRET, service: "s3", region: "auto" });

export const okId = (id: string) => /^[A-Za-z0-9._-]{4,120}$/.test(id);
const objUrl = (key: string) => `${END}/${BUCKET}/${key.split("/").map(encodeURIComponent).join("/")}`;
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export async function r2put(key: string, body: BodyInit, type: string) {
  const r = await aws.fetch(objUrl(key), { method: "PUT", body, headers: { "content-type": type } });
  if (!r.ok) throw new Error(`R2 put ${r.status} ${(await r.text()).slice(0, 200)}`);
}
export async function r2get(key: string) {
  const r = await aws.fetch(objUrl(key));
  if (r.status === 404) { await r.body?.cancel(); return null; }
  if (!r.ok) throw new Error(`R2 get ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r;
}
export async function r2head(key: string) {
  const r = await aws.fetch(objUrl(key), { method: "HEAD" });
  return r.ok ? Number(r.headers.get("content-length") || 0) : null;
}
export async function r2del(key: string) {
  const r = await aws.fetch(objUrl(key), { method: "DELETE" });
  if (!r.ok && r.status !== 404) throw new Error(`R2 del ${r.status}`);
}
export async function r2list(prefix = "") {
  const out: { name: string; size: number }[] = [];
  let token = "";
  do {
    const u = new URL(`${END}/${BUCKET}`);
    u.searchParams.set("list-type", "2");
    u.searchParams.set("max-keys", "1000");
    if (prefix) u.searchParams.set("prefix", prefix);
    if (token) u.searchParams.set("continuation-token", token);
    const r = await aws.fetch(u.toString());
    const x = await r.text();
    if (!r.ok) throw new Error(`R2 list ${r.status} ${x.slice(0, 200)}`);
    for (const m of x.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      out.push({ name: unxml(/<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1] ?? ""), size: Number(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1] ?? 0) });
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(x) ? unxml(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(x)?.[1] ?? "") : "";
  } while (token);
  return out;
}
// Vorab unterschriebener Link (GET zum Anzeigen, PUT zum Hochladen direkt aus dem Browser).
export async function r2sign(key: string, method: "GET" | "PUT", secs: number) {
  const u = new URL(objUrl(key));
  u.searchParams.set("X-Amz-Expires", String(secs));
  const s = await aws.sign(u.toString(), { method, aws: { signQuery: true } });
  return s.url;
}
