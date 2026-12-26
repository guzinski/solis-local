import { DatabaseSync } from "node:sqlite";
import * as crypto from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cloudClient, cloudCurve, cloudTotals, parseCloud } from "../src/hoymiles.ts";

test("cloud station counters are Wh, preserve zero and reject missing telemetry", () => {
  const {ts, ...data} = parseCloud({real_power: "0", today_eq: "1250", month_eq: null, year_eq: "", total_eq: 50000});
  assert.deepEqual(data, {acW: 0, todayKwh: 1.25, monthKwh: null, yearKwh: null, totalKwh: 50});
  assert.throws(() => parseCloud({real_power: false, today_eq: -1}));
});

test("pending station rollups do not contribute misleading zeroes to totals", () => {
  const r = parseCloud({real_power: "214.2", today_eq: "2093", month_eq: "0", year_eq: "0", total_eq: "0"});
  assert.equal(r.todayKwh, 2.093);
  assert.deepEqual([r.monthKwh, r.yearKwh, r.totalKwh], [null, null, null]);
  const ready = parseCloud({today_eq: 0, month_eq: 0, year_eq: 150, total_eq: 200});
  assert.deepEqual([ready.monthKwh, ready.yearKwh, ready.totalKwh], [0, 0.15, 0.2]);
});

test("web session lists stations, reads only the selected one and renews on expiry", async () => {
  let logins = 0;
  let reads = 0;
  const client = cloudClient({user: "test", password: "private-value", sid: 19}, async (url, options) => {
    const path = new URL(String(url));
    assert.equal(path.origin, "https://neapi.hoymiles.com");
    assert.equal(options?.redirect, "error");
    assert.equal(options?.method, "POST");
    assert.ok(!String(options.body).includes("private-value"));
    const headers = new Headers(options.headers);
    const data = JSON.parse(String(options.body));
    const ok = (data: object) => Response.json({status: "0", data});
    switch (path.pathname) {
      case "/iam/pub/3/auth/pre-insp":
        assert.equal(headers.has("Authorization"), false);
        return ok({n: "challenge", a: typeof crypto.argon2 === "function" ? "01020304050607080910111213141516" : undefined});
      case "/iam/pub/3/auth/login":
        assert.match(data.ch, /^(?:[0-9a-f]{64}|[0-9a-f]{32}\..{44})$/);
        assert.equal(data.n, "challenge");
        return ok({token: "session" + ++logins});
      case "/pvm/api/0/station/select_by_page":
        return ok({list: [{id: "19"}, {id: 20}]});
      case "/pvm-data/api/0/station/data/count_station_real_data":
        assert.deepEqual(data, {sid: 19});
        assert.equal(headers.get("Authorization"), "session" + logins);
        if (++reads === 2) return new Response(null, {status: 401});
        return ok({real_power: 1111, today_eq: 300});
      default: throw new Error("unexpected route");
    }
  });
  assert.deepEqual(await client.stations(), [19, 20]);
  assert.equal((await client.read()).acW, 1111);
  assert.equal((await client.read()).todayKwh, 0.3);
  assert.equal(logins, 2);
});

test("refused access does not expose the vendor response or retry credentials", async () => {
  let attempts = 0;
  const client = cloudClient({user: "test", password: "test"}, async () => {
    attempts++;
    return Response.json({status: "7", message: "sensitive details"});
  });
  await assert.rejects(client.stations(), /^Error: Falha ao iniciar sessão/);
  assert.equal(attempts, 1);
});

test("Hoymiles AC history isolates stations and dates, keeps zero and skips missing power", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE hoymiles_readings(sid INTEGER, ts INTEGER, day TEXT, ac_w REAL);
      INSERT INTO hoymiles_readings VALUES
        (1, 30, '2026-12-23', 0), (1, 10, '2026-12-23', 167.1), (1, 20, '2026-12-23', NULL),
        (2, 10, '2026-12-23', 500), (1, 40, '2026-12-24', 600);`);
    assert.deepEqual(cloudCurve(db, 1, "2026-12-23"), [[10, 167.1], [30, 0]]);
    assert.deepEqual(cloudCurve(db, 1, "2026-12-22"), []);
  } finally { db.close(); }
});

test("Hoymiles totals add today to lagging month and year counters and cover missed days", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE hoymiles_readings(sid INTEGER, ts INTEGER, day TEXT, today_kwh REAL, month_kwh REAL, year_kwh REAL);
      INSERT INTO hoymiles_readings VALUES
        (1, 1, '2026-11-30', 2, 50, 50),
        (1, 2, '2026-12-24', 0, 3.717, 53.717), (1, 3, '2026-12-24', 8.363, NULL, NULL),
        (1, 4, '2026-12-23', 3.717, NULL, NULL), (1, 5, '2026-12-25', NULL, NULL, NULL),
        (2, 6, '2026-12-24', 99, 99, 99);`);
    assert.deepEqual(cloudTotals(db, 1), {
      days: [{key: "2026-11-30", kwh: 2}, {key: "2026-12-23", kwh: 3.717}, {key: "2026-12-24", kwh: 8.363}],
      months: [{key: "2026-11", kwh: 50}, {key: "2026-12", kwh: 12.08}],
      years: [{key: "2026", kwh: 53.717}],
    });
  } finally { db.close(); }
});
