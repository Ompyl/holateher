// Headless browser check of the running app – run after every frontend change:
//   npm run check                      (app at http://localhost:<port from app.config.json>)
//   npm run check -- --url http://localhost:5173 --steps check/steps.mjs --headed
//
// Uses the installed Chrome or Edge (no Playwright browser download needed). Reports:
//   console errors / page errors / failed requests, load time until window.__railmapReady,
//   long main-thread tasks, frame times while panning and zooming, number of canvases,
//   screenshots in check/out/. Exit code 1 if something is wrong.
// Project-specific steps: export default async function (page, ctx) { ... } in a steps file;
// ctx.shot(name) saves a screenshot, ctx.fail(msg) marks the check as failed.
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const cfg = JSON.parse(readFileSync(new URL("../../app.config.json", import.meta.url), "utf8"));
const url = arg("--url", `http://localhost:${cfg.port}/`);
const stepsFile = arg("--steps", null);
const headed = args.includes("--headed");
const outDir = new URL("./out/", import.meta.url);
mkdirSync(outDir, { recursive: true });

const problems = [];
const report = { url, errors: [], failedRequests: [], longTasks: [] };

async function launch() {
  // GPU rendering by default (realistic frame times); --soft-gl forces SwiftShader (e.g. on machines without GPU)
  const gl = args.includes("--soft-gl") ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--enable-gpu", "--use-angle=default"];
  const opts = { headless: !headed, args: [...gl, "--ignore-gpu-blocklist"] };
  for (const channel of [process.env.PW_CHANNEL, "chrome", "msedge", undefined]) {
    try { return await chromium.launch({ ...opts, ...(channel ? { channel } : {}) }); } catch { /* next */ }
  }
  throw new Error("no browser found (install Chrome or Edge, or run npx playwright install chromium)");
}

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on("console", m => { if (m.type() === "error") report.errors.push(`console: ${m.text()}`); });
page.on("pageerror", e => report.errors.push(`page: ${e.message}`));
page.on("requestfailed", r => {
  const u = r.url();
  if (!/openfreemap|openrailwaymap|tile|\.m3u8|\.ts(\?|$)/.test(u) || r.failure()?.errorText !== "net::ERR_ABORTED") report.failedRequests.push(`${r.failure()?.errorText} ${u}`);
});
page.on("response", r => { if (r.status() >= 400) report.failedRequests.push(`${r.status()} ${r.url()}`); });
await page.addInitScript(() => {
  /** @type {any} */ (window).__longTasks = [];
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) /** @type {any} */ (window).__longTasks.push({ d: Math.round(e.duration), t: e.startTime }); }).observe({ type: "longtask", buffered: true }); } catch { }
});

const shot = async name => { const f = fileURLToPath(new URL(`${name}.png`, outDir)); await page.screenshot({ path: f }); console.log(`screenshot ${f}`); };
const fail = msg => problems.push(msg);
// wait until the map has loaded and drawn everything in view (window.__map set by the app), max 15 s
const idle = () => page.evaluate(() => new Promise(res => {
  const m = /** @type {any} */ (window).__map;
  if (!m) return setTimeout(res, 2500);
  const done = () => res(true);
  setTimeout(done, 15000);
  if (m.loaded() && m.areTilesLoaded()) setTimeout(done, 300); else m.once("idle", done);
}));

const t0 = Date.now();
try {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForFunction(() => /** @type {any} */ (window).__railmapReady === true, null, { timeout: 30000 });
  report.readyMs = Date.now() - t0;
  const readyAt = await page.evaluate(() => performance.now());
  await idle();
  report.canvases = await page.locator("canvas").count();
  await shot("01-loaded");

  // frame times while panning / zooming (requestAnimationFrame deltas)
  report.frames = await page.evaluate(async () => {
    const frames = []; let last = performance.now(), run = true;
    const tick = () => { const n = performance.now(); frames.push(n - last); last = n; if (run) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const canvas = document.querySelector(".maplibregl-canvas");
    const r = canvas.getBoundingClientRect();
    const fire = (type, x, y) => canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, buttons: 1 }));
    for (let k = 0; k < 3; k++) {  // drag the map around
      let x = r.left + r.width / 2, y = r.top + r.height / 2;
      fire("mousedown", x, y);
      for (let i = 0; i < 20; i++) { x += 12 * (k % 2 ? -1 : 1); y += 5; fire("mousemove", x, y); await new Promise(res => setTimeout(res, 16)); }
      fire("mouseup", x, y);
    }
    for (const d of [1, -1]) {  // zoom in and out with the wheel
      for (let i = 0; i < 5; i++) { canvas.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -120 * d, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })); await new Promise(res => setTimeout(res, 60)); }
    }
    await new Promise(res => setTimeout(res, 800));
    run = false;
    const gl = /** @type {any} */ (document.querySelector(".maplibregl-canvas")).getContext("webgl2");
    const dbg = gl && gl.getExtension("WEBGL_debug_renderer_info");
    frames.sort((a, b) => a - b);
    const p = q => Math.round(frames[Math.min(frames.length - 1, Math.floor(frames.length * q))]);
    return { n: frames.length, median: p(0.5), p95: p(0.95), max: p(1), gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "?" };
  });
  await idle();
  await shot("02-after-pan");

  if (stepsFile) {
    const mod = await import(pathToFileURL(path.resolve(stepsFile)).href);
    await mod.default(page, { shot, fail, report, idle });
  }
  // map start-up (WebGL context, shader compilation: ~250-400 ms in MapLibre itself) is judged separately
  const tasks = await page.evaluate(() => /** @type {any} */ (window).__longTasks);
  report.longTasks = tasks.filter(x => x.t >= readyAt).map(x => x.d);
  report.startupTasks = tasks.filter(x => x.t < readyAt).map(x => x.d);
} catch (e) {
  fail(`check aborted: ${e.message}`);
  await shot("99-error").catch(() => {});
}
await browser.close();

// ------------------------------------------------------------ verdict
if (report.errors.length) fail(`${report.errors.length} console/page error(s)`);
if (report.failedRequests.length) fail(`${report.failedRequests.length} failed request(s)`);
if (report.readyMs > 10000) fail(`slow start: ${report.readyMs} ms until ready`);
if (report.canvases > 6) fail(`${report.canvases} canvases (expected one map canvas; per-marker canvases make the page lag)`);
if (report.frames && report.frames.p95 > 100) fail(`janky: 95% of frames under ${report.frames.p95} ms (want < 100 ms with software GL)`);
const bigTasks = (report.longTasks || []).filter(d => d > 400);
if (bigTasks.length) fail(`long main-thread blocks: ${bigTasks.join(", ")} ms`);
const bigStart = (report.startupTasks || []).filter(d => d > 800);
if (bigStart.length) fail(`long main-thread blocks during start-up: ${bigStart.join(", ")} ms`);

console.log(JSON.stringify(report, null, 1));
console.log(problems.length ? `\nCHECK FAILED:\n- ${problems.join("\n- ")}` : "\nCHECK OK");
process.exit(problems.length ? 1 : 0);
