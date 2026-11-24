import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createFsBrowserFixture } from '../scripts/lib/fs-browser-fixture.mjs';
import { cIds as i } from '../scripts/lib/autopilot-batch3-fixture.mjs';

let fixture, browser;
test.before(async () => {
  fixture = await createFsBrowserFixture();
  browser = await chromium.launch({ headless: true });
});
test.after(async () => {
  await browser?.close();
  await fixture?.close();
});
test.beforeEach(async () => fixture.start());
test.afterEach(async () => fixture.rollback());

async function open(screen, actor, width) {
  const context = await browser.newContext({ viewport: { width, height: 920 }, timezoneId: 'Asia/Kolkata' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(fixture.base);
  await page.evaluate(([name, id]) => window.mount(name, id), [screen, actor]);
  await expect(page.getByRole('heading', { name: 'FS acceptance: ' + screen })).toBeVisible();
  return { page, close: async () => { await context.close(); assert.deepEqual(errors, []); } };
}

test('FS-89 a phone-sized branding form saves the logo and defaults together', async () => {
  const ui = await open('branding', i.admin, 375);
  try {
    const logo = 'https://example.invalid/branding-test.png';
    await ui.page.getByLabel('Company logo URL (global)').fill(logo);
    await ui.page.getByLabel('Footer text', { exact: true }).fill('Synthetic branding saved together');
    await ui.page.getByRole('button', { name: 'Save branding' }).click();
    await expect(ui.page.locator('#message')).toHaveText('Branding settings saved');
    assert.deepEqual(await fixture.f.one('select c.logo_url,s.footer_text from companies c join company_settings s on s.company_id=c.id where c.id=$1', [i.company]), {
      logo_url: logo, footer_text: 'Synthetic branding saved together'
    });
    assert.equal(await ui.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
  } finally { await ui.close(); }
});

test('FS-89 desktop settings refuse invalid defaults without changing the profile', async () => {
  const ui = await open('settings', i.owner, 1280);
  try {
    const name = 'Synthetic FS Settings Save';
    const previous = await fixture.f.one('select name from companies where id=$1', [i.company]);
    await ui.page.getByLabel('Company name', { exact: true }).fill(name);
    await ui.page.getByLabel('GST number', { exact: true }).fill('');
    await ui.page.getByLabel('Default GST %', { exact: true }).fill('101');
    await ui.page.getByRole('button', { name: 'Save settings' }).click();
    await expect(ui.page.locator('#message')).toHaveText('Default GST percent looks too high');
    assert.deepEqual(await fixture.f.one('select name from companies where id=$1', [i.company]), previous);
    await ui.page.getByLabel('Default GST %', { exact: true }).fill('17.5');
    await ui.page.getByRole('button', { name: 'Save settings' }).click();
    await expect(ui.page.locator('#message')).toHaveText('Settings saved');
    const after = await fixture.f.one('select c.name,s.default_gst_percent from companies c join company_settings s on s.company_id=c.id where c.id=$1', [i.company]);
    assert.equal(after.name, name);
    assert.equal(Number(after.default_gst_percent), 17.5);
  } finally { await ui.close(); }
});
