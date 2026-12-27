// Solar dashboard: live values, a day power curve and energy totals.
// No dependencies and no third-party requests; everything comes from /api/*.
import { barChart, lineChart } from "./charts.js";
import { combineCurves } from "./series.js";
import { locale, t, decimal, intervalLabel } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat(locale);
document.documentElement.lang = locale;
for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
for (const element of document.querySelectorAll("[data-i18n-aria]")) element.setAttribute("aria-label", t(element.dataset.i18nAria));
const languageSelect = $("language-select");
languageSelect.value = locale;
languageSelect.addEventListener("change", () => {
  try { localStorage.setItem("solar-locale", languageSelect.value); } catch { }
  const url = new URL(location.href); url.searchParams.set("lang", languageSelect.value); location.href = url.href;
});
async function showBuild() {
  try {
    const installed = /SolarMonitor\/([\d.]+)\s+Build\/(\d+)/.exec(navigator.userAgent);
    const version = installed ? {version:installed[1],build:installed[2]} : await get("/build-info.json");
    $("build-version").textContent = t(installed ? "appBuild" : "panelBuild", version);
  } catch { $("build-version").textContent = "Solar Monitor"; }
}
void showBuild();
const SVG = {
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="color:var(--sun)"><circle cx="12" cy="12" r="4" fill="currentColor"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="currentColor" style="color:var(--idle)"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="color:var(--warning)"><path d="M12 3 2 21h20L12 3Z" fill="currentColor" stroke="none"/><path d="M12 10v5M12 18v.01" stroke="#0b0b0b"/></svg>',
  wait: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5" fill="none" stroke="var(--idle)" stroke-width="2"/></svg>',
  dot: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5" fill="var(--good)"/></svg>',
};
const STATUS_NAMES = { 0: t("waiting"), 1: t("openLoop"), 2: t("softStart"), 3: t("generating") };

const state = { day: dayKey(new Date()), period: "days", month: dayKey(new Date()).slice(0, 7), year: String(new Date().getFullYear()), live: null, totals: null };

// ---------- formatting ----------
function dayKey(d) { return d.toLocaleDateString("sv-SE"); }
function parseDay(key) { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d); }
function shiftDay(key, by) { const d = parseDay(key); d.setDate(d.getDate() + by); return dayKey(d); }
function time(ts) { return new Date(ts).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }); }
function power(w) {
  if (w == null) return ["—", ""];
  return w >= 1000 ? [decimal(w / 1000,2), "kW"] : [String(Math.round(w)), "W"];
}
function energy(kwh) {
  if (kwh == null) return ["—", ""];
  return [kwh < 100 ? decimal(kwh,1) : number.format(Math.round(kwh)), "kWh"];
}
// Specific yield: energy per kWp of panels (equivalent full-sun hours).
function perKwp(kwh) {
  const kwp = state.live?.plantKwp;
  if (!kwp || kwh == null) return null;
  const v = kwh / kwp;
  return `${v < 10 ? decimal(v,2) : number.format(Math.round(v))} kWh/kWp`;
}
function setYield(id, kwh) {
  const value = perKwp(kwh);
  $(id).hidden = !value;
  $(id).textContent = value ?? "";
}
function withUnit([value, unit]) { return unit ? `${value}<span class="unit">${unit}</span>` : value; }
function text([value, unit]) { return unit ? `${value} ${unit}` : value; }
function dayLabel(key) {
  const today = dayKey(new Date());
  if (key === today) return t("today");
  if (key === shiftDay(today, -1)) return t("yesterday");
  return parseDay(key).toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" });
}

// ---------- data ----------
async function get(path) {
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

// ---------- input history (database only; never triggers an inverter read) ----------
const stringHistory = { index: null, day: dayKey(new Date()), request: 0, points: [] };
function drawStringHistory() {
  if (stringHistory.index === null) return;
  const start = parseDay(stringHistory.day).getTime();
  const points = stringHistory.points;
  lineChart($("string-chart"), {
    points, xMin: start + 5 * 3_600_000, xMax: start + 20 * 3_600_000,
    gapMs: stringHistory.index === "hoymiles" ? 15 * 60_000 : Math.max(5 * 60_000, 3 * (state.live?.pollSeconds ?? 60) * 1000),
    yFormat: w => w >= 1000 ? `${number.format(w / 1000)}k` : String(w),
    tip: ([ts,w]) => `<strong>${text(power(w))}</strong>${time(ts)}`,
    empty: t("stringHistoryEmpty"),
  });
}
async function renderStringHistory() {
  if (stringHistory.index === null) return;
  const request = ++stringHistory.request;
  $("string-history").hidden = false;
  const index = stringHistory.index;
  const micro = index === "hoymiles";
  $("string-history-title").textContent = micro ? "Hoymiles" : t("string", {number:index + 1});
  $("string-description").textContent = micro ? t("cloudPowerDay") : t("stringPowerDay");
  $("string-note").textContent = micro ? t("cloudHistoryNote") : t("stringHistoryNote");
  $("string-day").textContent = dayLabel(stringHistory.day);
  $("string-next").disabled = stringHistory.day >= dayKey(new Date());
  $("string-chart").hidden = true;
  $("string-retry").hidden = true;
  $("string-message").hidden = false;
  $("string-message").textContent = t("loading");
  try {
    const data = await get(`/api/strings/day?date=${stringHistory.day}`);
    if (request !== stringHistory.request) return;
    stringHistory.points = micro ? (data.hoymiles ?? []) :
      data.points.map(row => [row[0], row[index + 1]]).filter(([,w]) => Number.isFinite(w));
    $("string-message").hidden = true;
    $("string-chart").hidden = false;
    drawStringHistory();
  } catch {
    if (request !== stringHistory.request) return;
    $("string-message").textContent = t("stringHistoryError");
    $("string-retry").hidden = false;
  }
}
function closeStringHistory() {
  stringHistory.index = null; ++stringHistory.request;
  $("string-history").hidden = true;
  document.querySelectorAll("[data-string]").forEach(button => button.setAttribute("aria-expanded", "false"));
}
$("strings").addEventListener("click", event => {
  const button = event.target.closest("[data-string]");
  if (!button) return;
  const index = button.dataset.string === "hoymiles" ? "hoymiles" : Number(button.dataset.string);
  if (stringHistory.index === index) { closeStringHistory(); return; }
  if (stringHistory.index === null) stringHistory.day = dayKey(new Date());
  stringHistory.index = index;
  document.querySelectorAll("[data-string]").forEach(b => b.setAttribute("aria-expanded", String(b === button)));
  void renderStringHistory();
});
$("string-close").onclick = () => {
  const button = document.querySelector(`[data-string="${stringHistory.index}"]`);
  closeStringHistory(); button?.focus();
};
$("string-prev").onclick = () => { stringHistory.day = shiftDay(stringHistory.day, -1); void renderStringHistory(); };
$("string-next").onclick = () => { stringHistory.day = shiftDay(stringHistory.day, 1); void renderStringHistory(); };
$("string-retry").onclick = () => void renderStringHistory();

// ---------- live ----------
function duration(ms) {
  const min = Math.round(ms / 60_000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}

function linkStatus(live) {
  const { link, reading } = live;
  if (!link.checked) return { icon: SVG.wait, text: t("connecting") };
  if (!reading) return { icon: SVG.alert, text: link.lastError ? t("cantReach") : t("firstReading") };
  if (link.online) {
    const name = STATUS_NAMES[reading.status];
    return reading.status === 3
      ? { icon: SVG.sun, text: t("generating") }
      : { icon: SVG.dot, text: name ?? t("onlineStatus", {code: reading.status}) };
  }
  // A grid-tied inverter powers the stick from the panels, so it's off at night.
  const hour = new Date().getHours();
  const night = reading.pvW < 300 || hour < 6 || hour >= 19;
  if (night) return { icon: SVG.moon, text: t("asleep"), asleep: true };
  const since = time(link.lastSeen ?? reading.ts);
  if (link.diagnosis === "busy") return { icon: SVG.wait, text: t("busy", {time: since}) };
  if (link.diagnosis === "modbus-down") return { icon: SVG.alert, text: t("modbusDown", {time: since}) };
  if (link.diagnosis === "unreachable") return { icon: SVG.alert, text: t("unreachable", {time: since}) };
  return { icon: SVG.alert, text: t("noAnswer", {time: since}) };
}

function renderSources(live, solisPower) {
  const cloud = live.hoymiles;
  $("sources").hidden = $("solis-title").hidden = cloud === undefined;
  if (cloud === undefined) return null;
  $("cloud-status").textContent = cloud ? t("cloudTime", {time:time(cloud.ts)}) : t("cloudDown");
  const r = live.reading;
  const sameDay = r && dayKey(new Date(r.ts)) === dayKey(new Date(live.now));
  const rows = [
    [t("power"), solisPower, cloud?.acW, power],
    [t("today"), sameDay ? live.todayKwh : null, cloud?.todayKwh, energy],
    [t("month"), sameDay ? r.monthKwh : null, cloud?.monthKwh, energy],
    [t("year"), sameDay ? r.yearKwh : null, cloud?.yearKwh, energy],
    [t("lifetime"), r?.totalKwh, cloud?.totalKwh, energy],
  ];
  const totals = rows.map(([, a, b]) => a == null || b == null ? null : a + b);
  $("source-values").replaceChildren(...rows.map(([label, a, b, format], index) => {
    const row = document.createElement("tr");
    row.insertCell().textContent = label;
    for (const value of [a, b, totals[index]]) {
      row.insertCell().textContent = text(format(value));
    }
    return row;
  }));
  return {acW: totals[0], todayKwh: totals[1]};
}

function renderLive(live) {
  state.live = live;
  $("plant-name").textContent = live.plantName;
  document.title = `${live.plantName} · Solar`;
  const status = linkStatus(live);
  $("status").querySelector(".status-icon").innerHTML = status.icon;
  $("status").querySelector(".status-text").textContent = status.text;

  const r = live.reading;
  const online = live.link.online;
  // Offline at night really is 0 W; offline in daylight means we don't know.
  const asleep = Boolean(status.asleep);
  const solisPower = r && live.link.checked ? (online ? r.acW : asleep ? 0 : null) : null;
  const combined = renderSources(live, solisPower);
  const output = combined ? combined.acW : solisPower;
  $("now-label").textContent = combined || online ? t("outputNow") : t("lastOutput");
  document.querySelector(".hero").classList.toggle("stale", combined ? output == null : !online);
  $("now-power").innerHTML = withUnit(power(output));
  $("now-sub").textContent = combined
    ? `Solis ${text(power(solisPower))} · Hoymiles ${text(power(live.hoymiles?.acW))}`
    : r
    ? online
      ? t("solarInput", {power: text(power(r.pvW)), time: time(r.ts)})
      : asleep || Date.now() - r.ts < 15 * 60_000
        ? t("lastReadingAt", {day:dayLabel(dayKey(new Date(r.ts))).toLocaleLowerCase(locale), time:time(r.ts), power:text(power(r.acW))})
        : t("outage", {duration:duration(Date.now() - r.ts)})
    : t("noReadingsYet");
  $("today-kwh").innerHTML = withUnit(energy(combined ? combined.todayKwh : r ? live.todayKwh : null));
  $("yesterday").textContent = combined ? "Solis + Hoymiles" : r ? t("yesterdayValue", {value:text(energy(r.yesterdayKwh))}) : " ";
  $("month-kwh").innerHTML = withUnit(energy(r?.monthKwh));
  $("last-month").textContent = r ? t("lastMonthValue", {value:text(energy(r.lastMonthKwh))}) : " ";
  $("year-kwh").innerHTML = withUnit(energy(r?.yearKwh));
  $("last-year").textContent = r && r.lastYearKwh > 0 ? t("lastYearValue", {value:text(energy(r.lastYearKwh))}) : t("firstYear");
  $("total-kwh").innerHTML = withUnit(energy(r?.totalKwh));
  setYield("today-yield", !combined && r ? live.todayKwh : null);
  setYield("month-yield", r?.monthKwh);
  setYield("year-yield", r?.yearKwh);
  setYield("total-yield", r?.totalKwh);
  $("capacity").textContent = live.plantKwp ? t("installed", {value:number.format(live.plantKwp)}) : t("sinceInstall");
  const showMeter = Boolean(!combined && live.plantKwp && r && online);
  $("meter").hidden = !showMeter;
  if (showMeter) {
    const pct = (r.acW / (live.plantKwp * 1000)) * 100;
    $("meter-fill").style.width = `${Math.min(100, pct)}%`;
    $("meter-label").textContent = t("capacityPercent", {percent:pct < 10 ? decimal(pct,1) : number.format(Math.round(pct)), capacity:number.format(live.plantKwp)});
  }

  const rows = (pairs) => pairs.map(([k, v, note]) =>
    `<tr><th>${k}</th><td>${v}${note ? ` <span class="note">${note}</span>` : ""}</td></tr>`).join("");
  const inputs = (r?.strings ?? []).map((s, i) => [
    i, t("string", {number:i+1}), t("stringHistoryOpen", {number:i+1}),
    s.v * s.a, `${decimal(s.v,1)} V · ${decimal(s.a,1)} A`,
  ]);
  if (live.hoymiles !== undefined) {
    inputs.push(["hoymiles", "Hoymiles", t("cloudHistoryOpen"), live.hoymiles?.acW, t("acOutput")]);
  }
  $("strings").tBodies[0].innerHTML = inputs.length
    ? rows(inputs.map(([id, label, action, watts, note]) => [
        `<button type="button" class="string-action" data-string="${id}" aria-label="${action}" aria-expanded="${stringHistory.index === id}" aria-controls="string-history">${label} <span aria-hidden="true">↗</span></button>`,
        text(power(watts)), note,
      ]))
    : rows([[t("noDataYet"), "—"]]);
  $("inverter").tBodies[0].innerHTML = r
    ? rows([
        [t("gridVoltage"), `${decimal(r.gridV,1)} V`],
        [t("gridFrequency"), `${decimal(r.gridHz,2)} Hz`],
        [t("temperature"), `${decimal(r.tempC,1)} °C`],
        [t("inverterStatus"), STATUS_NAMES[r.status] ?? t("unknown"), t("code", {code:r.status})],
        [t("lastReading"), `${time(r.ts)}`, dayLabel(dayKey(new Date(r.ts))).toLowerCase()],
      ])
    : rows([[t("noDataYet"), "—"]]);
  $("foot").textContent = t("footer", {interval:intervalLabel(live.pollSeconds)});
}

// ---------- power curve ----------
let dayRequest = 0, dayData = null, powerSource = "total";
async function renderDay() {
  const request = ++dayRequest;
  const day = state.day;
  $("day-label").textContent = dayLabel(day);
  $("day-next").disabled = day >= dayKey(new Date());
  const [data, inputs] = await Promise.all([
    get(`/api/day?date=${day}`),
    state.live?.hoymiles === undefined ? null : get(`/api/strings/day?date=${day}`),
  ]);
  if (request !== dayRequest) return;
  dayData = { day, kwh: data.kwh, solis: data.points, cloud: inputs?.hoymiles ?? [] };
  drawDay();
}
function drawDay() {
  if (!dayData) return;
  const { day, solis, cloud } = dayData;
  const start = parseDay(day).getTime();
  // Daylight window by default; widened if the data reaches further.
  const xMin = start + 5 * 3_600_000, xMax = start + 20 * 3_600_000;
  const cloudGapMs = 15 * 60_000;
  const points = combineCurves(solis, cloud, cloudGapMs);
  const split = cloud.length > 0;
  // A day without Hoymiles samples has only one curve to show.
  const source = split ? powerSource : "solis";
  $("power-legend").hidden = !split;
  document.querySelectorAll("[data-source]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.source === source)));
  const cloudKwh = state.totals?.hoymiles?.days.find((d) => d.key === day)?.kwh ?? null;
  const totalKwh = dayData.kwh == null && cloudKwh == null ? null : (dayData.kwh ?? 0) + (cloudKwh ?? 0);
  const view = {
    total: { tone: "total", points, kwh: totalKwh },
    solis: { tone: "", points: solis.map(([ts, ac]) => [ts, ac]), kwh: dayData.kwh },
    // The cloud also reports zeros all night; those would stretch the chart.
    hoymiles: { tone: "second", points: cloud.filter(([ts, w]) => w > 0 || (ts >= xMin && ts <= xMax)), kwh: cloudKwh },
  }[source];
  $("power-sub").textContent = view.kwh != null ? t("produced", {value:text(energy(view.kwh))}) : t("powerDay");
  lineChart($("power-chart"), {
    points: view.points, tone: view.tone, xMin, xMax,
    gapMs: source === "hoymiles" ? cloudGapMs : Math.max(5 * 60_000, 3 * (state.live?.pollSeconds ?? 60) * 1000),
    yFormat: (w) => (w >= 1000 ? `${number.format(w / 1000)}k` : String(w)),
    tip: ([ts, w, a, b]) => `<strong>${text(power(w))}</strong>${source === "total" ? `Solis ${text(power(a))} · Hoymiles ${text(power(b))}<br>` : ""}${time(ts)}`,
    empty: day === dayKey(new Date())
      ? t("emptyToday")
      : view.kwh != null
        ? t("noCurve", {value:text(energy(view.kwh))})
        : t("emptyDay"),
  });
  // Table: one row per 15 minutes keeps it readable.
  const rows = [];
  let lastSlot = -1;
  for (const [ts, total, solis, micro] of points) {
    const slot = Math.floor(ts / 900_000);
    if (slot !== lastSlot) { rows.push(`<tr><td>${time(ts)}</td>${split ? `<td>${text(power(solis))}</td><td>${text(power(micro))}</td>` : ""}<td>${text(power(total))}</td></tr>`); lastSlot = slot; }
  }
  $("power-table").innerHTML = rows.length
    ? `<div class="scroll"><table><thead><tr><th>${t("time")}</th>${split ? "<th>Solis</th><th>Hoymiles</th>" : ""}<th>${t(split ? "combined" : "output")}</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`
    : `<p>${t("noReadings")}</p>`;
}

// ---------- energy bars ----------
function periodItems(totals, period) {
  const now = new Date();
  const solis = new Map(totals[period].map((t) => [t.key, t.kwh]));
  const cloud = new Map((totals.hoymiles?.[period] ?? []).map((t) => [t.key, t.kwh]));
  const values = (key) => {
    const a = solis.get(key) ?? null, b = cloud.get(key) ?? null;
    return { value: a == null && b == null ? null : (a ?? 0) + (b ?? 0), solis: a, hoymiles: b };
  };
  const items = [];
  if (period === "days") {
    const [y, m] = state.month.split("-").map(Number);
    const length = new Date(y, m, 0).getDate();
    for (let day = 1; day <= length; day++) {
      const d = new Date(y, m - 1, day);
      const key = dayKey(d);
      items.push({
        key, ...values(key),
        label: String(day),
        title: d.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
      });
    }
  } else if (period === "months") {
    for (let month = 0; month < 12; month++) {
      const d = new Date(Number(state.year), month, 1);
      const key = dayKey(d).slice(0, 7);
      items.push({
        key, ...values(key),
        label: d.toLocaleDateString(locale, { month: "short" }),
        title: d.toLocaleDateString(locale, { month: "long", year: "numeric" }),
      });
    }
  } else {
    const first = Math.min(now.getFullYear(), ...[...totals.years, ...(totals.hoymiles?.years ?? [])].map((t) => Number(t.key)));
    for (let y = Math.max(first, now.getFullYear() - 9); y <= now.getFullYear(); y++) {
      items.push({ key: String(y), ...values(String(y)), label: String(y), title: String(y) });
    }
  }
  return items;
}

const PERIOD_SUB = { days:t("dailyYield"), months:t("monthlyYield"), years:t("yearlyYield") };

// Earliest period that has data, so the back arrow stops there.
function firstKey(period) {
  const keys = state.totals?.[period]?.map((t) => t.key) ?? [];
  return keys.length ? keys[0] : null;
}
function shiftMonth(key, by) { const [y, m] = key.split("-").map(Number); return dayKey(new Date(y, m - 1 + by, 1)).slice(0, 7); }
function renderPeriodNav() {
  const nowMonth = dayKey(new Date()).slice(0, 7), nowYear = String(new Date().getFullYear());
  $("energy-nav").hidden = state.period === "years";
  if (state.period === "days") {
    const [y, m] = state.month.split("-").map(Number);
    $("energy-label").textContent = new Date(y, m - 1, 1).toLocaleDateString(locale, { month: "long", year: "numeric" });
    const first = firstKey("days")?.slice(0, 7) ?? nowMonth;
    $("energy-prev").disabled = state.month <= first;
    $("energy-next").disabled = state.month >= nowMonth;
  } else if (state.period === "months") {
    $("energy-label").textContent = state.year;
    const first = [firstKey("months"), firstKey("days")].filter(Boolean).map((k) => k.slice(0, 4)).sort()[0] ?? nowYear;
    $("energy-prev").disabled = state.year <= first;
    $("energy-next").disabled = state.year >= nowYear;
  }
}

// The configured kWp covers the Solis panels only, so a combined total has no specific yield.
const itemYield = (item) => item.hoymiles == null ? perKwp(item.value) : null;
const itemSplit = (item) => item.hoymiles == null ? "" :
  `Solis ${text(energy(item.solis))} · Hoymiles ${text(energy(item.hoymiles))}<br>`;

function renderEnergy() {
  if (!state.totals) return;
  const items = periodItems(state.totals, state.period);
  $("energy-sub").textContent = PERIOD_SUB[state.period] + (state.totals.hoymiles ? " · Solis + Hoymiles" : "");
  renderPeriodNav();
  $("energy-note").hidden = true;
  const r = state.live?.reading;
  if (state.period === "months" && r && state.year === String(new Date(r.ts).getFullYear())) {
    // The inverter only reports this and last month; show what the year counter
    // says is missing rather than leaving earlier months silently blank.
    const year = String(new Date(r.ts).getFullYear());
    const known = state.totals.months.filter((m) => m.key.startsWith(`${year}-`)).reduce((sum, m) => sum + m.kwh, 0);
    const missing = r.yearKwh - known;
    // The inverter counts whole kWh, so ignore rounding-sized gaps.
    if (missing > Math.max(10, r.yearKwh * 0.005)) {
      const firstKnown = state.totals.months.find((m) => m.key.startsWith(`${year}-`))?.key;
      const until = firstKnown
        ? new Date(Number(year), Number(firstKnown.slice(5)) - 2, 1).toLocaleDateString(locale, { month: "long" })
        : null;
      $("energy-note").hidden = false;
      $("energy-note").textContent = t("earlierEnergy", {value:text(energy(missing)), year, range:until ? t("monthRange", {month:until}) : ""});
    }
  }
  document.querySelectorAll(".segmented button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.period === state.period)));
  const split = items.some((i) => i.hoymiles != null);
  $("energy-legend").hidden = !split;
  barChart($("energy-chart"), {
    items: items.map((i) => ({ ...i, second: i.hoymiles })),
    yFormat: (v) => number.format(v),
    valueFormat: (v) => text(energy(v)),
    tip: (item) => item.value == null
      ? `<strong>${t("noData")}</strong>${item.title}`
      : `<strong>${text(energy(item.value))}</strong>${itemSplit(item)}${itemYield(item) ? `${itemYield(item)}<br>` : ""}${item.title}`,
    empty: t("historyEmpty"),
    onSelect: state.period === "days" ? (item) => { state.day = item.key; renderDay(); $("power-title").scrollIntoView({ behavior: "smooth", block: "start" }); } : null,
  });
  const rows = items.filter((i) => i.value != null).reverse()
    .map((i) => `<tr><td>${i.title}</td>${state.live?.plantKwp ? `<td>${itemYield(i) ?? "—"}</td>` : ""}${split ? `<td>${text(energy(i.solis))}</td><td>${text(energy(i.hoymiles))}</td>` : ""}<td>${text(energy(i.value))}</td></tr>`).join("");
  $("energy-table").innerHTML = rows
    ? `<div class="scroll"><table><thead><tr><th>${t("period")}</th>${state.live?.plantKwp ? `<th>${t("yield")}</th>` : ""}${split ? "<th>Solis</th><th>Hoymiles</th>" : ""}<th>${t(split ? "combined" : "energy")}</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : `<p>${t("noDataYet")}</p>`;
}

// ---------- wiring ----------
// The existing mobile gateway serves the APK on the same home computer.
// Show the installer in the local browser; the HTTPS Android app doesn't need it.
const hostParts = location.hostname.split(".").map(Number);
const privateHost = hostParts.length === 4 && hostParts.every((v) => Number.isInteger(v) && v >= 0 && v <= 255) &&
  (hostParts[0] === 10 || hostParts[0] === 127 ||
   (hostParts[0] === 192 && hostParts[1] === 168) ||
   (hostParts[0] === 172 && hostParts[1] >= 16 && hostParts[1] <= 31));
if (location.protocol === "http:" && (privateHost || location.hostname === "localhost" || location.hostname === "[::1]")) {
  const apk = new URL(location.origin);
  apk.port = "3101";
  apk.pathname = "/app.apk";
  $("android-apk").href = apk.href;
  $("app-download").hidden = false;
}

async function refreshLive() {
  try { renderLive(await get("/api/live")); }
  catch { $("status").querySelector(".status-text").textContent = t("serverUnreachable"); $("status").querySelector(".status-icon").innerHTML = SVG.alert; }
}
async function refreshHistory() {
  try {
    state.totals = await get("/api/totals");
    renderEnergy();
    await renderDay();
    await renderStringHistory();
  } catch { /* the live status already reports a dead server */ }
}

document.querySelectorAll("[data-source]").forEach((b) =>
  b.addEventListener("click", () => { powerSource = b.dataset.source; drawDay(); }));
$("day-prev").addEventListener("click", () => { state.day = shiftDay(state.day, -1); renderDay(); });
$("day-next").addEventListener("click", () => { state.day = shiftDay(state.day, 1); renderDay(); });
$("energy-prev").addEventListener("click", () => {
  if (state.period === "days") state.month = shiftMonth(state.month, -1); else state.year = String(Number(state.year) - 1);
  renderEnergy();
});
$("energy-next").addEventListener("click", () => {
  if (state.period === "days") state.month = shiftMonth(state.month, 1); else state.year = String(Number(state.year) + 1);
  renderEnergy();
});
document.querySelectorAll(".segmented button").forEach((b) =>
  b.addEventListener("click", () => { state.period = b.dataset.period; renderEnergy(); }));
let resizeTimer;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { renderEnergy(); drawDay(); drawStringHistory(); }, 150); });

await refreshLive();
await refreshHistory();
const liveEvery = Math.min(30, Math.max(10, state.live?.pollSeconds ?? 30)) * 1000;
setInterval(refreshLive, liveEvery);
setInterval(refreshHistory, 60_000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { refreshLive(); refreshHistory(); } });
