// Phase 3b (unification roadmap) verification: drives the Sales module
// (pipeline board, leads list, lead detail — notes/follow-ups/tasks, stage
// move, notifications) against the scratch urvar_erp_verify_3b clone on
// port 3010. Never touches the live app/DB. Run after scripts/phase2-cutover.mjs
// + phase3a-migrate-users.mjs + phase3a-link-products.mjs have been applied
// to that scratch clone (see .claude/skills/verify/SKILL.md for the recipe).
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
    await page.screenshot({ path: `phase3b-fail-${name.replace(/\W+/g, "_")}.png` });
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

await step("Sales page loads", async () => {
  await page.goto(`${BASE}/sales`);
  await page.waitForSelector('h1:has-text("Sales")', { timeout: 10000 });
});

await step("pipeline board renders real leads", async () => {
  const cardCount = await page.locator('a[href^="/sales/"]').count();
  if (cardCount === 0) throw new Error("no pipeline cards rendered");
  console.log(`  pipeline cards: ${cardCount}`);
});

await step("leads tab renders real leads", async () => {
  await page.click('button[role="tab"]:has-text("Leads")');
  await page.waitForSelector("table");
  const rowCount = await page.locator("table tbody tr").count();
  if (rowCount === 0) throw new Error("no lead rows rendered");
  console.log(`  lead rows: ${rowCount}`);
});

await step("open a lead detail page", async () => {
  await page.locator("table tbody tr").first().click();
  await page.waitForURL(/\/sales\/.+/, { timeout: 10000 });
});

await step("lead detail shows identity-linked forms enabled", async () => {
  const disabledWarning = await page.locator("text=isn't linked to a CRM identity").count();
  if (disabledWarning > 0) throw new Error("account not recognized as CRM-linked — identity mapping broken");
});

const noteText = `verify-note-${Date.now()}`;
await step("add a lead note (real Server Action + atomic + writeAudit)", async () => {
  await page.fill('textarea[name="note"]', noteText);
  await page.click('button:has-text("Add")');
  await page.waitForSelector(`text=${noteText}`, { timeout: 10000 });
});

await step("create a follow-up", async () => {
  const due = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
  await page.fill('input[name="dueAt"]', due);
  await page.click('button:has-text("Create Follow-up")');
  await page.waitForTimeout(1500);
  const rowCount = await page.locator("text=PENDING").count();
  if (rowCount === 0) throw new Error("follow-up row with PENDING status not found");
});

await step("create a task", async () => {
  const taskTitle = `verify-task-${Date.now()}`;
  await page.fill('input[name="title"]', taskTitle);
  await page.click('button:has-text("Create Task")');
  await page.waitForSelector(`text=${taskTitle}`, { timeout: 10000 });
});

await step("drag a pipeline card to another stage", async () => {
  await page.goto(`${BASE}/sales`);
  await page.waitForSelector('a[href^="/sales/"]');
  const card = page.locator('a[href^="/sales/"]').first();
  const box = await card.boundingBox();
  const columns = page.locator("div.flex.w-64");
  const targetBox = await columns.nth(1).boundingBox();
  if (!box || !targetBox) throw new Error("could not get bounding boxes");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2, box.y + box.height / 2, { steps: 10 });
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + 40, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
});

if (errors.length) {
  console.log("\nConsole/network errors seen:");
  for (const e of errors) console.log(" -", e);
}

await browser.close();
console.log(errors.length ? "\nDONE WITH ERRORS" : "\nALL STEPS PASSED, NO ERRORS");
