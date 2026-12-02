/**
 * Writes the crossfilter benchmark data as Arrow IPC files for the VegaFusion
 * baseline, which loads its data from a URL: the same rows as the other
 * configurations (demo/datasets.js), as Float64 columns.
 *
 *   node bench/vegafusion/make-arrow.mjs --dataset=flights --sizes=1000000,10000000 [--dashboard=wide]
 *
 * Output: data/vegafusion/<dataset>-<dashboard>-<n>.arrow (ignored by git).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tableFromArrays, tableToIPC } from "@uwdata/flechette";
import { generateColumns, FIELDS, WIDE_FIELDS } from "../../demo/crossfilterSpec.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => (process.argv.find(a => a.startsWith(`--${k}=`)) || `--${k}=${d}`).split("=")[1];
const dataset = arg("dataset", "synthetic");
const dashboard = arg("dashboard", "three");
const sizes = arg("sizes", "100000,1000000,5000000,10000000").split(",").map(Number);
const fields = dashboard === "wide" ? WIDE_FIELDS : FIELDS;
const out = path.join(here, "../../data/vegafusion");
fs.mkdirSync(out, { recursive: true });

const full = {};
if (dataset === "flights") {
  for (const f of fields) {
    const b = fs.readFileSync(path.join(here, `../../data/flights/${f}.f64`));
    full[f] = new Float64Array(b.buffer, b.byteOffset, b.byteLength / 8);
  }
}
for (const n of sizes) {
  const cols = dataset === "synthetic" ? generateColumns(n) : Object.fromEntries(fields.map(f => [f, full[f].slice(0, n)]));
  const arrays = Object.fromEntries(fields.map(f => [f, Float64Array.from(cols[f])]));
  const bytes = tableToIPC(tableFromArrays(arrays), { format: "file" });
  const file = path.join(out, `${dataset}-${dashboard}-${n}.arrow`);
  fs.writeFileSync(file, bytes);
  console.log(`${path.relative(process.cwd(), file)}: ${n} rows, ${(bytes.length / 1e6).toFixed(0)} MB`);
}
