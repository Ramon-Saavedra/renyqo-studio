import { test, expect } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { backendFixture } from '../helpers/backend-fixture.mjs';

test('G12 Backend UI inspects and authorizes only an isolated repository, then shows genuine result and evidence', async ({
  browser,
}, testInfo) => {
  const fixture = await backendFixture();
  const existingCache = path.join(
    fixture.directory,
    'node_modules/.cache/prettier/.prettier-cache',
  );
  fs.mkdirSync(path.dirname(existingCache), { recursive: true });
  fs.writeFileSync(existingCache, 'browser-cache-preservation-sentinel\n');
  const runtime = await fixture.open();
  const { startLocalApi } = await import(
    pathToFileURL(path.join(fixture.build.buildRoot, 'apps/runner/dist/api/start-local-api.js'))
      .href
  );
  const api = await startLocalApi(runtime, {
    uiDirectory: path.join(fixture.build.buildRoot, 'apps/ui/dist'),
  });
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(api.origin + '/#bootstrap=' + api.bootstrapToken);
    await expect(page.getByText('Authenticated human session')).toBeVisible();
    await page
      .getByRole('combobox', { name: 'Validation', exact: true })
      .selectOption('be.format.file');
    await expect(page.getByRole('combobox', { name: 'Scenario', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Inspect plan', exact: true }).click();
    await expect(page.getByText(fixture.directory, { exact: true })).toBeVisible();
    await expect(page.getByText('Prettier 3.10.3', { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        'Disabled; lookup confined to the fresh private attempt. Existing Backend caches are protected.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Authorize and run' })).toBeDisabled();
    await page.getByRole('checkbox').focus();
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: 'Authorize and run' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('run-status')).toHaveText('passed', { timeout: 20000 });
    await expect(page.getByLabel('Actual output')).toContainText(
      'All matched files use Prettier code style!',
    );
    await expect(page.getByLabel('Persisted result')).toContainText(
      '"adapter": "be.format.file@1"',
    );
    await expect(page.getByLabel('Persisted result')).toContainText('"accepted": true');
    expect(fs.readFileSync(path.join(fixture.directory, 'src/main.ts'), 'utf8')).toBe(
      'export const answer = 42;\n',
    );
    expect(fs.readFileSync(existingCache, 'utf8')).toBe('browser-cache-preservation-sentinel\n');
    await expect(page.getByLabel('Persisted result')).toContainText('"noCacheCreated": true');
    await page.screenshot({
      path: testInfo.outputPath('backend-fixture-terminal.png'),
      fullPage: true,
    });
    await fs.promises.writeFile(
      testInfo.outputPath('fixture-measurements.json'),
      JSON.stringify(
        {
          realBackendExecuted: false,
          privateFixtureRepository: fixture.directory,
          browserVersion: browser.version(),
          runId: await page.getByTestId('run-id').innerText(),
          errors,
        },
        null,
        2,
      ),
    );
    expect(errors).toEqual([]);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByText('Session not authenticated.', { exact: false })).toBeVisible();
  } finally {
    await context.close();
    await api.close();
  }
});
