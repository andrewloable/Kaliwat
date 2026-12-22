/** E2E: combine two records, pick an existing relative, order children, and the adopted / deceased / DNA marks (sample tree). */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'node:fs';

const panel = (page: Page) => page.getByRole('dialog', { name: 'Edit person' });
const rows = (page: Page) => page.locator('.list-row');
const openPerson = (page: Page, name: string) =>
  page.locator('.list-row .row-name').filter({ hasText: new RegExp(`^${name}$`) }).click();
const section = (page: Page, title: string) => panel(page).locator('summary', { hasText: title }).click();
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click();

async function start(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'try a sample tree' }).click();
  await expect(rows(page)).toHaveCount(4, { timeout: 30_000 });
}
async function addPerson(page: Page, given: string) {
  await page.getByRole('button', { name: 'Add person' }).click();
  await page.locator('input[name="given"]').fill(given);
  await save(page);
}

test('combine, order of children and the marks are still there after a reload', async ({ page }) => {
  await start(page);
  await addPerson(page, 'Anita');
  await expect(rows(page)).toHaveCount(5);

  // Anita is Ana, entered twice: combining leaves one record.
  await openPerson(page, 'Ana Reyes');
  await section(page, 'Notes');
  await panel(page).getByRole('textbox', { name: 'Notes' }).fill('typed, not saved yet');
  await section(page, 'Combine with…');
  await page.getByRole('searchbox', { name: 'Search the other record of this person' }).fill('anita');
  await panel(page).locator('[data-combine] .connect-item').click();
  await panel(page).getByRole('button', { name: 'Combine', exact: true }).click();
  await expect(rows(page)).toHaveCount(4);

  await expect(panel(page).locator('textarea[name="notes"]')).toHaveValue('typed, not saved yet');

  // Carlos before Ana, adopted, deceased and DNA tested.
  await section(page, 'Order of children');
  await panel(page).getByRole('button', { name: 'Move Carlos Reyes up' }).click();
  await expect(panel(page).locator('.order-name')).toHaveText(['Carlos Reyes', 'Ana Reyes (this person)']);
  await panel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await openPerson(page, 'Carlos Reyes');
  await panel(page).getByRole('checkbox', { name: 'Deceased' }).check();
  await panel(page).getByRole('checkbox', { name: 'DNA tested' }).check();
  await section(page, 'Family links');
  await panel(page).getByRole('checkbox', { name: /^Adopted by / }).check();
  await save(page);

  await page.waitForTimeout(1500); // the write to the browser's database is debounced
  await page.reload();
  await expect(rows(page)).toHaveCount(4);
  await openPerson(page, 'Ana Reyes');
  await section(page, 'Order of children');
  await expect(panel(page).locator('.order-name')).toHaveText(['Carlos Reyes', 'Ana Reyes (this person)']);
  await panel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('tab', { name: 'Tree' }).click();
  await expect(page.getByRole('button', { name: 'Carlos Reyes, adopted, deceased, DNA tested' })).toBeVisible();
});

test('+ Spouse can pick someone who is already in the tree', async ({ page }) => {
  await start(page);
  await addPerson(page, 'Lourdes');
  await openPerson(page, 'Carlos Reyes');
  await page.getByRole('button', { name: '+ Spouse' }).click();
  await page.getByRole('radio', { name: 'Already in the tree' }).check();
  await page.getByRole('searchbox', { name: 'Search someone to add as spouse' }).fill('lour');
  await page.locator('.connect-item', { hasText: 'Lourdes' }).click();
  await section(page, 'Family links');
  await expect(panel(page).getByRole('button', { name: /Remove as spouse of Lourdes/ })).toBeVisible();
  await expect(rows(page)).toHaveCount(5); // nobody new
});

test('a typed note, a set sex and a changed name are in the exported file, also after a reload', async ({ page }) => {
  // One person whose record has no sex and no note.
  const file = '0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Rosa /Cruz/ Jr\n0 TRLR\n';
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'rosa.ged', mimeType: 'text/plain', buffer: Buffer.from(file) });
  await expect(rows(page)).toHaveCount(1, { timeout: 30_000 });
  await openPerson(page, 'Rosa Cruz Jr');
  await panel(page).getByRole('radio', { name: 'Female' }).check();
  await section(page, 'Notes');
  await panel(page).getByRole('textbox', { name: 'Notes' }).fill('Born at home.\nMoved in 1950.');
  await save(page);

  await page.waitForTimeout(1500); // the write to the browser's database is debounced
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
  await openPerson(page, 'Rosa Cruz Jr');
  await panel(page).locator('input[name="given"]').fill('Rosalia');
  await save(page);
  await expect(page.locator('.list-row .row-name')).toHaveText('Rosalia Cruz Jr');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Family tree file/ }).click()]);

  const text = fs.readFileSync(await download.path(), 'utf8');
  expect(text).toContain('0 @I1@ INDI\n1 NAME Rosalia /Cruz/ Jr\n1 NOTE Born at home.\n2 CONT Moved in 1950.\n1 SEX F\n');
});

test('an adopted child only their own record links to the family is a child of it, also in a tree stored without the link', async ({ page }) => {
  const file = ['0 HEAD', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8',
    '0 @I1@ INDI', '1 NAME Pedro /Cruz/', '1 SEX M', '1 FAMS @F1@', '0 @I2@ INDI', '1 NAME Rosa /Cruz/', '1 SEX F', '1 FAMS @F1@',
    '0 @I3@ INDI', '1 NAME Juan /Cruz/', '1 SEX M', '1 FAMC @F1@', '0 @I4@ INDI', '1 NAME Lito /Cruz/', '1 SEX M', '1 FAMC @F1@', '2 PEDI Adopted',
    '0 @F1@ FAM', '1 HUSB @I1@', '2 AGE 30', '1 WIFE @I2@', '1 CHIL @I3@', '2 _FREL Natural', '0 TRLR'].join('\n');
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'cruz.ged', mimeType: 'text/plain', buffer: Buffer.from(file) });
  await expect(rows(page)).toHaveCount(4, { timeout: 30_000 });

  // Store the family the way the older import did: without Lito.
  const removed = await page.evaluate(() => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open('kaliwat');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('unions', 'readwrite');
      let n = 0;
      tx.objectStore('unions').openCursor().onsuccess = (e) => {
        const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (!cursor) return;
        const row = cursor.value;
        n += row.data.childLinks.splice(1).length;
        row.data.rawRef.children = row.data.rawRef.children.filter((c: { pointer?: string }) => c.pointer !== '@I4@');
        cursor.update(row);
        cursor.continue();
      };
      tx.oncomplete = () => { open.result.close(); resolve(n); };
    };
  }));
  expect(removed).toBe(1);
  await page.reload();
  await expect(rows(page)).toHaveCount(4);

  await openPerson(page, 'Lito Cruz');
  await section(page, 'Family links');
  await expect(panel(page).getByRole('checkbox', { name: /^Adopted by / })).toBeChecked();
  await panel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await openPerson(page, 'Juan Cruz');
  await section(page, 'Family links');
  await panel(page).getByRole('checkbox', { name: /^Adopted by / }).check();
  await save(page);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Family tree file/ }).click()]);

  const text = fs.readFileSync(await download.path(), 'utf8');
  expect(text).toContain('0 @F1@ FAM\n1 HUSB @I1@\n2 AGE 30\n1 WIFE @I2@\n1 CHIL @I3@\n2 _FREL Adopted\n1 CHIL @I4@\n');
  expect(text).toContain('1 NAME Lito /Cruz/\n1 SEX M\n1 FAMC @F1@\n2 PEDI Adopted\n');
});

test('a shared note of a 5.5.1 file is shown in the editor, also after a reload', async ({ page }) => {
  const file = '0 HEAD\n1 GEDC\n2 VERS 5.5.1\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Rosa /Cruz/\n1 SEX F\n1 NOTE @N1@\n0 @N1@ NOTE Shared text\n1 CONT line two\n0 TRLR\n';
  await page.goto('/');
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'rosa.ged', mimeType: 'text/plain', buffer: Buffer.from(file) });
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(rows(page)).toHaveCount(1, { timeout: 30_000 });
    await openPerson(page, 'Rosa Cruz');
    await section(page, 'Notes');
    await expect(panel(page).getByRole('textbox', { name: 'Notes' })).toHaveValue('Shared text\nline two');
    await save(page);
    await page.waitForTimeout(1500); // the write to the browser's database is debounced
  }
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Family tree file/ }).click()]);
  const text = fs.readFileSync(await download.path(), 'utf8');
  expect(text).toContain('1 SEX F\n1 NOTE @N1@\n');
  expect(text).toContain('0 @N1@ NOTE Shared text\n1 CONT line two\n');
});
