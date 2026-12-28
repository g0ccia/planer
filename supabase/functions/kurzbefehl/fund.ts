// Fundstücke aus dem Teilen-Menü (28.12.2026): erkennt, was der Kurzbefehl geschickt hat (PDF, Bild, Link, Text, andere Datei).
// Kurzbefehle schickt je nach App eine Datei, eine Webseite, eine .webloc-Datei oder nur Text – hier wird daraus eine einheitliche Liste.
export type Stueck =
  | { art: "datei"; name: string; type: string; body: Uint8Array }
  | { art: "link"; url: string; titel: string; bild?: string; text?: string }
  | { art: "text"; text: string };

const dec = new TextDecoder("utf-8", { fatal: false });
const URLRE = /https?:\/\/[^\s<>"'\u0000-\u001f]+/i;

function starts(b: Uint8Array, sig: number[], off = 0) {
  return sig.every((x, i) => b[off + i] === x);
}
export function sniff(b: Uint8Array, type: string, name: string): string {
  if (starts(b, [0x25, 0x50, 0x44, 0x46])) return "application/pdf";
  if (starts(b, [0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (starts(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(b, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (starts(b, [0x66, 0x74, 0x79, 0x70], 4)) {
    const br = dec.decode(b.slice(8, 12));
    if (/^(heic|heix|hevc|mif1|msf1|heim|heis)$/.test(br)) return "image/heic";
    if (br === "avif") return "image/avif";
  }
  if (starts(b, [0x62, 0x70, 0x6c, 0x69, 0x73, 0x74])) return "application/x-webloc"; // bplist
  const t = (type || "").split(";")[0].trim().toLowerCase();
  const head = dec.decode(b.slice(0, 600)).trimStart().toLowerCase();
  if (/^(<!doctype html|<html|<head|<meta|<body)/.test(head) || t === "text/html") return "text/html";
  if (/\.(webloc|url)$/i.test(name) || head.includes("<!doctype plist") || head.startsWith("[internetshortcut]")) return "application/x-webloc";
  return t || "application/octet-stream";
}
function unhtml(s: string) {
  return s.replace(/<[^>]*>/g, "").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(0x10ffff, +n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Math.min(0x10ffff, parseInt(n, 16))))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/&([a-zA-Z]+);/g, (m, n) => ({ auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", ndash: "–", mdash: "—", bdquo: "„", ldquo: "“", rdquo: "”", hellip: "…" } as Record<string, string>)[n] ?? m)
    .replace(/\s+/g, " ").trim();
}
/* Titel, Bild und Adresse aus dem Kopf einer Webseite */
export function kopf(html: string, base = "") {
  const metas: Record<string, string> = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const at: Record<string, string> = {};
    for (const a of m[0].matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) at[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? "";
    const k = (at.property || at.name || "").toLowerCase();
    if (k && at.content && !(k in metas)) metas[k] = unhtml(at.content);
  }
  const canon = /<link\b[^>]*rel\s*=\s*["']?canonical["']?[^>]*>/i.exec(html)?.[0] || "";
  const abs = (u: string) => {
    try { const x = new URL(u, base || undefined); return /^https?:$/.test(x.protocol) ? x.href : ""; } catch { return ""; }
  };
  const url = abs(/href\s*=\s*["']([^"']+)["']/i.exec(canon)?.[1] || "") || abs(metas["og:url"] || "");
  return {
    titel: (metas["og:title"] || metas["twitter:title"] || unhtml(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || "")).slice(0, 200),
    bild: abs(metas["og:image:secure_url"] || metas["og:image"] || metas["twitter:image"] || ""),
    text: (metas["og:description"] || metas["description"] || "").slice(0, 600),
    url,
  };
}
export function ausText(s: string): Stueck | null {
  const t = s.replace(/\u0000/g, "").trim();
  if (!t) return null;
  const u = URLRE.exec(t);
  if (u) {
    const url = u[0].replace(/[)\].,;:!?»“”]+$/, ""), rest = t.replace(u[0], "").replace(/\s+/g, " ").trim();
    /* Nur ein Link (evtl. mit Überschrift davor) = Link; längerer Text mit Link darin bleibt Text */
    if (rest.length <= 200) return { art: "link", url, titel: rest };
  }
  return { art: "text", text: t.slice(0, 20000) };
}
export function sauberName(n: string) {
  let s = n || "";
  try { s = decodeURIComponent(s); } catch { /* war nicht kodiert */ }
  return s.replace(/^.*[\\/]/, "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 160);
}
export function erkenne(name0: string, type0: string, body: Uint8Array): Stueck | null {
  if (!body.byteLength) return null;
  const name = sauberName(name0), type = sniff(body, type0, name);
  if (type === "text/html") {
    const k = kopf(dec.decode(body.slice(0, 600000)));
    if (k.url) return { art: "link", url: k.url, titel: k.titel, bild: k.bild, text: k.text };
    /* nur ein Schnipsel ohne Adresse: den Text nehmen */
    const tx = unhtml(dec.decode(body).replace(/<(script|style)[\s\S]*?<\/\1>/gi, " "));
    return ausText(tx);
  }
  if (type === "application/x-webloc") {
    const u = [...dec.decode(body).matchAll(new RegExp(URLRE.source, "gi"))].map((m) => m[0]).filter((x) => !/apple\.com\/DTDs/i.test(x))[0];
    if (u) return { art: "link", url: u.replace(/[\u007f-\uffff].*$/, ""), titel: name.replace(/\.(webloc|url)$/i, "") };
  }
  if (/^text\/(plain|uri-list|rtf)?/.test(type) && type !== "text/rtf" && (body.byteLength < 200000)) return ausText(dec.decode(body));
  return { art: "datei", name, type, body };
}
/* Titel aus dem Dateinamen; Allerweltsnamen gelten als „kein Titel“ */
export function titelAus(name: string) {
  const s = name.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return /^(dokument|document|unbenannt|untitled|datei|file|image|img[ _-]?\d*|bild|foto|photo|pdf|webseite|[0-9a-f-]{16,}|kurzbefehl.*|eingabe|\d+)$/i.test(s) ? "" : s;
}
/* Nur öffentliche Adressen abrufen */
export function oeffentlich(u: string) {
  try {
    const x = new URL(u), h = x.hostname.toLowerCase();
    if (!/^https?:$/.test(x.protocol) || (x.port && !/^(80|443)$/.test(x.port)) || x.username) return false;
    if (/^[0-9.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return false;
    return h.includes(".") && !/(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(h);
  } catch { return false; }
}
