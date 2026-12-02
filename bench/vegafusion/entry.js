/**
 * VegaFusion baseline for the crossfilter benchmark: the stock specification,
 * unchanged, evaluated by VegaFusion's embedded runtime, compiled to
 * WebAssembly and running in the page (vegafusion-wasm 2.0.3, no server).
 * VegaFusion plans which transforms run in its runtime, renders the rest with
 * Vega (the page's Vega, through vega-embed) and sends signal changes to the
 * runtime, which writes the updated data sets back into the view.
 *
 * Bundled by build.mjs into demo/vegafusion-bundle.js. The WebAssembly module
 * is fetched from node_modules at run time.
 */
import * as bg from "vegafusion-wasm/vegafusion_wasm_bg.js";
import { vfStats } from "./snippets/vega_utils.js";

const WASM = new URL("/bench/vegafusion/node_modules/vegafusion-wasm/vegafusion_wasm_bg.wasm", location.href).href;
let instantiated = null;

/** Instantiates the module once per page (as the package's own entry point does on import). */
function init() {
  return (instantiated ??= (async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(WASM), { "./vegafusion_wasm_bg.js": bg });
    bg.__wbg_set_wasm(instance.exports);
    instance.exports.__wbindgen_start();
  })());
}

/**
 * @param opts.element  container
 * @param opts.spec     Vega specification (the "stock" crossfilter spec with a data URL)
 * @returns { view, handle, settle, stats, wasmMs, embedMs }
 */
export async function setupVegaFusion({ element, spec }) {
  const t0 = performance.now();
  await init();
  const wasmMs = performance.now() - t0;
  const config = {
    verbose: false,
    // Updates are sent as soon as a signal changes (default: 30 ms debounce).
    debounce_wait: 0,
    embed_opts: { mode: "vega", renderer: "canvas", actions: false, hover: false },
  };
  const handle = await bg.vegaFusionEmbed(element, spec, config, undefined);
  const view = handle.view();
  await view.runAsync();
  const embedMs = performance.now() - t0 - wasmMs;
  const stats = { timeouts: 0 };

  /** Resolve once the runtime has answered every update sent so far and the view has run. */
  async function settle(timeoutMs = 120000) {
    await view.runAsync();
    // Let the debounced listeners (setTimeout 0) send their updates.
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    const t = performance.now();
    while (vfStats.received < vfStats.sent) {
      const left = timeoutMs - (performance.now() - t);
      if (left <= 0) { stats.timeouts++; vfStats.received = vfStats.sent; break; }
      await new Promise(r => { vfStats.waiters.push(r); setTimeout(r, Math.min(left, 1000)); });
    }
    await view.runAsync();
  }

  return {
    view, handle, settle, wasmMs, embedMs, stats,
    counts: () => ({ sent: vfStats.sent, received: vfStats.received }),
    plan: () => ({ commPlan: handle.commPlan(), serverSpec: handle.serverSpec(), clientSpec: handle.clientSpec() }),
  };
}
