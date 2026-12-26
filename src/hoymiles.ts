// Optional S-Miles Cloud web client. Only login, station selection and telemetry.
// Protocol reference: github.com/Philra94/homeassistant-hoymiles-cloud
import * as crypto from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { dayKey } from "./time.ts";

export const accountFile = ".env.hoymiles.local";
type Account = { user: string; password: string; sid?: number };
export type CloudReading = {
  ts: number; acW: number | null; todayKwh: number | null;
  monthKwh: number | null; yearKwh: number | null; totalKwh: number | null;
};

function measurement(value: unknown, divisor = 1) {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+(\.\d+)?$/.test(value))) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n / divisor : null;
}

export function parseCloud(data: Record<string, unknown>): CloudReading {
  // New stations can report zero for all cumulative counters before rollup.
  // A counter covering a longer period must include the shorter period.
  let minimum = 0;
  function counter(value: unknown) {
    const kwh = measurement(value, 1000);
    if (kwh === null || kwh < minimum) return null;
    minimum = kwh;
    return kwh;
  }
  const reading = {
    ts: Date.now(), acW: measurement(data.real_power), todayKwh: counter(data.today_eq),
    monthKwh: counter(data.month_eq), yearKwh: counter(data.year_eq),
    totalKwh: counter(data.total_eq),
  };
  if (reading.acW === null && reading.todayKwh === null) throw new Error("Sem medições de potência ou energia diária.");
  return reading;
}

async function credential(password: string, salt?: string) {
  if (!salt) {
    // Web v3 format for accounts without a server salt.
    return crypto.createHash("md5").update(password).digest("hex") + "." +
      crypto.createHash("sha256").update(password).digest("base64");
  }
  if (!crypto.argon2) throw new Error("Use Node.js 24.7+ para esta conta.");
  const nonce = Buffer.from(salt, /^(?:[a-f\d]{2})+$/i.test(salt) ? "hex" : "base64");
  return new Promise<string>((resolve, reject) => {
    crypto.argon2("argon2id", {message: password, nonce, memory: 32768, passes: 3, parallelism: 1, tagLength: 32},
      (err, key) => err ? reject(new Error("Falha na autenticação local.")) : resolve(key.toString("hex")));
  });
}

class SessionExpired extends Error {}
export function cloudClient(account: Account, request = fetch) {
  let token = "";
  let expires = 0;
  async function post(path: string, payload: object, stage: string) {
    const res = await request("https://neapi.hoymiles.com" + path, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: {"Content-Type": "application/json", ...(token ? {Authorization: token} : {})},
      body: JSON.stringify(payload),
    });
    if (token && res.status === 401) throw new SessionExpired();
    if (!res.ok) throw new Error(stage + " (HTTP " + res.status + ")");
    const body = await res.json();
    if (path.endsWith("/pre-insp") && body.n && body.status == null) return body;
    if (String(body.status) !== "0" || !body.data) {
      if (token && /token.*(expired|invalid)|not logged in/i.test(body.message)) throw new SessionExpired();
      throw new Error(stage);
    }
    return body.data;
  }

  async function login() {
    token = "";
    const u = account.user;
    const pre = await post("/iam/pub/3/auth/pre-insp", {u}, "Falha ao iniciar sessão.");
    if (!pre.n) throw new Error("Resposta de autenticação desconhecida.");
    const data = await post("/iam/pub/3/auth/login", {u, n: pre.n, ch: await credential(account.password, pre.a)},
      "Login recusado pela S-Miles Cloud.");
    if (typeof data.token !== "string" || !data.token) throw new Error("Sessão indisponível.");
    token = data.token;
    expires = Date.now() + 2 * 3600_000;
  }

  async function stations() {
    if (!token || Date.now() >= expires) await login();
    const data = await post("/pvm/api/0/station/select_by_page", {page_size: 100, page_num: 1}, "Falha ao listar usinas.");
    const ids: number[] = data.list.map((row: {id: unknown}) => Number(row.id));
    if (!ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error("Usina indisponível.");
    return ids;
  }

  async function read() {
    if (!Number.isSafeInteger(account.sid)) throw new Error("Selecione a usina.");
    if (!token || Date.now() >= expires) await login();
    const query = () => post("/pvm-data/api/0/station/data/count_station_real_data", {sid: account.sid},
      "Falha ao ler a geração da usina.");
    try { return parseCloud(await query()); }
    catch (err) {
      if (!(err instanceof SessionExpired)) throw err;
      await login();
      return parseCloud(await query());
    }
  }
  return {stations, read};
}

export function cloudCurve(db: DatabaseSync, sid: number, day: string): [number, number][] {
  const rows = db.prepare(`SELECT ts, ac_w FROM hoymiles_readings
    WHERE sid = ? AND day = ? AND ac_w IS NOT NULL ORDER BY ts`).all(sid, day);
  return rows.map(row => [Number(row.ts), Number(row.ac_w)]);
}

// The cloud's month/year counters only include days up to yesterday, so add up
// each day's highest reading. A larger counter covers days this app missed.
export function cloudTotals(db: DatabaseSync, sid: number) {
  const rows = db.prepare(`SELECT day, MAX(today_kwh) AS today, MAX(month_kwh) AS month, MAX(year_kwh) AS year
    FROM hoymiles_readings WHERE sid = ? GROUP BY day ORDER BY day`).all(sid) as
    Array<{ day: string; today: number | null; month: number | null; year: number | null }>;
  const days = rows.flatMap(r => r.today === null ? [] : [{ key: r.day, kwh: r.today }]);
  function rollup(length: number, counter: "month" | "year") {
    const sums = new Map<string, number>(), counters = new Map<string, number>();
    for (const r of rows) {
      const key = r.day.slice(0, length);
      if (r.today !== null) sums.set(key, (sums.get(key) ?? 0) + r.today);
      if (r[counter] !== null) counters.set(key, Math.max(counters.get(key) ?? 0, r[counter]));
    }
    return [...new Set([...sums.keys(), ...counters.keys()])].sort()
      .map(key => ({ key, kwh: Math.round(Math.max(sums.get(key) ?? 0, counters.get(key) ?? 0) * 1000) / 1000 }));
  }
  return { days, months: rollup(7, "month"), years: rollup(4, "year") };
}

export function startCloud(db: DatabaseSync) {
  if (!existsSync(accountFile)) return undefined;
  let latest: CloudReading | null = null;
  try {
    const account: Account = JSON.parse(readFileSync(accountFile, "utf8"));
    if (!account.user || !account.password || !Number.isSafeInteger(account.sid)) throw new Error();
    const sid = account.sid!;
    const client = cloudClient(account);
    db.exec(`CREATE TABLE IF NOT EXISTS hoymiles_readings (
      sid INTEGER NOT NULL, ts INTEGER NOT NULL, day TEXT NOT NULL, ac_w REAL,
      today_kwh REAL, month_kwh REAL, year_kwh REAL, total_kwh REAL, PRIMARY KEY(sid, ts))`);
    db.exec("CREATE INDEX IF NOT EXISTS hoymiles_day ON hoymiles_readings(sid, day, ts)");
    const save = db.prepare("INSERT INTO hoymiles_readings VALUES(?,?,?,?,?,?,?,?)");
    let failures = 0;
    async function poll() {
      try {
        const r = await client.read();
        save.run(sid, r.ts, dayKey(r.ts), r.acW, r.todayKwh, r.monthKwh, r.yearKwh, r.totalKwh);
        latest = r;
        failures = 0;
      } catch {
        latest = null;
        failures = Math.min(failures + 1, 4);
        console.warn("S-Miles Cloud unavailable. Check the account with npm run hoymiles.");
      }
      setTimeout(poll, 300_000 * 2 ** failures).unref();
    }
    void poll();
    return {
      reading: () => latest && dayKey(latest.ts) === dayKey(Date.now()) ? latest : null,
      curve: (day: string) => cloudCurve(db, sid, day),
      totals: () => cloudTotals(db, sid),
    };
  } catch { console.warn("Cannot start S-Miles Cloud. Run npm run hoymiles."); }
  return {reading: () => null, curve: () => [], totals: () => ({days: [], months: [], years: []})};
}
