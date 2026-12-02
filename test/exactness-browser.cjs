/**
 * Exactness on the benchmark dashboards, beyond test/backends-browser.cjs,
 * whose brush settings change several brushes at once.
 *
 * 1. The pre-aggregation index and the GPU backend with one brush moved at
 *    a time, which is the case the index covers: for every brush in turn,
 *    ten positions while the other brushes stay fixed (the full width, two
 *    pixels wide, at the upper end of the extent, reversed, between pixels).
 *    Every bin of the index and of the GPU backend must equal the parallel
 *    scan, the scan must equal stock Vega, and the index and the GPU must
 *    have answered.
 * 2. The brush settings of backends-browser.cjs with the index enabled: the
 *    path that answered each of them is reported. They change several
 *    brushes at once, so they are expected to be answered by scans.
 * 3. Vega's crossfilter transform against stock Vega for the same settings,
 *    as in the benchmark and with closed queries. Since Vega 6.3, the
 *    queries of Vega's crossfilter are half-open (minimum inclusive, maximum
 *    exclusive; earlier versions included the maximum),
 *    whereas the filter expression of the stock dashboard includes both
 *    ends, so a row whose value equals the upper end of a brush is counted
 *    by stock Vega and not by the crossfilter. With the next double above
 *    the upper end as the maximum of the query, the transform must equal
 *    stock Vega in every bin.
 *
 * Counts must be equal; means must agree to a relative tolerance of 1e-9
 * (the paths add in a different order), as in backends-browser.cjs.
 *
 *   node test/exactness-browser.cjs [rows]
 *   DATASET=synthetic node test/exactness-browser.cjs 200000
 *
 * DATASET is flights (both dashboards) when the flights data set has been
 * converted, and synthetic (three views) otherwise; DASHBOARDS=three,wide.
 */
const puppeteer = require("puppeteer");
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");

const N = Number(process.argv[2] || 1e6);
const ROOT = path.resolve(__dirname, "..");
const PORT = 8787;
/** URL prefix of this package on the test server. */
const BASE = "";
// The flights data set when it has been converted (bench/convert-flights.mjs), the synthetic one otherwise.
const DATASET = process.env.DATASET || (fs.existsSync(path.join(ROOT, "data/flights/distance.f64")) ? "flights" : "synthetic");
const DASHBOARDS = (process.env.DASHBOARDS || (DATASET === "flights" ? "three,wide" : "three")).split(",");
const THREADS = Number(process.env.THREADS || 16);

const FIELDS = {
  three: ["distance", "delay", "time"],
  wide: ["distance", "delay", "time", "dep_delay", "air_time", "arr_time"],
};
/** Pixel ranges of one brush: the last one leaves it wide, so that the next brush filters most rows. */
const POSITIONS = [[40, 120], [41, 121], [45, 125], [60, 150], [0, 300], [100, 102], [298, 300], [250, 30], [12.3, 77.7], [20, 280]];
/** The brush settings of test/backends-browser.cjs. */
const SETTINGS = {
  three: [
    { distance: [40, 120] },
    { distance: [40, 120], delay: [100, 160] },
    { time: [250, 30], delay: [5, 295] },
    { distance: [0, 300], delay: [150, 152], time: [0, 300] },
  ],
  wide: [
    { distance: [40, 120] },
    { distance: [40, 120], air_time: [30, 90] },
    { dep_delay: [100, 160], arr_time: [250, 30], delay: [5, 295] },
    { distance: [0, 300], delay: [150, 152], time: [0, 300], air_time: [10, 200], dep_delay: [90, 200], arr_time: [100, 101] },
  ],
};

/**
 * One brush at a time. The first move of a brush starts the index builds of
 * the views that it filters (the other histograms and, on the six-view
 * dashboard, the mean view); the page waits for them before the next move.
 */
const oneAtATime = dashboard => FIELDS[dashboard].flatMap(f => POSITIONS.map((p, i) => ({
  set: { [`${f}_px`]: p },
  builds: i === 0 ? FIELDS[dashboard].length - 1 + (dashboard === "wide" ? 1 : 0) : 0,
})));
const settings = dashboard => SETTINGS[dashboard].map(b => ({
  set: Object.fromEntries(FIELDS[dashboard].map(f => [`${f}_px`, b[f] ?? null])),
}));

/** Runs in the page: one view in the given mode, the histograms after every step, and the paths that answered. */
const inPage = async cfg => {
  const { registerParaweb } = await import(cfg.base + "/dist/paraweb-vega.mjs");
  const { crossfilterSpec, columnsToTuples, FIELDS, WIDE_FIELDS } = await import(cfg.base + "/demo/crossfilterSpec.js");
  const { getDataset } = await import(cfg.base + "/demo/datasets.js");
  const vega = globalThis.vega;
  const fields = cfg.dashboard === "wide" ? WIDE_FIELDS : FIELDS;
  const mean = cfg.dashboard === "wide" ? { x: "time", y: "delay", maxbins: 24 } : null;
  const d = await getDataset(cfg.dataset, cfg.n, fields);
  const paths = [];
  let builds = 0, handle = null, specMode = cfg.mode;
  if (cfg.mode === "table" || cfg.mode === "preagg" || cfg.mode === "gpu") {
    handle = registerParaweb(vega, {
      threads: cfg.threads, operators: false, preaggregate: cfg.mode === "preagg", gpu: cfg.mode === "gpu",
      onStats: s => paths.push(s.path), onPreaggBuild: () => { builds++; },
    });
    handle.registerTable("flights", d.cols);
    await handle.ready;
    if (cfg.mode === "gpu" && !handle.gpu) { handle.terminate(); return { skipped: "WebGPU is not available" }; }
    specMode = "table";
  } else if (cfg.mode === "crossfilter-closed") {
    specMode = "crossfilter";
  }
  const spec = crossfilterSpec(specMode, d.bins, fields, { mean });
  if (specMode !== "table") spec.data[0].values = columnsToTuples(d.cols);
  if (cfg.mode === "crossfilter-closed") {
    // The smallest double above x: the half-open query [lo, nextUp(hi)) selects the rows of [lo, hi].
    vega.expressionFunction("pwNextUp", x => {
      if (!(x < Infinity)) return x;
      if (x === 0) return Number.MIN_VALUE;
      const f = new Float64Array([x]), b = new BigInt64Array(f.buffer);
      b[0] += x > 0 ? 1n : -1n;
      return f[0];
    });
    for (const s of spec.signals) {
      if (!s.name.endsWith("_q")) continue;
      const f = s.name.slice(0, -2);
      s.update = `${f}_range ? [${f}_range[0], pwNextUp(${f}_range[1])] : [-1e308, 1e308]`;
    }
  }
  const view = new vega.View(vega.parse(spec), { renderer: "none" });
  await view.runAsync();
  const out = [];
  for (const step of cfg.seq) {
    paths.length = 0;
    const before = builds;
    for (const [k, v] of Object.entries(step.set)) view.signal(k, v);
    await view.runAsync();
    const h = {};
    for (const f of fields) {
      h[f] = view.data(`h_${f}`).filter(r => r.count > 0).map(r => [r.bin0 ?? r[`${f}0`], r.count]).sort((a, c) => a[0] - c[0]);
    }
    if (mean) h.mean = view.data("m_mean").filter(r => r.mean != null).map(r => [r.bin0, r.mean]).sort((a, c) => a[0] - c[0]);
    out.push({ h, paths: [...paths] });
    if (cfg.mode === "preagg" && step.builds) {
      const t0 = performance.now();
      while (builds - before < step.builds && performance.now() - t0 < 60000) await new Promise(r => setTimeout(r, 20));
    }
  }
  view.finalize();
  if (handle) handle.terminate();
  return { out };
};

/** Bins that differ between two runs of the same steps (counts exactly, means to 1e-9). */
function compare(ref, got) {
  let diff = 0, total = 0, maxRel = 0;
  ref.forEach((r, s) => {
    for (const f of Object.keys(r.h)) {
      const a = new Map(r.h[f].map(([k, v]) => [String(k), v]));
      const b = new Map(got[s].h[f].map(([k, v]) => [String(k), v]));
      for (const k of new Set([...a.keys(), ...b.keys()])) {
        total++;
        const x = a.get(k) || 0, y = b.get(k) || 0;
        const same = f === "mean" ? Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x)) : x === y;
        if (!same) { diff++; maxRel = Math.max(maxRel, Math.abs(x - y) / Math.max(1, Math.abs(x))); }
      }
    }
  });
  return { diff, total, maxRel };
}
const pathCounts = run => {
  const c = {};
  for (const step of run) for (const p of step.paths) c[p] = (c[p] || 0) + 1;
  return c;
};
const show = c => Object.entries(c).map(([k, v]) => `${k} ${v}`).join(", ") || "none";

function waitForServer(url, ms = 10000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      http.get(url, res => { res.resume(); if (res.statusCode === 200) resolve(); else retry(); }).on("error", retry);
    };
    const retry = () => (Date.now() - t0 > ms ? reject(new Error("server did not start")) : setTimeout(attempt, 100));
    attempt();
  });
}

(async () => {
  const server = spawn("node", [path.join(ROOT, "bench/serve.cjs")], { stdio: "ignore", env: { ...process.env, PORT: String(PORT) } });
  const pageUrl = `http://localhost:${PORT}${BASE}/demo/crossfilter.html`;
  await waitForServer(pageUrl);
  const browser = await puppeteer.launch({
    headless: "new", protocolTimeout: 1800000,
    args: ["--no-sandbox", "--enable-unsafe-webgpu", "--enable-features=Vulkan", "--js-flags=--max-old-space-size=8192"],
  });
  let fails = 0;
  const run = async (dashboard, mode, seq) => {
    const page = await browser.newPage();
    page.on("pageerror", e => console.log("pageerror", e.message));
    page.on("requestfailed", r => console.log("request failed:", r.url(), r.failure() && r.failure().errorText));
    await page.goto(pageUrl, { waitUntil: "load" });
    await page.waitForFunction("window.pwReady === true");
    const r = await page.evaluate(inPage, { base: BASE, dataset: DATASET, n: N, threads: THREADS, dashboard, mode, seq });
    await page.close();
    return r;
  };
  const line = (dashboard, what, text) => console.log(`${DATASET.padEnd(10)} ${dashboard.padEnd(6)} ${what.padEnd(34)} ${text}`);
  const verdict = (c, ok = c.diff === 0) => {
    if (!ok) fails++;
    return `${c.diff}/${c.total} bins differ` + (c.diff ? ` (max ${(100 * c.maxRel).toFixed(2)}%)` : "") + (ok ? "  ok" : "  FAIL");
  };
  try {
    for (const dashboard of DASHBOARDS) {
      // 1. One brush at a time: index and GPU against the scan, the scan against stock Vega.
      const seq = oneAtATime(dashboard);
      const scan = (await run(dashboard, "table", seq)).out;
      const stock = (await run(dashboard, "stock", seq)).out;
      line(dashboard, "scan vs stock Vega", verdict(compare(stock, scan)));
      for (const [mode, name, pathName] of [["preagg", "index", "index"], ["gpu", "GPU", "gpu"]]) {
        const r = await run(dashboard, mode, seq);
        if (r.skipped) { line(dashboard, `${name} vs scan`, `skipped: ${r.skipped}`); continue; }
        const c = compare(scan, r.out), used = pathCounts(r.out);
        const answered = used[pathName] > 0;
        line(dashboard, `${name} vs scan`, verdict(c, c.diff === 0 && answered) + `  (answered by: ${show(used)})` + (answered ? "" : `  the ${name} never answered`));
      }
      // 2. The settings of backends-browser.cjs with the index enabled: which path answers them?
      const acc = settings(dashboard);
      line(dashboard, "backends-browser settings, index on", `answered by: ${show(pathCounts((await run(dashboard, "preagg", acc)).out))}`);
      // 3. Vega's crossfilter against stock Vega, with half-open (as benchmarked) and with closed queries.
      const ref = (await run(dashboard, "stock", acc)).out;
      const half = compare(ref, (await run(dashboard, "crossfilter", acc)).out);
      line(dashboard, "Vega crossfilter vs stock Vega", `${half.diff}/${half.total} bins differ` + (half.diff ? ` (max ${(100 * half.maxRel).toFixed(2)}%)` : "") + "  (half-open queries, as benchmarked)");
      line(dashboard, "Vega crossfilter, closed queries", verdict(compare(ref, (await run(dashboard, "crossfilter-closed", acc)).out)));
    }
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(fails ? `${fails} failing` : "the index, the GPU and the scan equal stock Vega; Vega's crossfilter differs only at the upper end of a brush");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
