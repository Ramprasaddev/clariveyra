import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let directory;
let server;
let port;
let url;

async function startServer() {
  server = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), MOCK_MODE: 'true', ENABLE_AUTO_EVALUATION: 'false', DATABASE_PATH: join(directory, 'chat.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('exit', code => reject(Error('ClariVeyra exited before ready (' + code + ')')));
    server.stdout.on('data', chunk => { if (chunk.toString().includes('ClariVeyra ready')) resolve(); });
    server.stderr.on('data', chunk => process.stderr.write(chunk));
  });
}

async function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const stopped = once(server, 'exit');
  server.kill();
  await stopped;
}

test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'clariveyra-e2e-'));
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  url = 'http://127.0.0.1:' + port;
  await startServer();
});

test.afterEach(async () => {
  await stopServer();
  await rm(directory, { recursive: true, force: true });
});

async function send(page, prompt) {
  const composer = page.getByRole('textbox', { name: 'Message' });
  await composer.fill(prompt);
  await composer.press('Enter');
}

test('direct answer, pinned model, partial submission, comparison, export and restart', async ({ page }) => {
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'What would you like to work on today?' })).toBeVisible();
  const model = page.getByRole('combobox', { name: 'Model' });
  await expect(model.locator('option:not([disabled])')).toHaveCount(2);
  await model.selectOption('groq');
  await send(page, 'What is overfitting?');
  await expect(page.getByText('Mock answer for: What is overfitting?')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Clarification' })).toHaveCount(0);

  await send(page, 'Build an AI agent for my company');
  await expect(page.getByRole('heading', { name: 'Clarification' })).toBeVisible();
  await model.selectOption('azure');
  await expect(page.getByText('GPT-OSS-20B will finish this turn.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Email management' }).click();
  await expect(page.getByRole('button', { name: 'Email management' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Customer support' }).click();
  await expect(page.getByRole('button', { name: 'Email management' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await page.getByRole('button', { name: 'CRM', exact: true }).click();
  await page.getByRole('button', { name: 'Other', exact: true }).last().click();
  await page.getByRole('textbox', { name: 'Which systems should it connect to?' }).fill('Knowledge base');
  await page.getByRole('button', { name: 'Skip question' }).nth(1).click();
  await expect(page.getByText('2 of 3 answered')).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText('Mock answer using your confirmed details:', { exact: false })).toBeVisible();
  await expect(page.getByText('Email, CRM, Knowledge base', { exact: true })).toBeVisible();
  await expect(page.getByText('Skipped', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Customer support' })).toHaveCount(0);

  const current = page.locator('article').last();
  await current.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(current.getByRole('heading', { name: 'Normal' })).toBeVisible();
  await current.getByRole('button', { name: 'Evaluate with Azure' }).click();
  await expect(current.getByText('Enhanced 80/100 · Normal 70/100')).toBeVisible();
  await current.getByText('Rate response', { exact: true }).click();
  await current.getByRole('combobox', { name: 'Rating', exact: true }).selectOption({ label: '4/5' });
  await current.getByRole('button', { name: 'Save feedback' }).click();
  await expect(current.getByText('Edit feedback', { exact: true })).toBeVisible();

  await page.getByText('Conversation', { exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON' }).click();
  expect((await downloaded).suggestedFilename()).toBe('clariveyra-report.json');

  await page.getByRole('button', { name: /New conversation/ }).click();
  await send(page, 'Create a professional resume for me');
  await expect(page.getByRole('textbox', { name: 'What role are you targeting?' })).toBeVisible();
  await expect(page.locator('.name')).toHaveText('ChatGPT · GPT-4.1 mini');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Skip all' })).toBeVisible();
  await stopServer();
  await startServer();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Skip all' })).toBeVisible();
  await page.getByRole('button', { name: 'Skip all' }).click();
  await expect(page.getByText('Skipped', { exact: true })).toHaveCount(3);
  await expect(page.getByText('Mock answer for: Create a professional resume for me')).toBeVisible();
  await page.getByRole('button', { name: 'What is overfitting?' }).click();
  await expect(page.getByText('Email, CRM, Knowledge base', { exact: true })).toBeVisible();
  await page.getByText('Edit feedback', { exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Rating', exact: true }).locator('option:checked')).toHaveText('4/5');
});

test('mobile sidebar, loading, retry and theme persistence', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  await page.getByRole('button', { name: 'Show sidebar' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'Dark', exact: true }).check();
  await page.getByRole('combobox', { name: 'Preferred chat model' }).selectOption('azure');
  await page.screenshot({ path: info.outputPath('settings-mobile.png') });
  await page.getByRole('button', { name: 'Back to chat' }).click();
  await expect(page.locator('.shell')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('.shell')).toHaveClass(/dark/);
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  await page.route('**/turns', async route => {
    await paused;
    await route.fulfill({ status: 503, json: { error: 'Model unavailable in test.' } });
  });
  await expect(page.getByRole('combobox', { name: 'Model' })).toHaveValue('azure');
  await send(page, 'Test a provider failure');
  await expect(page.getByRole('status')).toHaveText('Working on your request…');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  release();
  await expect(page.getByRole('alert')).toContainText('Model unavailable in test.');
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Test a provider failure');
});

test('numeric clarification and conversation management', async ({ page }, info) => {
  await page.goto(url);
  await expect(page.getByRole('combobox', { name: 'Model' })).toHaveValue('groq');
  await send(page, 'Recommend a laptop');
  await page.getByRole('spinbutton', { name: 'What is your approximate budget?' }).fill('950');
  await page.getByRole('button', { name: 'Software development' }).click();
  await expect(page.getByText('2 of 2 answered')).toBeVisible();
  await page.screenshot({ path: info.outputPath('clarification.png') });
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText('Mock answer using your confirmed details: 950; Software development')).toBeVisible();

  await page.getByText('Conversation', { exact: true }).click();
  page.once('dialog', dialog => dialog.accept('Laptop research'));
  await page.getByRole('button', { name: 'Rename' }).click();
  await expect(page.getByRole('button', { name: 'Laptop research' })).toBeVisible();
  const search = page.getByRole('textbox', { name: 'Search conversations' });
  await search.fill('recommend');
  await expect(page.getByRole('button', { name: 'Laptop research' })).toBeVisible();
  await search.fill('does not match');
  await expect(page.getByText('No matching conversations.')).toBeVisible();
  await search.clear();
  if (!await page.getByRole('button', { name: 'Delete…' }).isVisible()) await page.getByText('Conversation', { exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Delete…' }).click();
  await expect(page.getByRole('button', { name: 'Laptop research' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'What would you like to work on today?' })).toBeVisible();
});


test('ClariVeyra branding and analytics reflect saved conversations', async ({ page }, info) => {
  await page.goto(url);
  await expect(page).toHaveTitle('ClariVeyra');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', 'clariveyra.png');
  const asset = await page.request.get(url + '/clariveyra.png');
  expect(asset.headers()['content-type']).toContain('image/png');
  expect(await asset.body()).toEqual(await readFile('public/clariveyra.png'));
  await expect(page.getByRole('heading', { name: 'What would you like to work on today?' })).toBeVisible();
  await expect(page.locator('.welcome')).toContainText('Understand first. Generate better.');

  await page.getByRole('button', { name: 'Analytics', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No prompts in this period' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to chat' }).click();
  await send(page, 'What is overfitting?');
  await expect(page.getByText('Mock answer for: What is overfitting?')).toBeVisible();
  await send(page, 'Build an AI agent for my company');
  await expect(page.getByRole('heading', { name: 'Clarification' })).toBeVisible();
  await page.getByRole('button', { name: 'Email management' }).click();

  await page.getByRole('button', { name: 'Analytics', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Workspace analytics' })).toBeVisible();
  await expect(page.getByText('1 awaiting clarification')).toBeVisible();
  await expect(page.getByText('50%', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '30 days' }).click();
  await expect(page.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'Prompt activity' })).toBeVisible();
  await page.getByText('View activity data', { exact: true }).click();
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(30);
  await page.getByText('View activity data', { exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await downloaded).suggestedFilename()).toBe('clariveyra-activity-30d.csv');
  await page.screenshot({ path: info.outputPath('analytics.png') });

  await page.getByRole('button', { name: 'Back to chat' }).click();
  await expect(page.getByRole('button', { name: 'Email management' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Skip all' }).click();
  await expect(page.getByText('Skipped', { exact: true })).toHaveCount(3);
  await page.getByRole('button', { name: 'Analytics', exact: true }).click();
  await expect(page.getByText('0 awaiting clarification')).toBeVisible();
});
