/**
 * HTTPS server for the Arrow files of the VegaFusion baseline. VegaFusion's
 * WebAssembly runtime registers an object store for https:// URLs only, so the
 * files in data/vegafusion/ are served on https://localhost:8443
 * with a self-signed certificate (bench/vegafusion/cert/, created by
 * openssl on first use; the driver starts Chrome with --ignore-certificate-errors),
 * with HEAD and Range requests and CORS headers.
 *
 *   node bench/vegafusion/serve-https.cjs
 */
const https = require("https");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const PORT = Number(process.env.VF_PORT || 8443);
const DIR = path.resolve(__dirname, "../../data/vegafusion");
const CERT = path.join(__dirname, "cert");
if (!fs.existsSync(path.join(CERT, "cert.pem"))) {
  fs.mkdirSync(CERT, { recursive: true });
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-keyout", path.join(CERT, "key.pem"), "-out", path.join(CERT, "cert.pem")], { stdio: "ignore" });
}
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified",
  "Cross-Origin-Resource-Policy": "cross-origin",
};
https.createServer({ key: fs.readFileSync(path.join(CERT, "key.pem")), cert: fs.readFileSync(path.join(CERT, "cert.pem")) }, (req, res) => {
  if (process.env.VF_LOG) console.log(req.method, req.url, req.headers.range || "");
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  const name = path.basename(decodeURIComponent(req.url.split("?")[0]));
  const file = path.join(DIR, name);
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404, cors); res.end(); return; }
  const head = { ...cors, "Accept-Ranges": "bytes", "Content-Type": "application/vnd.apache.arrow.file",
    "Last-Modified": st.mtime.toUTCString(), ETag: `"${st.size}-${st.mtimeMs}"` };
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  if (m) {
    const start = m[1] === "" ? st.size - Number(m[2]) : Number(m[1]);
    const end = m[1] !== "" && m[2] !== "" ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    res.writeHead(206, { ...head, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
    if (req.method === "HEAD") { res.end(); return; }
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...head, "Content-Length": st.size });
  if (req.method === "HEAD") { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`VegaFusion data: https://localhost:${PORT}`));
