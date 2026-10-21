/**
 * pc-session.js
 *
 * Login persistence shared by proconnect-dump.js and record-clicks.js.
 * Intuit's auth cookies are session cookies, which Firefox drops on close even
 * with a persistent profile, so every run started logged out. All cookies
 * (session ones included) and the open tab's sessionStorage are saved to
 * .pc-session.json and restored on the next launch. Holds live auth tokens.
 */
const fs = require('fs');
const path = require('path');

const SESSION_FILE = path.resolve(__dirname, '.pc-session.json');

// excludeKeys: sessionStorage keys that are this tool's own state, not login.
async function saveSession(context, page, { excludeKeys = [] } = {}) {
  try {
    const cookies = await context.cookies();
    const origin = new URL(page.url()).origin;
    const sessionStorage = origin.startsWith('http')
      ? await page.evaluate((skip) => Object.fromEntries(
        Object.entries(window.sessionStorage).filter(([k]) => !skip.includes(k))), excludeKeys).catch(() => ({}))
      : {};
    const prev = fs.existsSync(SESSION_FILE) ? JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')) : {};
    const storage = { ...(prev.sessionStorage || {}) };
    if (Object.keys(sessionStorage).length) storage[origin] = sessionStorage;
    fs.writeFileSync(SESSION_FILE, JSON.stringify({ savedAt: new Date().toISOString(), cookies, sessionStorage: storage }), { mode: 0o600 });
  } catch (err) {
    console.warn(`  ! could not save login session: ${String(err.message || err).split('\n')[0]}`);
  }
}

async function restoreSession(context) {
  if (!fs.existsSync(SESSION_FILE)) return false;
  try {
    const { cookies = [], sessionStorage = {}, savedAt } = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    const now = Date.now() / 1000;
    await context.addCookies(cookies.filter((c) => c.expires === -1 || c.expires > now));
    // Only fills keys the page doesn't already have, so a fresh login wins.
    await context.addInitScript((byOrigin) => {
      const saved = byOrigin[window.location.origin];
      if (!saved) return;
      for (const [k, v] of Object.entries(saved)) {
        if (window.sessionStorage.getItem(k) === null) window.sessionStorage.setItem(k, v);
      }
    }, sessionStorage);
    console.log(`Restored login session saved ${savedAt}.`);
    return true;
  } catch (err) {
    console.warn(`  ! could not restore login session: ${String(err.message || err).split('\n')[0]}`);
    return false;
  }
}

module.exports = { SESSION_FILE, saveSession, restoreSession };
