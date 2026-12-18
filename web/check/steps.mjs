// Project-specific check steps (npm run check -- --steps check/steps.mjs).
// Run against `python server/server.py --demo` (replays server/tests/samples).

/** @param {import("playwright").Page} page */
export default async function (page, { shot, fail, idle }) {
  const wait = ms => page.waitForTimeout(ms);
  const seen = sel => page.locator(sel).isVisible();
  const layer = id => page.evaluate(i => /** @type {any} */ (window).__map.getLayoutProperty(i, "visibility") || "visible", id);
  const features = src => page.evaluate(s => /** @type {any} */ (window).__map.querySourceFeatures(s).length, src);
  const open = async () => { await page.locator("#list .row").first().click(); await wait(1500); };

  // start: pictures on the map, list closed, railway lines without a switcher
  if (await seen("#side")) fail("the list should start closed");
  if (!(await features("vehicles"))) fail("no vehicles on the map");
  const pics = await page.evaluate(() => /** @type {any} */ (window).__map.listImages().filter(i => i.startsWith("icons/")).length);
  if (!pics) fail("no loco pictures loaded");
  if (!/\d+ freight train/.test(await page.locator("#status").innerText())) fail("number of freight trains missing");
  if (!/^\d\d:\d\d:\d\d$/.test(await page.locator("#clock").innerText())) fail("clock missing");

  // header: status below the logo; diesel locos have an exhaust cloud, electric ones do not
  const box = async sel => /** @type {{x: number, y: number, width: number, height: number}} */ (await page.locator(sel).boundingBox());
  const b = await box("#brand"), s = await box("#status");
  if (s.y < b.y + b.height - 2 || Math.abs(s.x - b.x) > 4) fail("status is not below the logo");
  const wrong = await page.evaluate(() => /** @type {any} */ (window).__map.getSource("vehicles").serialize().data.features
    .filter(f => /^9[28]/.test(f.properties.key) !== f.properties.smoke >= 0).length);
  if (wrong) fail(`${wrong} vehicles with a wrong exhaust cloud`);

  // railway lines button above the (i): infrastructure / electrification
  const rail = () => page.evaluate(() => /** @type {any} */ (window).__map.getGlobalState().tracks);
  const rb = await box("#rails .railbtn"), ib = await box(".maplibregl-ctrl-attrib-button");
  if (rb.y + rb.height > ib.y || Math.abs(rb.x + rb.width / 2 - ib.x - ib.width / 2) > 14) fail("layer button is not above the (i)");
  if (await rail() !== "usage") fail("does not start with the infrastructure");
  const icon = () => page.locator("#rails .railbtn svg").first().innerHTML(), i0 = await icon();
  await page.locator("#rails .railbtn").click(); await idle();
  if (await rail() !== "voltage_frequency" || await icon() === i0) fail("a click did not change to electrification");
  if (await seen("#rails .railmenu")) fail("the railway lines button should not open a list");
  await page.locator("#rails .railbtn").click(); await idle();
  if (await rail() !== "usage" || await icon() !== i0) fail("did not go back to the infrastructure");

  // freight trains: cone of light in the direction of travel while moving, glow while standing
  const light = await page.evaluate(() => {
    const w = /** @type {any} */ (window), by = new Map(w.__S.vehicles.map((/** @type {any} */ v) => [v.id, v]));
    const f = w.__map.getSource("vehicles").serialize().data.features.map((/** @type {any} */ x) => x.properties).filter((/** @type {any} */ p) => p.ring);
    return { beams: f.filter((/** @type {any} */ p) => p.beam != null).length, image: w.__map.hasImage(`rm-beam-${f[0]?.ring}`),
      wrong: f.filter((/** @type {any} */ p) => p.beam !== (by.get(p.key).moving ? by.get(p.key).bearing : null)).length };
  });
  if (!light.beams || !light.image || light.wrong) fail(`light of the moving trains: ${JSON.stringify(light)}`);

  // time bar dragged fast on a slow line: one request at a time, only newer wishes are drawn, quiet soon after letting go
  let waiting = 0, most = 0, asked = 0;
  await page.route("**/api/state?ts=*", async r => {
    asked++; most = Math.max(most, ++waiting);
    await wait(100 + asked * 137 % 400);
    waiting--; await r.continue().catch(() => {});
  });
  const drag = await page.evaluate(async () => {
    const tb = /** @type {any} */ (window).__tb, s = tb.el.slider, n = tb.snaps.length, sleep = ms => new Promise(r => setTimeout(r, ms));
    const shown = [], change = tb.o.onChange; tb.o.onChange = x => { shown.push(tb.ts); change?.(x); };
    for (let i = 1; i <= 40; i++) { s.value = String(Math.max(0, n - 1 - i * Math.max(1, Math.floor(n / 60)))); s.dispatchEvent(new Event("input")); await sleep(25); }
    const want = tb.snaps[+s.value], t0 = performance.now();
    while (tb.ts !== want && performance.now() - t0 < 5000) await sleep(20);
    const ms = Math.round(performance.now() - t0), k = shown.length;
    await sleep(1200); tb.o.onChange = change;
    return { n, ms, right: tb.ts === want && /** @type {any} */ (window).__S.ts === want, after: shown.length - k, back: shown.some((x, i) => i && x > shown[i - 1]) };
  });
  await page.unroute("**/api/state?ts=*");
  console.log("time bar dragged:", JSON.stringify({ ...drag, asked, most }));
  if (most > 1 || !drag.right || drag.ms > 1500 || drag.after || drag.back) fail("time bar: vehicles move on after dragging the slider");
  await page.evaluate(() => /** @type {any} */ (window).__tb.goLive()); await idle();

  // ORM's shade over tunnels is translucent: the tracks below stay visible
  const shade = await page.evaluate(() => /** @type {any} */ (window).__map.getStyle().layers.filter(l => l.id.endsWith("_tunnel_cover")).map(l => JSON.stringify(l.paint["line-color"])));
  if (!shade.length || shade.some(c => c.includes("interpolate"))) fail("tunnel shade missing or mixed with another colour");

  // the selected vehicle has a pulsing glow (its image changes)
  const glow = () => page.evaluate(() => { const i = /** @type {any} */ (window).__map.getImage("rm-pulse-ff3b3b"); return i ? i.data.data.reduce((n, x, k) => (n * 31 + x + k) % 1e9, 7) : 0; });
  const g0 = await glow(); await wait(400);
  if (!g0 || await glow() !== g0) fail("glow missing, or it moves although nothing is selected");
  await page.locator("#menuBtn").click(); await page.locator("#list .row").first().click(); await wait(800);
  const g1 = await glow(); await wait(400);
  if (await glow() === g1) fail("glow of the selected vehicle does not pulse");
  await page.keyboard.press("Escape"); await page.locator("#menuBtn").click(); await wait(800);

  // railcars never count as freight, also after an empty run with a freight number (type T)
  const railcars = await page.evaluate(() => {
    const S = /** @type {any} */ (window).__S, v = S.vehicles.find(x => x.kind === "loco" && /^9[45]/.test(x.id));
    if (!v) return "none in the data";
    const on = () => /** @type {any} */ (window).__map.getSource("vehicles").serialize().data.features.some(f => /^9[345]/.test(f.properties.key));
    const was = { ...v };
    S.freightIds.add(v.id); v.moved = S.ts;
    document.getElementById("search")?.dispatchEvent(new Event("input"));      // render again
    return new Promise(r => setTimeout(() => { const bad = on(); S.freightIds.delete(v.id); Object.assign(v, was); r(bad ? "shown" : "hidden"); }, 600));
  });
  console.log("railcar after an empty freight run:", railcars);
  if (railcars === "shown") fail("a railcar is shown although passenger trains are off");

  // freight locos without a train are faint only when they have not moved for hours
  const faint = await page.evaluate(() => {
    const S = /** @type {any} */ (window).__S, out = { active: 0, idle: 0, wrong: 0 };
    for (const f of /** @type {any} */ (window).__map.getSource("vehicles").serialize().data.features) {
      const v = S.vehicles.find(x => x.id === f.properties.key);
      if (v?.kind !== "loco" || f.properties.scale < 0.7) continue;      // < 0.7: border shuttles
      const on = v.moving || !!v.moved;
      out[on ? "active" : "idle"]++;
      if ((f.properties.opacity === 1) !== on) out.wrong++;
    }
    return out;
  });
  console.log("freight locos without a train:", JSON.stringify(faint));
  if (faint.wrong) fail(`${faint.wrong} freight locos wrongly faint or not`);

  // the clouds move: the image data changes
  const frame = () => page.evaluate(() => /** @type {any} */ (window).__map.getImage("rm-smoke-0").data.data.reduce((n, x, i) => (n * 31 + x + i) % 1e9, 7));
  const f0 = await frame(); await wait(400);
  if (await frame() === f0) fail("exhaust clouds do not move");

  // a click on a picture opens the vehicle (not only the list)
  const at = await page.evaluate(() => {
    const w = /** @type {any} */ (window), v = w.__S.vehicles.find(x => x.kind === "freight");
    w.__map.jumpTo({ center: [v.lon, v.lat], zoom: 12 });
    const p = w.__map.project([v.lon, v.lat]); return { x: p.x, y: p.y };
  });
  await idle();
  await page.mouse.click(at.x, at.y);
  await wait(1500);
  if (!(await seen("#detail"))) fail("a click on a train did not open it");
  await page.keyboard.press("Escape"); await wait(400);

  // list -> vehicle: panel, own time bar with 24 h, track on the map
  await page.locator("#menuBtn").click();
  if (!(await page.locator("#list .row").count())) return fail("list is empty");
  // transfer runs around Záhony: only listed with their switch
  const shuttles = () => page.locator("#list .row").filter({ hasText: /(Záhony|Fényeslitke|Eperjeske|Mándok)\S*( \S+)? → (Csop|Záhony-R|Fényeslitke|Eperjeske)/ }).count();
  if (await shuttles()) fail("Záhony–Csop shuttles in the list");
  const rows0 = await page.locator("#list .row").count();
  await page.locator('#moreChips .chip[data-key="shuttle"]').click(); await wait(300);
  const listed = await page.locator("#list .row").count() - rows0;
  console.log(`Záhony–Csop locos listed with the switch: ${listed}`);
  await page.locator('#moreChips .chip[data-key="shuttle"]').click(); await wait(300);
  await open();
  if (!(await seen("#detail"))) fail("panel did not open after a list click");
  if (!(await seen("#trackbar")) || await seen("#timebar")) fail("the vehicle's time bar did not replace the global one");
  const heights = () => page.evaluate(() => {
    const h = (/** @type {string} */ id) => Math.round(document.getElementById(id)?.getBoundingClientRect().height || 0);
    const track = h("trackbar"); document.body.classList.remove("trackbar-open"); const time = h("timebar"); document.body.classList.add("trackbar-open");
    return [track, time];
  });
  const [ht, hg] = await heights();
  if (!ht || ht !== hg) fail(`bottom bar changes its height: ${hg} px, with a vehicle ${ht} px`);
  if (!(await page.locator('#trackbar .seg [data-n="1"].on').count())) fail("does not start with 24 h");
  if (!(await page.locator("#trackbar .live.on").count())) fail("vehicle not live at first");
  if (!/[#&]loco=\d{12}/.test(page.url())) fail("no loco= in the URL");
  await shot("03-loco");

  // the slider goes into the past: marker instead of the live vehicles, speed shown; L = live again
  const trackLen = await page.evaluate(() => /** @type {any} */ (window).__bar.points.length);
  if (trackLen < 2) fail(`track has only ${trackLen} points`);
  await page.keyboard.press("ArrowLeft"); await wait(300);
  if (await page.locator("#trackbar .live.on").count()) fail("still live after a step back");
  // the other vehicles follow the slider; the opened one is only the marker of its track
  const follows = async (/** @type {string} */ what) => {
    await page.waitForFunction(() => { const w = /** @type {any} */ (window); return w.__S.past?.ts === w.__bar.ts; }, null, { timeout: 5000 }).catch(() => {});
    await wait(300);
    const r = await page.evaluate(async () => {
      const w = /** @type {any} */ (window), P = w.__S.past, want = (await (await fetch(`api/state?ts=${w.__bar.ts}`)).json()).trains;
      const pos = (/** @type {any[]} */ l) => l.map(v => `${v.id} ${v.lat} ${v.lon}`).sort().join("|");
      const onMap = w.__map.getSource("vehicles").serialize().data.features.map((/** @type {any} */ f) => f.properties.key);
      return { ts: P?.ts === w.__bar.ts, same: !!P && pos(P.vehicles) === pos(want), n: onMap.length, sel: onMap.includes(w.__S.sel) };
    });
    if (!r.ts || !r.same || !r.n || r.sel) fail(`other vehicles do not follow the slider (${what}): ${JSON.stringify(r)}`);
  };
  await follows("step back");
  if (!(await page.locator("#status.hist").count())) fail("status does not show the moment of the slider");
  await page.evaluate(() => { const b = /** @type {any} */ (window).__bar; for (let i = 0; i < 30; i++) b.to(Math.round(b.points.length * i / 60)); });
  await follows("slider dragged");
  if (!/km\/h|standing/.test(await page.locator("#trackbar .info").innerText())) fail("no speed at the slider");
  await shot("04-past");
  await page.keyboard.press("l"); await wait(300);
  if (!(await page.locator("#trackbar .live.on").count())) fail("L did not go back to live");
  if (await layer("vehicles") !== "visible") fail("vehicles hidden in live mode");
  if (await page.evaluate(() => /** @type {any} */ (window).__S.past)) fail("vehicles still from the past in live mode");

  // playback from the end starts at the beginning and moves; speed button steps
  await page.keyboard.press("Space"); await wait(900);
  const cur = await page.evaluate(() => /** @type {any} */ ({ c: window["__bar"].cur, p: window["__bar"].playing }));
  if (!cur.p && trackLen > 20) fail("Space did not start the playback");
  if (cur.p && !(cur.c > 0 && cur.c < trackLen - 1)) fail(`playback does not move (${cur.c})`);
  await page.keyboard.press("Space"); await wait(200);
  const sp = await page.locator("#trackbar .speed").innerText();
  await page.keyboard.press("e");
  if (await page.locator("#trackbar .speed").innerText() === sp) fail("E did not change the speed");

  // ranges
  if ((await page.locator("#trackbar .seg button").allInnerTexts()).join() !== "24h,3d,7d,14d") fail("range buttons");
  for (const n of ["3", "14", "1"]) {
    await page.locator(`#trackbar .seg [data-n="${n}"]`).click(); await wait(900);
    if (!(await page.locator(`#trackbar .seg [data-n="${n}"].on`).count())) fail(`range ${n} did not switch`);
  }
  if (/[#&]days=/.test(page.url())) fail("days= in the URL for the default range");

  // calendar: Esc closes it first, then the vehicle; the back button closes the vehicle too
  await page.locator("#trackbar .daybtn").click();
  if (!(await page.locator("#trackbar .cal.open .calgrid button").count())) fail("calendar did not open");
  await page.keyboard.press("Escape");
  if (await page.locator("#trackbar .cal.open").count()) fail("Esc did not close the calendar");
  if (!(await seen("#detail"))) fail("Esc closed the vehicle together with the calendar");
  await page.goBack(); await wait(500);
  if (await seen("#detail") || await seen("#trackbar") || !(await seen("#timebar"))) fail("back button did not close the vehicle");
  if (/[#&]loco=/.test(page.url())) fail("loco= still in the URL after closing");
  if (await page.evaluate(() => /** @type {any} */ (window).__map.getSource("track").serialize().data?.features?.length)) fail("track left on the map after closing");

  // global time bar: the past of all vehicles; a vehicle opened there starts at that moment
  await page.locator("#timebar .stepPrev").click(); await wait(300);
  await page.locator("#timebar .stepPrev").click(); await wait(800);
  if (!/[#&]t=\d+/.test(page.url())) fail("no t= in the URL after stepping back");
  if (!(await page.locator("#status.hist").count())) fail("status does not show history mode");
  const t0 = await page.evaluate(() => /** @type {any} */ (window).__S.ts);
  await open();
  if (await page.locator("#trackbar .live.on").count()) fail("a vehicle opened in the past is live");
  if (await page.evaluate(() => /** @type {any} */ (window).__S.ts) !== t0) fail("opening a vehicle in the past moved the global time");
  if (await layer("vehicles") !== "visible") fail("a click in the past hid the other vehicles");
  await page.keyboard.press("ArrowLeft"); await wait(200);
  await follows("from the history");
  await page.keyboard.press("ArrowRight"); await wait(200);
  if (await layer("vehicles") !== "visible") fail("vehicles not back at the moment of the map");
  if (await page.evaluate(() => /** @type {any} */ (window).__S.past)) fail("not back at the moment of the map");
  // the same for one that has been standing all the time (no stored point at that moment)
  const still = await page.evaluate(async () => {
    const w = /** @type {any} */ (window), at = w.__S.ts;
    for (const v of w.__S.vehicles.filter(x => !x.moving).slice(0, 5)) {
      await w.__bar.open(v.id, { at });
      if (w.__bar.live || w.__bar.ts !== at) return `${v.id}: live ${w.__bar.live}, ${w.__bar.ts} instead of ${at}`;
    }
    return "";
  });
  // moving ones too: some have no stored point at exactly that moment
  const hidden = await page.evaluate(async () => {
    const w = /** @type {any} */ (window), at = w.__S.ts, bad = [];
    for (const v of w.__S.vehicles.filter(x => x.moving).slice(0, 25)) { await w.__bar.open(v.id, { at }); if (!w.__bar.others || w.__bar.live) bad.push(v.id); }
    return bad;
  });
  if (hidden.length) fail(`opened in the past, these hid the other vehicles: ${hidden.join(" ")}`);
  if (still) fail(`standing vehicle not opened at the past moment (${still})`);
  await page.keyboard.press("l"); await wait(1200);
  if (/[#&]t=/.test(page.url())) fail("t= still in the URL after going live from a vehicle");
  await page.keyboard.press("Escape"); await wait(400);
  if (await seen("#detail")) fail("Esc did not close the vehicle");
  if (!(await page.locator("#timebar .live.on").count())) fail("not live after closing");

  // live map, slider in the past: another vehicle clicked there opens at the same moment, closing brings the present back
  await open();
  await page.evaluate(() => { const b = /** @type {any} */ (window).__bar; b.to(Math.round(b.points.length / 2)); });
  await follows("before the click");
  const was = await page.evaluate(() => ({ ts: /** @type {any} */ (window).__bar.ts, sel: /** @type {any} */ (window).__S.sel }));
  if (!(await page.locator("#list .row").first().isVisible())) { await page.locator("#menuBtn").click(); await wait(300); }
  await page.locator("#list .row:not(.sel):not(.on)").nth(1).click(); await wait(1500);
  const now = await page.evaluate(() => { const w = /** @type {any} */ (window); return { ts: w.__bar.ts, sel: w.__S.sel, live: w.__bar.live }; });
  if (now.sel === was.sel || now.live || now.ts > was.ts || now.ts < was.ts - 120) fail(`vehicle clicked in the past: ${JSON.stringify([was, now])}`);
  await follows("other vehicle");
  await shot("05-past-all");
  for (let i = 0; i < 3 && await seen("#detail"); i++) { await page.keyboard.press("Escape"); await wait(300); }
  if (await page.evaluate(() => /** @type {any} */ (window).__S.past)) fail("past vehicles still shown after closing");

  // more vehicles: passenger trains in the header, others in the list
  const n0 = await page.locator("#list .row").count();
  await page.locator('#chips .chip[data-key="passenger"]').click();
  await page.locator('#moreChips .chip[data-key="other"]').click(); await wait(600);
  if (!(await page.locator("#list .row").count() > n0)) fail("switches did not add vehicles");
  await shot("05-all-vehicles");
  await page.locator('#chips .chip[data-key="passenger"]').click();
  await page.locator('#moreChips .chip[data-key="other"]').click();
  await page.locator("#menuBtn").click();

  // loco table: opens, sorts, Esc closes it, a row click opens the loco
  await page.locator("#locoBtn").click(); await wait(600);
  if (!(await page.locator("#locos:not([hidden]) #locoTable tr[data-id]").count())) fail("loco table empty");
  await page.locator('#locoTable th[data-sort="evn"]').click();
  await shot("06-locos");
  await page.keyboard.press("Escape");
  if (await page.locator("#locos:not([hidden])").count()) fail("Esc did not close the loco table");
  await page.locator("#locoBtn").click();
  await page.locator("#locoTable tr[data-id]").first().click(); await wait(900);
  if (await page.locator("#locos:not([hidden])").count()) fail("loco table stayed open after a row click");
  if (!(await seen("#detail"))) fail("row click in the loco table did not open the loco");
  await page.keyboard.press("Escape"); await wait(300);

  // live stream: nothing from YouTube before the hover; covered until its buttons are gone; kept for the next hover
  const YT = "https://www.youtube-nocookie.com";
  await page.route(YT + "/**", r => r.fulfill({ contentType: "text/html", body:        // test without YouTube
    `<script>let end = 50000, cur = end; const say = playerState => parent.postMessage(JSON.stringify({ info: { playerState, currentTime: cur,
      progressState: { seekableStart: 0, seekableEnd: end } } }), "*");
      setTimeout(() => say(1), 300);
      onmessage = e => { const m = JSON.parse(e.data); if (m.func === "seekTo") { cur = m.args[0]; say(3); setTimeout(() => say(1), 200); } if (m.func === "playVideo") say(1); };
      setTimeout(() => say(2), 6000);</script>`+ 'player' }));
  if (await page.locator("iframe").count()) fail("stream loaded without a hover");
  const CAM = '.cam-marker[aria-label="Live stream: Freilassing station"]';
  await page.evaluate(() => /** @type {any} */ (window).__map.jumpTo({ center: [12.970909, 47.837859], zoom: 4 })); await wait(300);
  if (!(await seen(CAM))) fail("camera icon missing when zoomed out");
  await page.evaluate(() => /** @type {any} */ (window).__map.jumpTo({ center: [12.970909, 47.837859], zoom: 8 })); await wait(300);
  if (await page.locator(".cam-marker:visible").count() !== 5) fail("camera icons missing at zoom 8");
  await page.locator(CAM).hover(); await wait(1000);
  const src = await page.locator(".cam-video iframe").getAttribute("src") || "";
  if (!/mute=1/.test(src) || !/controls=0/.test(src)) fail("stream not muted or with controls");
  await page.locator(".cam-video iframe.early").waitFor({ timeout: 3500 }).catch(() => fail("the first start of the stream is not shown at once"));
  if (await page.locator(".cam-video iframe.early:not(.ready)").count() && !(await seen(".cam-video .pic i"))) fail("YouTube's pause button is not covered at the first start");
  await wait(4800);
  if (!(await page.locator(".cam-video iframe.ready").count())) fail("stream stays covered");
  await page.mouse.move(300, 300); await wait(500);
  if (await seen(".cam-pop")) fail("stream still shown after leaving the icon");
  await page.locator(CAM).hover(); await wait(300);
  if (!(await seen(".cam-video iframe.ready"))) fail("second hover does not show the stream at once");
  await page.locator(CAM).click(); await page.mouse.move(300, 300); await wait(500);
  if (!(await seen(".cam-pop"))) fail("a click does not keep the stream open");
  // a pause (browser in the background) keeps the last picture; going back loads behind the running picture
  await wait(3000);
  if (!(await seen(".cam-video iframe.ready"))) fail("a pause covered the stream");
  if (!(await seen(".cam-video .past input"))) fail("no slider to go back in the opened stream");
  if (await page.locator(".cam-video button").count()) fail("only the slider is wanted below the stream");
  const back = (/** @type {number} */ s) => page.locator(".cam-video input").evaluate((x, s) => {
    /** @type {HTMLInputElement} */ (x).value = String(-s); x.dispatchEvent(new Event("input")); x.dispatchEvent(new Event("change"));
  }, s);
  await back(1200); await wait(1500);
  if (await page.locator(".cam-video iframe").count() !== 2 || !(await seen(".cam-video iframe.ready"))) fail("the picture did not stay while going back");
  await wait(4500);
  if (await page.locator(".cam-video iframe").count() !== 1 || !(await seen(".cam-video iframe.ready"))) fail("the past did not replace the live picture");
  if (await page.locator(".cam-video .past b.on").count() || await page.locator(".cam-video input").inputValue() !== "-1200") fail("bar of the stream does not show the past");
  await page.keyboard.press("Escape"); await wait(200);
  if (await seen(".cam-pop")) fail("Esc did not hide the stream");
  // plain video streams: hovering shows the moving picture, with the owner named
  for (const name of ["Plattling", "Straubing"]) {
    const m = page.locator(`.cam-marker[aria-label="Live stream: ${name} station"]`);
    await page.evaluate(n => /** @type {any} */ (window).__map.jumpTo({ center: n === "Plattling" ? [12.864, 48.779] : [12.575, 48.877], zoom: 9 }), name); await wait(300);
    await m.hover();
    await page.locator(".cam-pop:not(.off) .cam-video.hls video.ready").waitFor({ timeout: 8000 }).catch(() => fail(`${name}: no picture`));
    const t = () => page.locator(".cam-pop:not(.off) .cam-video.hls video").evaluate(v => /** @type {HTMLVideoElement} */ (v).currentTime).catch(() => -1);
    const t0 = await t(); await wait(1200);
    if (!(await t() > t0)) fail(`${name}: picture does not move`);
    if (!(await page.locator(".cam-pop:visible .credit a").count())) fail(`${name}: owner not named`);
    await shot(`06-cam-${name.toLowerCase()}`);
    await page.mouse.move(300, 300); await wait(500);
    if (await page.locator(".cam-pop:visible").count()) fail(`${name}: still shown after leaving the icon`);
  }
  // the header button: one camera after the other, then off
  /** names of the streams that are kept open */
  const pinned = () => page.locator(".cam-marker.on").evaluateAll(a => a.map(x => x.getAttribute("aria-label")).join());
  for (const want of ["Petržalka", "Freilassing", "Čerčany", "Plattling", "Straubing", ""]) {
    await page.locator("#camBtn").click(); await wait(900);
    const now = await pinned();
    if (want ? !now.includes(want) || now.includes(",") : now) fail(`stream button: "${want || "off"}" expected, "${now}" is open`);
    if (await page.locator(".cam-pop:visible").count() !== (want ? 1 : 0)) fail(`stream button: wrong number of videos at "${want || "off"}"`);
  }
  if (await page.locator(".maplibregl-ctrl-zoom-in").count()) fail("zoom buttons on the map");

  // Google Earth gets the place and a sensible camera distance
  const url = await page.evaluate(() => {
    const open = window.open; let u = "";
    window.open = /** @type {any} */ (x => { u = String(x); return null; });
    /** @type {any} */ (document.getElementById("earthBtn")).click(); window.open = open; return u;
  });
  const m = url.match(/^https:\/\/earth\.google\.com\/web\/@([\d.]+),([\d.]+),150a,(\d+)d,/);
  if (!m || +m[3] < 300 || +m[3] > 5e6) fail(`Google Earth link wrong: ${url}`);

  // idle: the status says paused, the next mouse move resumes
  await page.evaluate(() => { const tb = /** @type {any} */ (window).__tb; tb.lastActivity = Date.now() - tb.o.idleMs - 1000; tb.setPaused(true); });
  if (!/Paused/.test(await page.locator("#status").innerText())) fail("no paused status when idle");
  await page.mouse.move(600, 400); await page.mouse.move(620, 420); await wait(400);
  if (/Paused/.test(await page.locator("#status").innerText())) fail("still paused after a mouse move");

  // the days of both calendars do not overlap
  const days = async (/** @type {string} */ bar) => {
    await page.locator(`${bar} .daybtn`).click(); await wait(200);
    const bad = await page.evaluate(b => {
      const r = [...document.querySelectorAll(`${b} .calgrid button`)].map(x => x.getBoundingClientRect());
      return !r.length || r.some((a, i) => r.some((c, j) => j > i && a.left < c.right - .5 && c.left < a.right - .5 && a.top < c.bottom - .5 && c.top < a.bottom - .5));
    }, bar);
    if (bad) fail(`days overlap in the calendar of ${bar}`);
    await shot(`06-calendar-${bar.slice(1)}`);
    await page.keyboard.press("Escape"); await wait(200);
  };
  if (await page.title() !== "holateher") fail("tab title");
  await days("#timebar");

  // settings: other vehicles in the past can be switched off, also while the slider is there
  if (!(await page.locator("#list .row").first().isVisible())) { await page.locator("#menuBtn").click(); await wait(300); }
  await open();
  await days("#trackbar");
  await page.evaluate(() => { const b = /** @type {any} */ (window).__bar; b.to(Math.round(b.points.length / 2)); });
  await follows("before the setting");
  await page.locator("#setBtn").click();
  await shot("06-settings");
  await page.locator("#setOthers").click(); await wait(300);
  if (await layer("vehicles") !== "none" || await page.evaluate(() => /** @type {any} */ (window).__S.past)) fail("setting did not hide the other vehicles in the past");
  await page.locator("#setOthers").click();
  await follows("switched on again");
  if (await layer("vehicles") !== "visible") fail("setting did not bring the other vehicles back");
  await page.keyboard.press("Escape");
  if (await seen("#settings") || !(await seen("#detail"))) fail("Esc did not close only the settings");
  await page.keyboard.press("Escape"); await wait(300);

  // own location: blocked = message; allowed = dot in the middle of the map, off again with a second click
  const at0 = await page.evaluate(() => { const m = /** @type {any} */ (window).__map; return { center: m.getCenter().toArray(), zoom: m.getZoom() }; });
  const ctx = page.context();
  await ctx.grantPermissions([]);
  await page.locator("#loc button").click(); await wait(500);
  if (!(await page.locator("#loc span").isVisible()) || await page.locator("#loc .on").count()) fail("no message when the location is blocked");
  await ctx.setGeolocation({ latitude: 47.2, longitude: 18.4, accuracy: 900 }); await ctx.grantPermissions(["geolocation"]);
  await page.locator("#loc button").click(); await wait(3500);
  const off = await page.evaluate(() => { const r = document.querySelector(".loc-dot")?.getBoundingClientRect(); return r ? Math.hypot(r.x + r.width / 2 - innerWidth / 2, r.y + r.height / 2 - innerHeight / 2) : -1; });
  if (off < 0 || off > 60) fail(`location dot missing or not in the middle (${off})`);
  if (!(await page.locator("#setLoc").isChecked())) fail("settings do not show that the location is on");
  await shot("06-location");
  await page.locator("#loc button").click(); await wait(200);
  if (await page.locator(".loc-dot").count()) fail("location dot still there after switching off");
  await ctx.clearPermissions();
  await page.evaluate(v => /** @type {any} */ (window).__map.jumpTo(v), at0); await wait(500);

  // F3 + C copies the debug info and does not open the view
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (/** @type {string} */ s) => { /** @type {any} */ (window).__copied = s; } } }); });
  await page.keyboard.down("F3"); await page.keyboard.press("c"); await page.keyboard.up("F3"); await wait(200);
  const copied = await page.evaluate(() => /** @type {any} */ (window).__copied || "");
  if (!/Zoom .*\n[\s\S]*Address http/.test(copied) || !(await seen(".rm-copied"))) fail("F3 + C did not copy the debug info");
  if (await page.locator(".rm-debug").count()) fail("F3 + C opened the debug view");
  // F3 debug view
  await page.keyboard.press("F3"); await wait(400);
  if (!(await page.locator(".rm-debug").count())) fail("F3 did not open the debug view");
  await page.keyboard.press("F3");

  if (await seen("#side")) { await page.locator("#menuBtn").click(); await wait(300); }
  if (await seen("#detail")) { await page.keyboard.press("Escape"); await wait(300); }
  // phone layout: menu, list, loco at the top, nothing wider than the screen
  await page.setViewportSize({ width: 390, height: 844 }); await wait(500);
  await idle();
  await shot("07-phone");
  const wide = async what => { if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth)) fail(`${what} wider than the phone screen`); };
  await wide("page");
  await page.locator("#toolsBtn").click();
  if (!(await seen("#tools"))) fail("menu did not open on the phone");
  await shot("08-phone-menu");
  await page.locator("#setBtn").click(); await wait(200);
  if (!(await seen("#settings"))) fail("settings did not open on the phone");
  await wide("settings"); await shot("08-phone-settings");
  await page.keyboard.press("Escape"); await page.locator("#toolsBtn").click();
  await page.locator("#menuBtn").click();
  if (!(await page.locator("#side.open").count()) || await seen("#tools")) fail("List did not open from the phone menu");
  await shot("09-phone-list");
  await open();
  if (await page.locator("#side.open").count()) fail("list stayed open after picking a train on the phone");
  if (!(await seen("#detail")) || !(await seen("#trackbar"))) fail("vehicle did not open on the phone");
  const [pt, pg] = await heights();
  if (!pt || pt !== pg) fail(`bottom bar changes its height on the phone: ${pg} px, with a vehicle ${pt} px`);
  await wide("vehicle view");
  await shot("10-phone-loco");
  await page.setViewportSize({ width: 1400, height: 900 });
}
