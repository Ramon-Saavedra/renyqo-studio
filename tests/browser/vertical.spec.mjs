import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
const privateRoot = path.join(process.env.LOCALAPPDATA, 'RenyqoStudio');
test('G11 production UI / SEC / durable Job / SSE / cancel / keyboard / truthful evidence', async ({
  browser,
}, testInfo) => {
  const child = spawn(process.execPath, ['scripts/studio.mjs', 'serve'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
    shell: false,
  });
  let stderr = '';
  child.stdout.resume();
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-4000);
  });
  const exit = new Promise((resolve) => child.once('close', resolve));
  let origin, stopped;
  child.on('message', (message) => {
    if (message.type === 'studio-stopped') stopped = message.measurements;
  });
  try {
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Private runner startup timeout')), 15000);
      child.once('message', (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.once('exit', () => {
        clearTimeout(timer);
        reject(Error('Runner exited before ready: ' + stderr));
      });
      child.once('error', reject);
    });
    origin = ready.origin;
    const context = await browser.newContext();
    const page = await context.newPage();
    const violations = [];
    const expectedNetworkErrors = [];
    let faultsArmed = false,
      reconnectRequests = 0;
    const dialogs = [];
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    page.on('console', (message) => {
      if (message.type() === 'error') {
        const text = message.text();
        if (faultsArmed && /net::ERR_CONNECTION_RESET|status of 409/.test(text))
          expectedNetworkErrors.push(text);
        else violations.push(text);
      }
    });
    page.on('pageerror', (error) => violations.push(error.message));
    try {
      await page.goto(origin + '/#bootstrap=' + ready.bootstrapToken);
      await expect(page.getByText('Authenticated human session')).toBeVisible();
      expect(new URL(page.url()).hash).toBe('');
      await page.reload();
      await expect(page.getByText('Authenticated human session')).toBeVisible();
      const cookies = await context.cookies();
      expect(
        cookies.some(
          (cookie) =>
            cookie.name === 'studio_session' && cookie.httpOnly && cookie.sameSite === 'Strict',
        ),
      ).toBe(true);
      const headers = (await page.request.get(origin + '/')).headers();
      expect(headers['content-security-policy']).toContain("default-src 'none'");
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['access-control-allow-origin']).toBeUndefined();
      const execute = page.getByRole('button', { name: 'Authorize and run' });
      await page.getByLabel('Scenario').selectOption('secret');
      await page.getByRole('button', { name: 'Inspect plan' }).click();
      await expect(execute).toBeDisabled();
      const approval = page.getByRole('checkbox', {
        name: 'I explicitly authorize this plan and its isolated fixture',
      });
      await approval.focus();
      await page.keyboard.press('Space');
      await expect(approval).toBeChecked();
      const [launchResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url() === origin + '/api/v1/runs' && response.request().method() === 'POST',
        ),
        execute.click(),
      ]);
      if (launchResponse.status() === 503) {
        const blocked = await launchResponse.json();
        await fs.promises.writeFile(
          testInfo.outputPath('admission-blocked.json'),
          JSON.stringify(
            {
              at: new Date().toISOString(),
              admission: blocked.admission,
              status: blocked.run?.status,
            },
            null,
            2,
          ),
        );
        throw Error('Real host admission blocked: ' + blocked.admission?.reason);
      }
      await expect(page.getByTestId('run-status')).toHaveText('passed', { timeout: 15000 });
      await expect(page.getByLabel('Actual output')).toContainText('[REDACTED]');
      await expect(page.getByLabel('Actual output')).toContainText('<img src=x onerror=alert(1)>');
      await expect(page.getByLabel('Actual output').locator('img,svg')).toHaveCount(0);
      await expect(page.getByLabel('Actual output')).not.toContainText('fixture-secret-123456789');
      await expect(page.getByLabel('Persisted result')).toContainText('"accepted": true');
      await page.screenshot({ path: testInfo.outputPath('terminal.png'), fullPage: true });
      faultsArmed = true;
      await page.route(/\/api\/v1\/runs\/[^/]+\/events\?/, (route) => {
        reconnectRequests++;
        if (reconnectRequests === 1) return route.abort('connectionreset');
        if (reconnectRequests === 2) {
          const target = new URL(route.request().url());
          target.searchParams.set('after', '9007199254740991');
          return route.continue({ url: target.href });
        }
        return route.continue();
      });
      await page.getByLabel('Scenario').selectOption('hold');
      await page.getByRole('button', { name: 'Inspect plan' }).click();
      await approval.check();
      await execute.click();
      await expect(page.getByTestId('run-status')).toHaveText('running');
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      expect(reconnectRequests).toBeGreaterThanOrEqual(3);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await page.getByRole('button', { name: 'Cancel execution' }).click();
      await expect(page.getByTestId('run-status')).toHaveText('canceled', { timeout: 10000 });
      await expect(page.getByLabel('Persisted result')).toContainText('"accepted": false');
      expect(dialogs).toEqual([]);
      await page.getByRole('button', { name: 'Sign out' }).click();
      await expect(page.getByText('Session not authenticated.', { exact: false })).toBeVisible();
      expect(violations).toEqual([]);
      expect(expectedNetworkErrors).toHaveLength(2);
      await fs.promises.writeFile(
        testInfo.outputPath('measurements.json'),
        JSON.stringify(
          {
            at: new Date().toISOString(),
            browserVersion: browser.version(),
            runnerRssNotMeasured: true,
            observedStates: ['passed', 'canceled'],
            realDefaultAdmission: true,
            reconnectRequests,
            expectedNetworkErrors,
          },
          null,
          2,
        ),
      );
    } finally {
      await context.close();
    }
  } finally {
    child.stdin.end();
    let watchdog;
    try {
      await Promise.race([
        exit,
        new Promise((_, reject) => {
          watchdog = setTimeout(() => reject(Error('Runner failed to stop safely')), 15000);
        }),
      ]);
    } finally {
      clearTimeout(watchdog);
    }
    if (stopped)
      await fs.promises.writeFile(
        testInfo.outputPath('runner-measurements.json'),
        JSON.stringify(stopped, null, 2),
      );
    expect(child.exitCode, stderr).toBe(0);
    expect(fs.existsSync(path.join(privateRoot, 'config/discovery.json'))).toBe(false);
  }
});
