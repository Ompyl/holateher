// Project-specific check steps (npm run check -- --steps check/steps.mjs).
// Run against `python server/server.py --demo` (replays server/tests/samples).

/** @param {import("playwright").Page} page */
export default async function (page, { shot, fail, idle }) {
  // a vehicle from the list opens the detail panel with its track and the trains it ran
  const row = page.locator("#list .row").first();
  if (!(await row.count())) return fail("list is empty");
  await row.click();
  await page.waitForTimeout(1200);
  if (!(await page.locator("#detail").isVisible())) fail("detail panel did not open after a list click");
  const dt = await page.locator("#detail").innerText();
  if (!dt.includes("Track")) fail("no track section in the detail");
  if (!/Freight|Train/.test(dt)) fail("detail does not show the train");
  if (!(await page.locator("#detail table tr.jump").count())) fail("no train rows in the detail");
  if (!/[#&]loco=/.test(page.url())) fail("no loco= in the URL");
  const trackN = await page.evaluate(() => /** @type {any} */ (window).__map.querySourceFeatures("track").length);
  if (!trackN) fail("no track drawn for the selected vehicle");
  await page.locator('#detail [data-range="3"]').click();
  await page.waitForTimeout(700);
  if (!(await page.locator('#detail [data-range="3"].on').count())) fail("range button did not switch");
  await shot("03-detail");

  // the browser back button closes the detail (phones: Android back) and keeps the page
  await page.goBack();
  await page.waitForTimeout(400);
  if (await page.locator("#detail").isVisible()) fail("back button did not close the detail panel");
  if (/[#&]loco=/.test(page.url())) fail("loco= still in the URL after closing");
  await row.click();
  await page.waitForTimeout(800);

  // time bar: one snapshot back leaves live mode and puts t= into the URL
  await page.locator("#timebar .stepPrev").click();
  await page.waitForTimeout(600);
  if (await page.locator("#timebar .live.on").count()) fail("still live after stepping back");
  if (!/[#&]t=\d+/.test(page.url())) fail("no t= in the URL after stepping back");
  if (!(await page.locator("#status.hist").count())) fail("status does not show history mode");

  // calendar opens; Esc closes the calendar first and leaves the detail open
  await page.locator("#timebar .daybtn").click();
  if (!(await page.locator("#timebar .cal.open .calgrid button").count())) fail("calendar did not open");
  await shot("04-calendar");
  await page.keyboard.press("Escape");
  if (await page.locator("#timebar .cal.open").count()) fail("Esc did not close the calendar");
  if (!(await page.locator("#detail").isVisible())) fail("Esc closed the detail together with the calendar");

  // next Esc closes the detail; L returns to live mode
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  if (await page.locator("#detail").isVisible()) fail("Esc did not close the detail panel");
  await page.keyboard.press("l");
  await page.waitForTimeout(600);
  if (!(await page.locator("#timebar .live.on").count())) fail("L did not return to live mode");
  if (/[#&]t=/.test(page.url())) fail("t= still in the URL in live mode");

  // railway layer switcher: dropdown with pictograms; Electrification keeps the other modes' layers hidden
  await page.locator("#railCtl .railbtn").click();
  if (!(await page.locator("#railCtl .railmenu:not([hidden]) button").count())) fail("rails menu did not open");
  await shot("05-rails-menu");
  await page.locator('#railCtl .railmenu button[data-mode="off"]').click();
  await page.locator("#railCtl .railbtn").click();
  await page.locator('#railCtl .railmenu button[data-mode="voltage_frequency"]').click();
  const vis = await page.evaluate(() => {
    const m = /** @type {any} */ (window).__map;
    const ids = m.getStyle().layers.map(l => l.id).filter(id => id.startsWith("orm-"));
    // layers whose visibility is still a global-state expression (not forced to "visible" / "none")
    return { total: ids.length, forced: ids.filter(id => typeof m.getLayoutProperty(id, "visibility") === "string" && m.getLayoutProperty(id, "visibility") === "visible").length };
  });
  if (vis.total && vis.forced > vis.total * 0.8) fail(`railway switcher forced ${vis.forced}/${vis.total} ORM layers visible (must restore their own visibility)`);
  await page.locator("#railCtl .railbtn").click();
  await page.locator('#railCtl .railmenu button[data-mode="usage"]').click();

  // loco table: opens, filters, sorts, a row click selects the loco; Esc closes it
  await page.locator("#locoBtn").click();
  await page.waitForTimeout(600);
  if (!(await page.locator("#locos:not([hidden]) #locoTable tr[data-id]").count())) fail("loco table empty");
  await page.locator('#locoTable th[data-sort="evn"]').click();
  await shot("05b-locos");
  await page.keyboard.press("Escape");
  if (await page.locator("#locos:not([hidden])").count()) fail("Esc did not close the loco table");
  await page.locator("#locoBtn").click();
  await page.locator("#locoTable tr[data-id]").first().click();
  await page.waitForTimeout(900);
  if (await page.locator("#locos:not([hidden])").count()) fail("loco table stayed open after a row click");
  if (!(await page.locator("#detail").isVisible())) fail("row click in the loco table did not open the detail");
  await page.keyboard.press("Escape");

  // fan-out: parked vehicles at the same depot get spokes (other vehicles switched on for this)
  await page.locator('#chips .chip[data-key="other"]').click();
  await page.waitForTimeout(500);
  const spokes = await page.evaluate(() => /** @type {any} */ (window).__map.querySourceFeatures("trains-spread").length);
  if (!spokes) fail("no fan-out spokes for vehicles at the same spot");
  await page.locator('#chips .chip[data-key="other"]').click();

  // idle: the status says paused, the next mouse move resumes
  await page.evaluate(() => { const tb = /** @type {any} */ (window).__tb; tb.lastActivity = Date.now() - tb.o.idleMs - 1000; tb.setPaused(true); });
  if (!/Paused/.test(await page.locator("#status").innerText())) fail("no paused status when idle");
  await page.mouse.move(600, 400); await page.mouse.move(620, 420);
  await page.waitForTimeout(400);
  if (/Paused/.test(await page.locator("#status").innerText())) fail("still paused after a mouse move");

  // a day without snapshots: "no data", no crash; then back to live
  await page.evaluate(() => /** @type {any} */ (window).__tb.changeDay("2020-01-01"));
  await page.waitForTimeout(600);
  if (!/no data/.test(await page.locator("#timebar .when").innerText())) fail('empty day not shown as "no data"');
  await page.keyboard.press("l");
  await page.waitForTimeout(600);

  // F3 debug view
  await page.keyboard.press("F3");
  await page.waitForTimeout(400);
  if (!(await page.locator(".rm-debug").count())) fail("F3 did not open the debug view");
  await shot("06-debug");
  await page.keyboard.press("F3");

  // phone layout: menu, list, detail as bottom sheet, nothing wider than the screen
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  await idle();
  await shot("07-phone");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  if (overflow) fail("phone layout wider than the screen");
  await page.locator("#menuBtn").click();
  if (!(await page.locator("#side.open").count())) fail("List button did not open the side list on the phone");
  await shot("08-phone-list");
  await page.locator("#list .row").first().click();
  await page.waitForTimeout(900);
  if (await page.locator("#side.open").count()) fail("side list stayed open after picking a train on the phone");
  if (!(await page.locator("#detail").isVisible())) fail("detail did not open on the phone");
  await shot("09-phone-detail");
  await page.setViewportSize({ width: 1400, height: 900 });
}
