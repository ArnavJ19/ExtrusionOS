import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { createFinanceBrowserFixture } from "../scripts/lib/fs-finance-browser-fixture.mjs";
import { ids as i, istDay, upiReference } from "../scripts/lib/fs-finance-fixture.mjs";

const evidence = process.env.FS_FINANCE_EVIDENCE_DIR || "docs/evidence/FS_FINANCE";

test("finance workstream keeps receipts, cash, Tally and close connected on desktop and phone", async () => {
  const fixture = await createFinanceBrowserFixture();
  let browser;
  try {
    const { f } = fixture;
    // The October close below needs October activity. inv1 is dated 50 days back, which leaves
    // October from 21 December; pin it inside the month (as in AP-085).
    await f.seed("update invoices set invoice_date='2026-10-20' where id=$1", [i.inv1]);
    await f.merchant();
    await f.promise();
    await f.promise({ invoice: i.inv1, disputed: 2500 });
    // The October close below needs October activity. The fixture dates inv1 50 days back, which leaves October from 21 December.
    await f.seed("update invoices set invoice_date='2026-10-20' where id=$1", [i.inv1]);
    const po = await f.scrapOrder();
    await f.purchase("receipt.record", f.receiptInput(po), i.inventory);
    const { bill, source } = await f.draftBill(po);
    await f.purchase("bill.match", { bill_id: bill.id }, i.accounts);
    const posted = await f.purchase("bill.post", { bill_id: bill.id, ...source }, i.accounts);
    await f.postSupplierPayment(posted.expense_ledger_id);
    await f.finance("fs_finance_purchasing", "tax_review", {
      bill_id: bill.id, tds_review: true, tcs_review: false, note: "Review supplier withholding with accounts.",
    });

    const statement = await f.statement({ rows: [
      { line_no: 2, txn_date: istDay(-1), narration: `UPI ${upiReference(i.inv2)}`, reference: "930000000002", credit: "20000.00", debit: null },
      { line_no: 3, txn_date: istDay(-1), narration: "NEFT supplier settlement", reference: "930000000015", credit: null, debit: "15000.00" },
    ] });
    await f.bank("record_balance", { statement_id: statement.statement_id, balance: 120000 });
    await f.finance("ap_cash_forecast", "save_minimum", { minimum_balance: 160000 });
    await f.tally("save_mapping", { kind: "customer", entity_id: i.customer2, ledger_name: "Sharma Fabricators" });
    await f.tally("save_mapping", { kind: "bank", ledger_name: "Demo Operating Bank" });
    await f.tally("save_mapping", { kind: "purchase", ledger_name: "Metal purchases" });
    await f.tally("save_mapping", { kind: "input_cgst", ledger_name: "Input CGST" });
    await f.tally("save_mapping", { kind: "input_sgst", ledger_name: "Input SGST" });
    await f.tally("save_mapping", { kind: "input_igst", ledger_name: "Input IGST" });

    mkdirSync(evidence, { recursive: true });
    browser = await chromium.launch({ headless: true });
    const order = await f.one("select po_number from purchase_orders where id=$1", [po.order]);
    for (const width of [1280, 375]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: "Asia/Kolkata", acceptDownloads: true });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => { if (message.type() === "error" && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
      await page.goto(fixture.url, { waitUntil: "commit", timeout: 60000 });
      await page.waitForFunction(() => typeof window.renderFinance === "function", { timeout: 60000 });
      async function open(screen, options = {}, actor = i.owner) {
        await page.evaluate(([view, user, params]) => window.renderFinance(view, user, params), [screen, actor, options]);
      }
      async function capture(name) {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} does not overflow the page`);
        const target = join(evidence, `${name}-${width}.png`);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: target, fullPage: true, animations: "disabled" });
      }

      await open("collections");
      await expect(page.getByText("Broken promise", { exact: true })).toBeVisible();
      await expect(page.getByText("Disputed", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Open WhatsApp reminder" }).first()).toHaveAttribute("href", /wa\.me/);
      await capture("collections");

      await open("purchase", { number: order.po_number, orderId: po.order });
      await expect(page.getByText(/WB-00128/)).toBeVisible();
      await expect(page.getByRole("link", { name: "Open payments and supplier credits" })).toHaveAttribute("href", `/expenses/${posted.expense_ledger_id}`);
      await expect(page.getByText(/Paid.*15,000/)).toBeVisible();
      await capture("procurement");

      await open("bank", { today: istDay() });
      await expect(page.getByRole("heading", { name: "Matches to confirm" })).toBeVisible();
      await page.getByText("Why this was proposed", { exact: true }).first().click();
      await expect(page.getByText(/UPI reference and invoice balance agree/)).toBeVisible();
      await expect(page.getByText(/Latest recorded closing balance/)).toContainText("Operating account");
      await capture("bank-matching");
      if (width === 1280) {
        await page.getByLabel("Posted expense payment").selectOption({ index: 1 });
        await page.getByRole("button", { name: "Confirm debit match" }).click();
      }
      await expect(page.getByText("No unmatched outgoing bank payments.")).toBeVisible();
      if (width === 1280) await capture("bank-debit-reconciled");

      await open("cash");
      await expect(page.getByRole("link", { name: "Operating account" })).toBeVisible();
      await expect(page.getByText("Below minimum", { exact: true }).first()).toBeVisible();
      assert.equal(await page.locator("tbody").first().locator("tr").count(), 13);
      await capture("cash-forecast");

      await open("tally", { periodEnd: istDay(-1) });
      await expect(page.getByRole("heading", { name: "Tally trial balance reconciliation" })).toBeVisible();
      if (width === 1280) {
        const [xml] = await Promise.all([
          page.waitForEvent("download"),
          page.getByRole("button", { name: "Download Tally XML" }).click(),
        ]);
        assert.match(xml.suggestedFilename(), /^tally-vouchers-.*\.xml$/);
      }
      await page.getByLabel("Trial balance CSV").setInputFiles({ name: "trial.csv", mimeType: "text/csv",
        buffer: Buffer.from("Ledger,Closing Debit,Closing Credit\nSharma Fabricators,35000,0\n") });
      await page.getByRole("button", { name: "Import and reconcile" }).click();
      await expect(page.getByText(width === 1280 ? "Unmapped supplier" : "Ledger missing from file", { exact: true })).toBeVisible();
      await expect(page.getByText("Reconciled", { exact: true })).toHaveCount(0);

      if (width === 1280) await f.tally("save_mapping", { kind: "vendor", entity_id: i.vendor, ledger_name: "Shree Nitriding Works" });
      await page.getByLabel("Trial balance CSV").setInputFiles({ name: "trial.csv", mimeType: "text/csv",
        buffer: Buffer.from("Ledger,Closing Debit,Closing Credit\nSharma Fabricators,35000,0\nShree Nitriding Works,0,52968\n") });
      await page.getByRole("button", { name: "Import and reconcile" }).click();
      await expect(page.getByText("Reconciled", { exact: true })).toBeVisible();
      await expect(page.getByText("Matched", { exact: true })).toHaveCount(2);
      const supplierRow = page.getByRole("row").filter({ hasText: "Shree Nitriding Works" });
      await expect(supplierRow.getByText("Matched", { exact: true })).toBeVisible();
      await capture("tally");

      await open("close", { month: "2026-10" });
      await expect(page.getByText(/blocking item\(s\)/)).toBeVisible();
      const checklist = await f.finance("ap_accounts", "close_checklist", { month: "2026-10" });
      const trialBalanceBlockers = checklist.items.filter(item => /trial balance needs reconciliation/i.test(item.label));
      assert.ok(trialBalanceBlockers.length > 0, "the imported trial balance leaves a customer or supplier reconciliation blocker");
      const expectedTallyHref = "/invoices/tally?period_end=2026-10-31#tally-reconciliation";
      assert.ok(trialBalanceBlockers.some(item => item.href === expectedTallyHref), "the month-close blocker points to the October trial balance reconciliation");
      for (const blocker of trialBalanceBlockers) {
        const link = page.getByRole("link", { name: blocker.label, exact: true });
        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute("href", expectedTallyHref);
      }
      await page.getByLabel("Reason or approval note").fill("Reviewed live month-close checks for the fixture.");
      await expect(page.getByRole("button", { name: "Close checked month", exact: true })).toBeDisabled();
      await capture("month-close");
      if (width === 375) {
        const month = "2026-10";
        const reason = page.getByLabel("Reason or approval note");
        await open("close", { month }, i.accounts);
        await reason.fill("Accounts reviewed the outstanding controls on the fixture.");
        await page.getByRole("button", { name: "Request close exception" }).click();
        await expect(page.getByText("Exception requested.", { exact: false })).toBeVisible();

        await open("close", { month }, i.admin);
        await reason.fill("Independently confirmed the same outstanding fixture records.");
        await page.getByRole("button", { name: "Approve exception" }).click();
        await expect(page.getByText("Decision recorded.", { exact: true })).toBeVisible();

        await open("close", { month });
        await reason.fill("Close the reviewed fixture month after independent approval.");
        await page.getByRole("button", { name: "Close checked month", exact: true }).click();
        await expect(page.getByText("2026-10 closed.", { exact: true })).toBeVisible();
        await expect(page.getByText(/Books locked through/)).toBeVisible();
        await expect(page.getByRole("button", { name: "Request close exception" })).toHaveCount(0);
        const locked = await fixture.run(() => f.one("select private.books_locked_through($1)::text as day", [i.company]));
        assert.equal(locked.day, "2026-10-31");
        await capture("month-closed");
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally {
    await browser?.close();
    await fixture.close();
  }
});
