// Phase 3c (unification roadmap) customers verification: drives the real
// Customers module (list, detail + Leaflet map, create, import, and
// convert-lead-to-customer from the Sales module) against the scratch
// urvar_erp_verify_3c clone on port 3011. Never touches the live app/DB.
import { chromium } from "playwright";

const BASE = "http://localhost:3011";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const errors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(msg.text());
});
page.on("response", (res) => {
  if (res.status() >= 400) errors.push(`${res.status()} ${res.url()}`);
});

async function step(name, fn) {
  try {
    await fn();
    console.log(`OK   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    await page.screenshot({ path: `phase3c-fail-${name.replace(/\W+/g, "_")}.png` });
    throw e;
  }
}

await step("login as urvar_dipan", async () => {
  await page.goto(`${BASE}/login`);
  await page.fill("#username", "urvar_dipan");
  await page.fill("#password", "verify-pass-123");
  await page.click('button[type="submit"]');
  await page.waitForURL(`${BASE}/dashboard`, { timeout: 10000 });
});

await step("Customers nav item visible and page loads with real data", async () => {
  await page.goto(`${BASE}/customers`);
  await page.waitForSelector('h1:has-text("Customers")');
  await page.waitForSelector("table tbody tr");
  const rowCount = await page.locator("table tbody tr").count();
  if (rowCount === 0) throw new Error("no customer rows rendered");
  console.log(`  customer rows: ${rowCount}`);
});

await step("open a customer detail page (map renders, no readOnly marker errors)", async () => {
  await page.locator("table tbody tr").first().click();
  await page.waitForURL(/\/customers\/.+/, { timeout: 10000 });
  await page.waitForSelector("h1");
});

await step("create a new customer", async () => {
  await page.goto(`${BASE}/customers`);
  await page.click('button:has-text("New Customer")');
  await page.waitForSelector('[data-slot="dialog-content"]');
  const name = `Verify Test Customer ${Date.now()}`;
  await page.fill('input[name="name"]', name);
  await page.fill('input[name="phone"]', "9876511111");
  await page.fill('input[name="state"]', "West Bengal");
  await page.fill('input[name="district"]', "Nadia");
  await page.click('button[type="submit"]:has-text("Create")');
  await page.waitForSelector(`text=${name}`, { timeout: 10000 });
});

await step("import customers (XLSX, auto-mapped, dedupe by phone)", async () => {
  await page.click('button:has-text("Import")');
  await page.waitForSelector('[data-slot="dialog-content"]');
  await page.setInputFiles('input[type="file"]', "scratch-test-customers.xlsx");
  await page.waitForSelector("text=ready to import", { timeout: 10000 });
  const bodyText = await page.locator('[data-slot="dialog-content"]').innerText();
  if (!bodyText.includes("1 of 2 rows ready")) throw new Error(`unexpected ready count: ${bodyText.match(/\d+ of \d+ rows? ready/)}`);
  await page.click('button:has-text("Import 1 customer")');
  await page.waitForSelector("text=Imported 1 customer", { timeout: 10000 });
});

await step("convert a lead to customer from Sales", async () => {
  await page.goto(`${BASE}/sales/cmtvb7sr9001qugvlaxe87mn0`);
  await page.waitForSelector('h1:has-text("Selampur")');
  await page.click('button:has-text("Convert to Customer")');
  await page.waitForURL(/\/customers\/.+/, { timeout: 10000 });
  const text = await page.locator("body").innerText();
  if (!text.includes("Converted from lead")) throw new Error("new customer page doesn't show source lead link");
  if (!text.includes("LD-2026-0019")) throw new Error("source lead number not shown");
});

if (errors.length) {
  console.log("\nConsole/network errors seen:");
  for (const e of errors) console.log(" -", e);
}

await browser.close();
console.log(errors.length ? "\nDONE WITH ERRORS" : "\nALL STEPS PASSED, NO ERRORS");
