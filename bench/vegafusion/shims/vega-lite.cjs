// The benchmark passes Vega specifications only; Vega-Lite is not needed.
module.exports = { version: "unused", compile() { throw new Error("Vega-Lite is not bundled with the VegaFusion baseline"); } };
