/**
 * Results of the VegaFusion baseline on the benchmark dashboards
 * (demo/crossfilter.html, mode "vegafusion": vegafusion-wasm 2.0.3, its
 * embedded WebAssembly runtime, on the stock specification with the changes
 * that VegaFusion needs; see vegaFusionSpec in the page).
 *
 * 1. Stock Vega on the changed specification against stock Vega on the
 *    original one: every bin and every mean must be identical, so the
 *    changes do not alter the dashboard.
 * 2. VegaFusion against stock Vega on the original specification: counts
 *    must be equal and means must agree to a relative tolerance of 1e-9.
 *    VegaFusion returns its results as JSON, in which the bins of values
 *    outside the bin extent (-Infinity and +Infinity in Vega) both have the
 *    label null; their counts are compared as a pair, the finite bins one by one.
 *
 * Steps: the brush settings of test/backends-browser.cjs, then every brush
 * alone at ten positions, then all brushes cleared.
 *
 *   node test/vegafusion-browser.cjs [rows]
 *   DATASET=synthetic DASHBOARDS=three node test/vegafusion-browser.cjs 100000
 *
 * Needs bench/vegafusion (npm install there, then node build.mjs) and the
 * Arrow files of bench/vegafusion/make-arrow.mjs for the rows tested.
 */
const puppeteer = require("puppeteer");
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");

const N = Number(process.argv[2] || 1e6);
const ROOT = path.resolve(__dirname, "..");
const PORT = 8787;
const URL_ = `http://localhost:${PORT}/demo/crossfilter.html`;
const DATASET = process.env.DATASET || (fs.existsSync(path.join(ROOT, "data/flights/distance.f64")) ? "flights" : "synthetic");
const DASHBOARDS = (process.env.DASHBOARDS || (DATASET === "flights" ? "three,wide" : "three")).split(",");

const FIELDS = {
  three: ["distance", "delay", "time"],
  wide: ["distance", "delay", "time", "dep_delay", "air_time", "arr_time"],
};
const POSITIONS = [[40, 120], [41, 121], [45, 125], [60, 150], [0, 300], [100, 102], [298, 300], [250, 30], [12.3, 77.7], [20, 280]];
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
const steps = dash => [...SETTINGS[dash], ...FIELDS[dash].flatMap(f => POSITIONS.map(p => ({ [f]: p }))), {}];

const wait = ms => new Promise(r => setTimeout(r, ms));
async function waitForServer(url) {
  for (let i = 0; i < 100; i++) {
    try {
      await new Promise((res, rej) => { const q = http.get(url, r => { r.destroy(); res(); }); q.on("error", rej); });
      return;
    } catch { await wait(200); }
  }
  throw new Error("server did not start");
}

/** One page: load a mode, apply every step, return the histograms (non-finite bin labels as strings). */
async function run(browser, { mode, dashboard, changedSpec = false }) {
  const page = await browser.newPage();
  page.on("pageerror", e => { if (!/^unreachable$/.test(e.message)) console.error("[pageerror]", e.message); });
  if (changedSpec) await page.evaluateOnNewDocument(() => { window.PW_STOCK_VFSPEC = true; });
  await page.goto(URL_, { waitUntil: "load" });
  await page.waitForFunction("window.pwReady === true && window.vega");
  const out = await page.evaluate(async (cfg, seq) => {
    await window.pwLoad({ mode: cfg.mode, n: cfg.n, threads: 1, dataset: cfg.dataset, dashboard: cfg.dashboard });
    const res = [];
    for (const b of seq) {
      const h = await window.pwHistograms(b);
      for (const k of Object.keys(h)) h[k] = h[k].map(([b0, c]) => [Number.isFinite(b0) ? b0 : String(b0), c]);
      res.push(h);
    }
    return res;
  }, { mode, n: N, dataset: DATASET, dashboard }, steps(dashboard));
  await page.close();
  return out;
}

// Sorted here: the page sorts by bin0, and VegaFusion's null labels make that order undefined.
const finite = rows => rows.filter(([b]) => typeof b === "number").sort((x, y) => x[0] - y[0]);
const edges = rows => rows.filter(([b]) => typeof b !== "number").map(([, c]) => c).sort((a, b) => a - b);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const close = (a0, b0) => { const a = finite(a0), b = finite(b0); return a.length === a0.length && b.length === b0.length && a.length === b.length && a.every(([x, u], i) => x === b[i][0] && Math.abs(u - b[i][1]) <= 1e-9 * Math.max(1, Math.abs(b[i][1]))); };

async function main() {
  const server = spawn("node", [path.join(ROOT, "bench/serve.cjs")], { stdio: "ignore", env: { ...process.env, PORT: "8787" } });
  const vfServer = spawn("node", [path.join(ROOT, "bench/vegafusion/serve-https.cjs")], { stdio: "ignore" });
  let failed = 0;
  const browser = await puppeteer.launch({ headless: "new", args: ["--no-sandbox", "--ignore-certificate-errors", "--js-flags=--max-old-space-size=8192"], protocolTimeout: 1800000 });
  try {
    await waitForServer(URL_);
    for (const dashboard of DASHBOARDS) {
      const stock = await run(browser, { mode: "stock", dashboard });
      const changed = await run(browser, { mode: "stock", dashboard, changedSpec: true });
      const vf = await run(browser, { mode: "vegafusion", dashboard });
      let d1 = 0, d2 = 0, total = 0;
      stock.forEach((h, i) => {
        for (const k of Object.keys(h)) {
          total++;
          if (!same(changed[i][k], h[k])) { d1++; console.log(`  [changed spec] step ${i} ${k} differs`); }
          const ok = k === "mean"
            ? close(vf[i][k], h[k])
            : same(finite(vf[i][k]), finite(h[k])) && same(edges(vf[i][k]), edges(h[k]));
          if (!ok) { d2++; console.log(`  [vegafusion] step ${i} ${k}: ${JSON.stringify(vf[i][k]).slice(0, 160)} vs ${JSON.stringify(h[k]).slice(0, 160)}`); }
        }
      });
      console.log(`${DATASET} ${dashboard} ${N} rows, ${stock.length} steps: changed spec on stock Vega differs in ${d1}/${total} views; VegaFusion differs in ${d2}/${total} views`);
      failed += d1 + d2;
    }
  } finally {
    await browser.close();
    server.kill();
    vfServer.kill();
  }
  if (failed) { console.log("FAILED"); process.exit(1); }
  console.log("ok");
}

main().catch(e => { console.error(e); process.exit(1); });
