/**
 * Attach to the long-lived Nightly window, or start it. Scrapers call
 * disconnect() on exit so the window (and Intuit login) stay up.
 */
const { firefox } = require('playwright');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ENDPOINT = path.resolve(__dirname, '.pc-firefox-endpoint');
const KEEPER = path.join(__dirname, 'pc-firefox-keeper.js');

function readEndpoint() {
  try { return JSON.parse(fs.readFileSync(ENDPOINT, 'utf8')); } catch { return null; }
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function connectOnce() {
  const ep = readEndpoint();
  if (!ep?.ws) return null;
  try {
    return await firefox.connect(ep.ws, { timeout: 4000 });
  } catch {
    return null;
  }
}

function startKeeper() {
  const child = spawn(process.execPath, [KEEPER], {
    cwd: __dirname,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

async function connectFirefox() {
  let browser = await connectOnce();
  if (browser) return { browser, attached: true };

  const stale = readEndpoint();
  if (stale && !pidAlive(stale.pid)) {
    try { fs.unlinkSync(ENDPOINT); } catch { /* ignore */ }
  }

  startKeeper();
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    browser = await connectOnce();
    if (browser) return { browser, attached: false };
  }
  throw new Error(
    'Nightly keeper did not start. Close any other Firefox using scrape/.pc-firefox-profile, then npm run scrape again.',
  );
}

function pickPage(context) {
  const pages = context.pages();
  return pages.find((p) => /ito\.intuit\.com|proconnect\.intuit\.com/.test(p.url() || ''))
    || pages[0]
    || null;
}

function alreadyInApp(page) {
  return /ito\.intuit\.com\/app\/protax|proconnect\.intuit\.com/.test(page?.url() || '');
}

async function leaveFirefox(browser) {
  try { browser.disconnect(); } catch { /* already gone */ }
}

module.exports = { connectFirefox, pickPage, alreadyInApp, leaveFirefox };
