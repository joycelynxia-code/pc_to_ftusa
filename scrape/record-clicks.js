#!/usr/bin/env node
/**
 * record-clicks.js
 *
 * Opens the scraper's Firefox profile (logged in via .pc-session.json) and
 * records every click you make: the clicked element and its nearest clickable
 * ancestor (tag, id, data-testid, aria-label, text, trimmed HTML), plus which
 * ProConnect screen was showing before and after. Use it to show the scraper
 * how to navigate (e.g. Quick Entry -> Details -> back to the grid).
 *
 * Usage:
 *   node record-clicks.js            # writes output/clicks_<timestamp>.json
 *   type q + Enter (or Ctrl-C) to stop
 *
 * Attaches to the same Nightly window as the scraper (starts it if needed).
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { saveSession, restoreSession } = require('./pc-session');
const { connectFirefox, pickPage, alreadyInApp, leaveFirefox } = require('./pc-browser');

const START_URL = 'https://proconnect.intuit.com/';
const CONTENT_SELECTOR = '.flex-fill.column-direction.scrollable-content';
const QUICK_ENTRY_ROW_SELECTOR = '[id^="QuickEntry-row-action1-idx-"]';
const OUT = path.resolve(__dirname, 'output', `clicks_${new Date().toISOString().replace(/[:.]/g, '-')}.json`);

// Runs in every frame. Capture phase, so it sees the click even if the app
// stops propagation; it only reads the DOM.
function clickHook() {
  if (window.__pcxClickHooked) return;
  window.__pcxClickHooked = true;
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const describe = (el) => {
    if (!el || el.nodeType !== 1) return null;
    const html = el.outerHTML.replace(/\svalue="[^"]*"/g, '').replace(/<path[^>]*>/g, '<path …>');
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      testid: el.getAttribute('data-testid'),
      ariaLabel: el.getAttribute('aria-label'),
      role: el.getAttribute('role'),
      type: el.getAttribute('type'),
      text: clean(el.innerText || el.textContent).slice(0, 120),
      html: html.length > 600 ? `${html.slice(0, 600)}…` : html,
    };
  };
  document.addEventListener('click', (e) => {
    const target = e.target.nodeType === 1 ? e.target : e.target.parentElement;
    const actionable = target?.closest('button, a, [role="button"], [role="tab"], [role="link"], [role="menuitem"], [data-testid]');
    const testidChain = [];
    for (let a = target; a && testidChain.length < 6; a = a.parentElement) {
      if (a.getAttribute?.('data-testid')) testidChain.push(a.getAttribute('data-testid'));
    }
    const zero = target?.closest?.('.pro-input-zero-return, [data-testid="zero-prefix-button"], [data-testid*="zero-prefix"]');
    window.__pcxClick?.({
      at: new Date().toISOString(),
      frameUrl: location.href,
      target: describe(target),
      actionable: actionable && actionable !== target ? describe(actionable) : null,
      testidChain,
      zeroReturn: zero ? describe(zero) : null,
      zeroReturnParent: zero?.parentElement ? describe(zero.parentElement) : null,
    });
  }, true);
}

async function screenState(page) {
  for (const frame of page.frames()) {
    try {
      const state = await frame.evaluate(([contentSel, rowSel]) => {
        const root = document.querySelector(contentSel);
        if (!root) return null;
        const heading = root.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"], legend');
        return {
          title: (heading?.innerText || '').replace(/\s+/g, ' ').trim(),
          quickEntryDetailButtons: root.querySelectorAll(rowSel).length,
        };
      }, [CONTENT_SELECTOR, QUICK_ENTRY_ROW_SELECTOR]);
      if (state) return state;
    } catch { /* frame detached */ }
  }
  return null;
}

async function main() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const { browser } = await connectFirefox();
  const context = browser.contexts()[0] || (await browser.newContext());
  const page = pickPage(context) || (await context.newPage());
  page.on('dialog', (d) => d.dismiss().catch(() => {}));

  const clicks = [];
  let recording = true;
  const write = () => fs.writeFileSync(OUT, JSON.stringify({ recordedAt: new Date().toISOString(), clicks }, null, 2));
  const describeState = (s) => `${s?.title || '(no screen)'}${s?.quickEntryDetailButtons ? `  [${s.quickEntryDetailButtons} Details buttons]` : ''}`;

  // A click's "after" is the screen 2s later, or the screen at the next click
  // if that comes sooner, so quick clicks don't get each other's results.
  let open = null; // { entry, timer }
  const closeOpen = (after) => {
    if (!open) return;
    const { entry, timer } = open;
    open = null;
    clearTimeout(timer);
    entry.screenAfter = after;
    write();
    console.log(`    ${describeState(entry.screenBefore)}  ->  ${describeState(after)}`);
  };

  await context.exposeBinding('__pcxClick', async (source, info) => {
    if (!recording) return;
    const before = await screenState(page);
    closeOpen(before);
    const entry = { n: clicks.length + 1, ...info, screenBefore: before, screenAfter: null };
    clicks.push(entry);
    write();
    const el = info.actionable || info.target || {};
    const what = el.testid ? `[data-testid="${el.testid}"]` : el.id ? `#${el.id}` : el.tag;
    console.log(`#${entry.n} ${el.tag} ${what}${el.ariaLabel ? ` aria-label="${el.ariaLabel}"` : ''}${el.text ? ` "${el.text.slice(0, 40)}"` : ''}`);
    const timer = setTimeout(async () => {
      if (open?.entry === entry) closeOpen(await screenState(page));
    }, 2000);
    open = { entry, timer };
  });
  await context.addInitScript(clickHook);
  const hookAll = async () => {
    for (const frame of page.frames()) {
      await frame.evaluate(clickHook).catch(() => {});
    }
  };
  await hookAll();
  page.on('framenavigated', (frame) => { frame.evaluate(clickHook).catch(() => {}); });
  page.on('frameattached', (frame) => { frame.evaluate(clickHook).catch(() => {}); });

  if (!alreadyInApp(page)) {
    await restoreSession(context);
    await page.goto(START_URL).catch(() => {});
  } else {
    console.log('Attached to the Nightly window already open (no new login).');
  }

  // Login is saved every 30s in case the Nightly window is closed.
  let stopping = false;
  const loginTimer = setInterval(() => { if (!stopping) saveSession(context, page); }, 30000);
  const stop = async (reason) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${reason}: saving ${clicks.length} click(s) to ${OUT}. Nightly stays open.`);
    closeOpen(await screenState(page));
    write();
    await saveSession(context, page);
    await leaveFirefox(browser);
    rl.close();
    process.exit(0);
  };
  context.on('close', () => {
    clearInterval(loginTimer);
    if (stopping) return;
    write();
    console.log('\nFirefox was closed. Clicks and login are saved.');
    process.exit(0);
  });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('line', async (line) => {
    if (line.trim().toLowerCase() !== 'q' || !recording) return;
    recording = false;
    closeOpen(await screenState(page));
    write();
    await saveSession(context, page);
    console.log(`\nStopped recording: ${clicks.length} click(s) in ${OUT}`);
    console.log('Nightly stays open. Ctrl-C exits this process; close the Nightly window when done.');
  });
  rl.on('SIGINT', () => stop('Ctrl-C'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  console.log(`Recording clicks to ${OUT}`);
  console.log('Open a return, go to a Quick Entry section, click a row\'s Details, then go back to the grid.');
  console.log('Type q + Enter to stop recording (Firefox stays open), or Ctrl-C to stop and close Firefox.\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
