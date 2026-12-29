// Gesprochene Gedanken (a=gedanke, seit 29.12.2026): Text aus „Text diktieren“ auf Uhr oder Telefon.
// Normal = Zettel im Journal von heute; fängt er mit „Aufgabe“ an, wird es eine Aufgabe (heute, morgen, Wochentag am Anfang oder Ende).
const TAGE = ["sonntag", "montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag"];
const WANN = "heute|morgen|übermorgen|(?:am |nächsten |kommenden )?(?:" + TAGE.join("|") + "|sonnabend)";

/* Datum und Uhrzeit in Deutschland, unabhängig von der Zeitzone des Servers */
export function ortszeit(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return { ds: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
}
function plus(ds: string, n: number) {
  const d = new Date(ds + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function tag(w: string, heute: string): { ds: string; wort: string } {
  const x = w.toLowerCase().replace(/^(am|nächsten|kommenden) /, "").replace("sonnabend", "samstag");
  if (x === "heute") return { ds: heute, wort: "heute" };
  if (x === "morgen") return { ds: plus(heute, 1), wort: "morgen" };
  if (x === "übermorgen") return { ds: plus(heute, 2), wort: "übermorgen" };
  const jetzt = new Date(heute + "T12:00:00Z").getUTCDay(), n = (TAGE.indexOf(x) - jetzt + 7) % 7 || 7;
  return { ds: plus(heute, n), wort: x[0].toUpperCase() + x.slice(1) };
}
const gross = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type Gedanke = { art: "zettel"; text: string } | { art: "aufgabe"; titel: string; ds: string; wort: string };
export function deute(roh: string, heute: string): Gedanke | null {
  const text = String(roh || "").replace(/\s+/g, " ").trim().slice(0, 4000);
  if (!text) return null;
  const m = /^(?:neue )?aufgabe(?=[\s:,.\-–]|$)[\s:,.\-–]*(.*)$/i.exec(text);
  if (m && m[1]) {
    let t = m[1], w = tag("heute", heute);
    const vorn = new RegExp(`^(?:für )?(${WANN})(?=[\\s:,.]|$)[\\s:,.]*(.+)$`, "i").exec(t);
    const hinten = new RegExp(`^(.+?)[\\s,]+(?:für )?(${WANN})[.!]?$`, "i").exec(t);
    if (vorn) { w = tag(vorn[1], heute); t = vorn[2]; } else if (hinten) { w = tag(hinten[2], heute); t = hinten[1]; }
    t = gross(t.replace(/[\s.,;]+$/, ""));
    if (t) return { art: "aufgabe", titel: t.slice(0, 200), ds: w.ds, wort: w.wort };
  }
  return { art: "zettel", text: gross(text) };
}
/* Text aus der Anfrage: Formularfeld (als Text oder Textdatei), JSON oder nackter Text */
export async function lesen(req: Request): Promise<string> {
  const ct = req.headers.get("content-type") || "";
  if (/multipart\/form-data|x-www-form-urlencoded/i.test(ct)) {
    for (const [, v] of await req.formData()) {
      const s = typeof v === "string" ? v : v.size < 100000 ? await v.text() : "";
      if (s.trim()) return s;
    }
    return "";
  }
  const s = (await req.text()).slice(0, 100000);
  if (/application\/json/i.test(ct)) {
    const w = Object.values(JSON.parse(s || "{}")).find((v) => typeof v === "string" && v.trim());
    return typeof w === "string" ? w : "";
  }
  return s;
}
