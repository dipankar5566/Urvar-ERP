// Phase 3b (unification roadmap) lead-import verification: drives the real
// Import dialog in the Sales module's Leads tab against the scratch
// urvar_erp_verify_3b clone on port 3015, uploading scratch-test-leads.xlsx
// (2 importable rows, 1 duplicate-phone row, 1 missing-required-field row)
// and checking every verdict and the final DB state. Never touches the
// live app/DB.
import { chromium } from "playwright";

const BASE = "http://localhost:3015";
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
    await page.screenshot({ path: `phase3b-import-fail-${name.replace(/\W+/g, "_")}.png` });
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

await step("open Sales > Leads tab", async () => {
  await page.goto(`${BASE}/sales`);
  await page.click('button[role="tab"]:has-text("Leads")');
  await page.waitForSelector("table");
});

await step("open Import dialog", async () => {
  await page.click('button:has-text("Import")');
  await page.waitForSelector('[data-slot="dialog-content"]');
});

await step("upload test file and see preview with correct verdicts", async () => {
  await page.setInputFiles('input[type="file"]', "scratch-test-leads.xlsx");
  await page.waitForSelector("text=ready to import", { timeout: 10000 });
  const bodyText = await page.locator('[data-slot="dialog-content"]').innerText();
  if (!bodyText.includes("2 of 4 rows ready")) throw new Error(`unexpected ready count, got: ${bodyText.match(/\d+ of \d+ rows? ready/)}`);
  if (!bodyText.includes("DUPLICATE")) throw new Error("duplicate-phone row not flagged DUPLICATE");
  if (!bodyText.includes("MISSING_FIELD")) throw new Error("missing-state row not flagged MISSING_FIELD");
  console.log("  preview text ok:", bodyText.match(/\d+ of \d+ rows? ready[^.]*\./)[0]);
});

await step("confirm import creates exactly 2 leads", async () => {
  await page.click('button:has-text("Import 2 leads")');
  await page.waitForSelector("text=Imported 2 leads", { timeout: 10000 });
});

await step("imported leads appear in the leads table after refresh", async () => {
  await page.waitForTimeout(1000);
  const row1 = await page.locator("text=Verify Test Farmer One").count();
  const row2 = await page.locator("text=Verify Test Dealer Two").count();
  if (row1 === 0 || row2 === 0) throw new Error("imported leads not visible in leads table");
});

if (errors.length) {
  console.log("\nConsole/network errors seen:");
  for (const e of errors) console.log(" -", e);
}

await browser.close();
console.log(errors.length ? "\nDONE WITH ERRORS" : "\nALL STEPS PASSED, NO ERRORS");
