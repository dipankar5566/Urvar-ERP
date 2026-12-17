// Dashboard redesign, Release 1: mobile / nav shell. Read-only (never submits a
// form), so it is safe against a scratch clone AND against live after deploy.
//   scratch: VERIFY_BASE=http://localhost:3017 node dashboard-r1-verify.mjs
//   (users verifybot = admin, verifystore = store, password verify123)
import { chromium } from "playwright";

const BASE = process.env.VERIFY_BASE ?? "http://localhost:3017";
const PASS = process.env.VERIFY_PASSWORD ?? "verify123";
const ADMIN = process.env.VERIFY_ADMIN ?? "verifybot";
const STORE = process.env.VERIFY_STORE ?? "verifystore";

const fails = [];
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
const bad = [];

async function login(user, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("favicon")) bad.push(`${r.status()} ${r.url()}`);
  });
  page.on("console", (m) => {
    if (m.type() === "error" || m.text().includes("Base UI")) bad.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => bad.push(`pageerror: ${e.message}`));
  await page.goto(`${BASE}/login`);
  await page.fill("#username", user);
  await page.fill("#password", PASS);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return page;
}

// Give the page something to scroll even when the module page is short.
const addSpacer = (page) =>
  page.evaluate(() => {
    const d = document.createElement("div");
    d.id = "verify-spacer";
    d.style.height = "3000px";
    document.querySelector("main").appendChild(d);
  });

const drawer = (page) => page.locator("[data-slot=sheet-content]");
const openDrawer = async (page) => {
  await page.click("button[aria-label=Menu]");
  await drawer(page).waitFor({ state: "visible" });
};
const inViewport = async (page, locator) => {
  const box = await locator.boundingBox();
  const vh = page.viewportSize().height;
  return !!box && box.y >= 0 && box.y + box.height <= vh + 1;
};

// ---------------- Mobile, admin (390x844) ----------------
{
  const page = await login(ADMIN, { width: 390, height: 844 }, true);
  // Horizontal overflow makes mobile Chrome shrink the whole page to fit (the
  // layout viewport grows), which looks like "mobile is broken". /inventory's
  // header buttons did exactly that at 390px.
  for (const path of ["/dashboard", "/inventory", "/production", "/procurement", "/quality", "/batches", "/tasks"]) {
    await page.goto(`${BASE}${path}`);
    await page.waitForLoadState("networkidle");
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, ih: window.innerHeight }));
    check(m.sw <= 390 && m.ih === 844, `M0: ${path} fits 390px without shrinking the viewport (scrollWidth=${m.sw}, innerHeight=${m.ih})`);
  }

  await page.goto(`${BASE}/inventory`);
  await page.waitForLoadState("networkidle");
  await addSpacer(page);

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(200);
  const y = await page.evaluate(() => window.scrollY);
  check(y > 500, `M1: page scrolled well down (scrollY=${y})`);
  const hb = await page.locator("header").first().boundingBox();
  check(!!hb && Math.abs(hb.y) < 1, `M1: sticky header still at top while scrolled (top=${hb?.y})`);

  // Burger works from deep in the page.
  await openDrawer(page);
  check(true, "M2: burger opens drawer from a scrolled page");
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await page.mouse.move(370, 400);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(250);
  const scrollAfter = await page.evaluate(() => window.scrollY);
  check(scrollBefore === scrollAfter, `M3: page behind drawer does not scroll (${scrollBefore} → ${scrollAfter})`);

  const signOut = drawer(page).locator("button:has-text('Sign out')");
  check(await inViewport(page, signOut), "M4: Sign out visible in drawer (groups collapsed)");

  // Expand every group: the nav itself must scroll, footer must stay reachable.
  const toggles = drawer(page).locator("nav button[aria-expanded=false]");
  for (let i = await toggles.count(); i > 0; i--) await toggles.first().click();
  const dims = await drawer(page).locator("nav").evaluate((n) => ({ sh: n.scrollHeight, ch: n.clientHeight }));
  check(dims.sh > dims.ch, `M5: nav is its own scroll container with all groups open (${dims.sh} > ${dims.ch})`);
  check(await inViewport(page, signOut), "M5: Sign out still on screen with every group expanded");
  await drawer(page).locator("nav").evaluate((n) => (n.scrollTop = n.scrollHeight));
  check(await inViewport(page, drawer(page).locator("a[href='/masters']")), "M5: last link (Masters) reachable by scrolling the nav");

  // Escape closes.
  await page.keyboard.press("Escape");
  await drawer(page).waitFor({ state: "hidden" });
  check(true, "M6: Escape closes drawer");

  // Link click navigates and closes.
  await page.evaluate(() => window.scrollTo(0, 0));
  await openDrawer(page);
  await drawer(page).locator("a[href='/production']").click();
  await page.waitForURL("**/production");
  await drawer(page).waitFor({ state: "hidden" });
  check(true, "M7: link click closes drawer");

  // Browser Back closes it too (drawer reopened on /production, then Back).
  await openDrawer(page);
  await page.goBack();
  await page.waitForURL("**/inventory");
  await drawer(page).waitFor({ state: "hidden" });
  check(true, "M8: browser Back closes drawer");

  // Active link = longest match: only one aria-current, and it is the right one.
  await page.goto(`${BASE}/accounting/invoices`);
  await openDrawer(page);
  const cur = drawer(page).locator("a[aria-current=page]");
  check((await cur.count()) === 1 && (await cur.getAttribute("href")) === "/accounting/invoices", "M9: exactly one active link on /accounting/invoices, and it is Sales Invoices");
  const groupOpen = await drawer(page).locator("button[aria-expanded=true]:has-text('Accounting')").count();
  check(groupOpen === 1, "M9: group holding the current page is open");
  await page.keyboard.press("Escape");
  await page.context().close();
}

// ---------------- Desktop, admin (1280x600) ----------------
{
  const page = await login(ADMIN, { width: 1280, height: 600 }, false);
  await page.goto(`${BASE}/inventory`);
  await page.waitForLoadState("networkidle");
  await addSpacer(page);
  const aside = page.locator("aside").first();
  const toggles = aside.locator("nav button[aria-expanded=false]");
  for (let i = await toggles.count(); i > 0; i--) await toggles.first().click();
  const dims = await aside.locator("nav").evaluate((n) => ({ sh: n.scrollHeight, ch: n.clientHeight }));
  check(dims.sh > dims.ch, `D1: sidebar nav scrolls on a short laptop screen (${dims.sh} > ${dims.ch})`);
  check(await inViewport(page, aside.locator("button:has-text('Sign out')")), "D1: Sign out reachable at 1280x600");
  await page.evaluate(() => window.scrollTo(0, 1500));
  await page.waitForTimeout(200);
  const ab = await aside.boundingBox();
  check(!!ab && Math.abs(ab.y) < 1, `D2: sidebar stays pinned while the page scrolls (top=${ab?.y})`);
  check((await page.locator("header").first().isVisible()) === false, "D3: mobile header hidden on desktop");
  await page.context().close();
}

// ---------------- Mobile, store role (single group → flat list) ----------------
{
  const page = await login(STORE, { width: 390, height: 844 }, true);
  await page.goto(`${BASE}/inventory`);
  await page.waitForLoadState("networkidle");
  await openDrawer(page);
  check((await drawer(page).locator("nav button[aria-expanded]").count()) === 0, "S1: store sees a flat list (no group headers)");
  check((await drawer(page).locator("a[href='/accounting']").count()) === 0 && (await drawer(page).locator("a[href='/masters']").count()) === 0, "S1: store sees no accounting / masters links");
  check(await inViewport(page, drawer(page).locator("button:has-text('Sign out')")), "S1: Sign out visible");
  await page.context().close();
}

check(bad.length === 0, `no 4xx/5xx or console errors (${bad.length})`);
bad.forEach((b) => console.log("   ", b));

await browser.close();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
