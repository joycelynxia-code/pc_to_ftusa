#!/usr/bin/env node
/**
 * Long-lived Nightly for the scraper. Stays up when proconnect-dump.js exits
 * so a restart does not open a new window or hit Intuit's login again.
 *
 * Started automatically by pc-browser.js. Close the Nightly window to stop it.
 */
const { firefox } = require('playwright');
const fs = require('fs');
const path = require('path');

const PROFILE = path.resolve(__dirname, '.pc-firefox-profile');
const ENDPOINT = path.resolve(__dirname, '.pc-firefox-endpoint');

(async () => {
  fs.mkdirSync(PROFILE, { recursive: true });
  const server = await firefox.launchServer({
    headless: false,
    _userDataDir: PROFILE,
    _sharedBrowser: true,
  });
  fs.writeFileSync(ENDPOINT, JSON.stringify({
    ws: server.wsEndpoint(),
    pid: process.pid,
    savedAt: new Date().toISOString(),
  }));
  const cleanup = () => {
    try { fs.unlinkSync(ENDPOINT); } catch { /* already gone */ }
  };
  server.on('close', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    cleanup();
    await server.close().catch(() => {});
    process.exit(0);
  });
})().catch((err) => {
  try { fs.unlinkSync(ENDPOINT); } catch { /* ignore */ }
  console.error(err);
  process.exit(1);
});
