#!/usr/bin/env node
/**
 * proconnect-dump.js
 *
 * Clicks every section/subsection in ProConnect's left nav (.leftnav-container)
 * and dumps every field in the content pane
 * (.flex-fill.column-direction.scrollable-content) to a JSON file.
 *
 * Prefers Details screens over Quick Entry grids. A Quick Entry screen is
 * dumped, then the title-bar hamburger (aria-label="Details",
 * QuickEntry-title-composite-*-View-Icon-icon-control) switches to Details
 * before any chunk/tab/header-link walk. A header link can return to Quick
 * Entry; the walk keeps the current row index and clicks that grid's
 * Details button on the next row. When Details tabs do not distinguish
 * Quick Entry rows (same truncated tab for two 1099-DIV payers), it
 * returns to the grid and opens the next row's Details. On a Details
 * screen, for each entry it dumps every chunk-bar section and the header
 * zero-prefix link. Entry tabs (payer / dependent names) are not walked
 * again as chunks. After the last chunk of a tab it clicks the first
 * chunk again, then the next entry. The blank "Add" tab is skipped.
 *
 * Before each dump it opens field-level `.pro-input-zero-return` toggles
 * (hidden inputs). The header `.pro-input-zero-return` zero-prefix link
 * (upper-right, e.g. "General Information") is only clicked after the
 * screen is in Details — never from Quick Entry. After every chunk and tab
 * is walked, the header link is clicked once (same as Schedule D/4797).
 * Leftover "Back to …" links are followed after the Details walk.
 *
 * Read-only by design: it clicks left-nav items, Quick Entry "Details"
 * buttons, zero-return toggles, Details entry tabs and chunk-bar sections,
 * and never types into fields or presses any other button.
 *
 * Setup:
 *   npm i -D playwright
 *   npx playwright install firefox
 *
 * Usage:
 *   node proconnect-dump.js --inspect           # no clicking; saves nav/content HTML + detected nav items
 *   node proconnect-dump.js                     # full run
 *   node proconnect-dump.js --out ./output/client.json
 *   node proconnect-dump.js --manual            # you navigate; Enter dumps the screen showing
 *   node proconnect-dump.js --manual --out ./output/proconnect_dump_X.json   # add/replace screens in an existing dump
 *   node proconnect-dump.js --april-id <id>     # the client's April ID (otherwise asked per return)
 *   node proconnect-dump.js --section "State & Local"   # only that sidebar group (expands it)
 *   node proconnect-dump.js --section "State & Local" --from "MA Income"  # start at that item (inclusive)
 *
 * Manual mode never clicks on its own except for "w" (walk the showing
 * Details screen's sections and entry tabs) and "s" (walk every left-nav
 * item under a sidebar group such as State & Local). Each record gets the
 * same key and path a full scrape would give it, read from the left-nav item
 * you last clicked, so extract-pc-dump.js and build-pc-dictionary.js treat it
 * the same.
 *
 * While it runs: the "Pause scraper" button (or p + Enter) pauses/resumes;
 * Ctrl-C stops the current scrape; q or Ctrl-C twice leaves Nightly open
 * (run npm run scrape again to attach, no new login). Close the Nightly
 * window when you are done.
 *
 * Stays logged in between runs: Nightly is kept in a separate process, and
 * cookies (including Intuit's session cookies) are saved to ./.pc-session.json
 * for the rare case Nightly actually closed. Delete that file to force a
 * fresh login.
 *
 * Output contains taxpayer PII, and .pc-session.json holds live login tokens.
 * Keep ./output, ./.pc-firefox-profile and ./.pc-session.json out of version
 * control and shared folders.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { saveSession: saveLogin, restoreSession } = require('./pc-session');
const { connectFirefox, pickPage, alreadyInApp, leaveFirefox } = require('./pc-browser');

// ---------------------------------------------------------------------------
// Config: tune these after a --inspect run if detection is off.
// ---------------------------------------------------------------------------
const CONFIG = {
  startUrl: 'https://proconnect.intuit.com/',
  profileDir: path.resolve('.pc-firefox-profile'), // persistent Firefox profile (holds your session)
  navSelector: '.leftnav-container',
  contentSelector: '.flex-fill.column-direction.scrollable-content',
  // Elements inside the nav that count as clickable items.
  navItemSelector:
    'a, button, [role="treeitem"], [role="menuitem"], [role="link"], [role="button"], [role="tab"], [aria-expanded]',
  // Elements that wrap a section and its children (used to build the section > subsection path).
  navGroupSelector: 'li, [role="treeitem"]',
  // Loading indicators to wait out after each click.
  busySelector: '[aria-busy="true"], .spinner, .loading-spinner, [class*="Spinner"]',
  // After the spinner is gone, fields can still render: settle waits for the pane to stay unchanged
  // for stableWindowMs (up to settleGraceMs); other waits keep checking for loadGraceMs.
  stableWindowMs: 900,
  settleGraceMs: 3000,
  loadGraceMs: 1500,
  postClickPauseMs: 450,
  delayBetweenScreensMs: 150,
  maxItems: 1500, // safety cap on clicks
  // Per-row "Details" control on Quick Entry grids. The clickable node is often
  // id "...-idx-N-button"; labels are "...-label-idx-N" and are not matched.
  quickEntryDetailsSelector:
    '[id^="QuickEntry-row-action1-idx-"], [data-testid^="QuickEntry-row-action1-idx-"]',
  // Entry tabs on a Details screen (one per form/business, plus "View All",
  // which goes back to Quick Entry and is skipped). Prefer the tabsbar list
  // (data-testid or .tab-tabslist); hashed CSS-module names change across builds.
  detailTabListSelector:
    '[data-testid$="-tabsbar-TabGroup-collection-tabs"], [class*="tab-tabslist"], [class*="Tabs-tabList-"], [class*="tabslist"]',
  // Inner label of an entry tab; clicked instead of the tab's center, which
  // can land on the tab's own action buttons.
  detailTabLabelSelector: '[data-testid$="-proActionTab-label"]',
  // Quick Entry title-bar hamburger. Click this — not a row Details button —
  // to leave the grid before walking tabs/chunks/header links.
  detailsViewToggleSelectors: [
    'button[aria-label="Details"][data-testid="QuickEntry-title-composite-1-View-Icon-icon-control"]',
    'button[aria-label="Details"][data-testid$="-View-Icon-icon-control"]',
    'button[data-testid="QuickEntry-title-composite-1-View-Icon-icon-control"]',
    '[data-testid^="QuickEntry-title-composite-"][data-testid$="-View-Icon-icon-control"]',
  ],
  // Opposite of the Details hamburger — used to reopen the grid so the next
  // Quick Entry row can be opened when Details tabs don't distinguish rows.
  quickEntryViewToggleSelectors: [
    'button[aria-label="Quick Entry"][data-testid="QuickEntry-title-composite-1-List-Icon-icon-control"]',
    'button[aria-label="Quick Entry"][data-testid$="-List-Icon-icon-control"]',
    'button[aria-label="Quick Entry"]',
    '[data-testid^="QuickEntry-title-composite-"][data-testid$="-List-Icon-icon-control"]',
  ],
  // Chunk buttons whose section has data carry this span; others are skipped.
  applicableChunkSelector: '.applicable-chunk',
  chunkItemSelector: '.chunk-bar-item, .applicable-chunk, .chunk-bar-container li.nav-item, [class*="chunk-bar-item"], [class*="ChunkBar"], [data-testid*="chunk-bar"], [data-testid*="ChunkBar"], ids-tab',
  // Walk every chunk-bar button, not only the ones marked applicable (empty sections still list their inputs).
  allChunks: true,
  // Player-v2 often leaves .chunk-bar-container as an empty <ul> and paints the
  // section buttons beside it. These labels are still chunks when that happens.
  chunkLabelPattern: '^(Info|Lines \\d+-\\d+|State & Local|Basis|At-Risk|Passive C\\/O|QBI|Less Common Scenarios|Business Information|Income Statement|Federal & State|General Information)$',
  viewAllText: 'View All',
  // Section switcher at the top of some Details screens, e.g. Sch C's
  // "Business Information" / "Income Statement"; each shows different fields.
  chunkBarSelector: '.chunk-bar-container',
  // Link/button that reveals a screen's hidden inputs (and sometimes its tabs / chunk bar).
  zeroReturnSelector: '.pro-input-zero-return',
  zeroReturnLinkSelector: '[data-testid="zero-prefix-button"], [data-testid*="zero-prefix-button"]',
  // Intuit footer / privacy chrome reused the same Link + zero-prefix-button widget.
  chromeLinkPattern: '^(Legal|Privacy|Security|Your Privacy Choices|Terms(?: of (?:Use|Service))?|Cookie(?:s| Settings)?)$',
  maxZeroReturnClicks: 20,
  // Input-addon count badge (e.g. "3") beside a field; clicking it opens that field's itemized
  // breakdown (multistate W-2 wages by source, …). Only badges showing a count are clicked.
  addonButtonSelector: '[class*="Input-addon"] [data-testid$="-icon-control"]',
  maxAddonClicks: 40,
  // PC's breakdown opens in data-testid="stacked-modal" (clicks_2026-10-26T13-05-11-259Z.json).
  dialogSelector: '[data-testid="stacked-modal"], [role="dialog"], [aria-modal="true"]',
  dialogCloseNames: ['cancel', 'close', 'done', 'x', '×'],
  // The breakdown modal has only OK (expDetView-action1); with nothing typed it just closes.
  dialogOkSelector: '[data-testid="expDetView-action1-button"], #expDetView-action1',
};

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const args = process.argv.slice(2);
const INSPECT = args.includes('--inspect');
const MANUAL = args.includes('--manual');
const OUT_PREFIX = MANUAL ? 'proconnect_manual' : 'proconnect_dump';
const outIdx = args.indexOf('--out');
const OUT = outIdx >= 0 && args[outIdx + 1]
  ? path.resolve(args[outIdx + 1])
  : path.resolve('output', `${OUT_PREFIX}_${stamp()}.json`);
// The client's April ID names the run folder downstream (runs/<aprilId>/, audit-pc.csv).
const aprilIdx = args.findIndex((a) => a === '--april-id' || a.startsWith('--april-id='));
const APRIL_ID_ARG = aprilIdx < 0 ? null : (args[aprilIdx].split('=')[1] || args[aprilIdx + 1] || null);
const sectionIdx = args.findIndex((a) => a === '--section' || a.startsWith('--section='));
const SECTION_ARG = sectionIdx < 0 ? null : (args[sectionIdx].split('=')[1] || args[sectionIdx + 1] || null);
const fromIdx = args.findIndex((a) => a === '--from' || a.startsWith('--from='));
const FROM_ARG = fromIdx < 0 ? null : (args[fromIdx].split('=')[1] || args[fromIdx + 1] || null);

// Collapsible left-nav groups. Children often mount as siblings after expand,
// so path[] may not include the group name — walk by expand-delta + position.
const NAV_SECTIONS = new Set([
  'Income', 'Deductions', 'Credits', 'Taxes', 'Other', 'State & Local',
  'Miscellaneous Forms', 'Payments, Penalties & Extensions',
]);

function normSection(s) {
  return String(s ?? '').toLowerCase().replace(/\s*&\s*/g, ' and ').replace(/\s+/g, ' ').trim();
}

function matchesSection(item, name) {
  const want = normSection(name);
  if (!want) return false;
  return [item.label, item.key, ...(item.path ?? [])].some((s) => normSection(s) === want);
}

function matchesNavLabel(item, name) {
  const want = normSection(name);
  if (!want) return false;
  const label = normSection(item.label);
  const key = normSection(item.key);
  return label === want || key === want || label.startsWith(want) || key.startsWith(want);
}

function isNavSection(item) {
  // Level 0 = General / Income / State & Local / federal Other.
  // Level 1 = child groups under those (State & Local > Other, > Income, …).
  if (item.level != null) return item.level === 0;
  return NAV_SECTIONS.has(item.label) || (item.path?.length === 1 && NAV_SECTIONS.has(item.path[0]));
}

// ---------------------------------------------------------------------------
// Terminal: one readline for the whole run. A line answers a pending prompt;
// otherwise it's a command while scraping (p = pause/resume).
// ---------------------------------------------------------------------------
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let pendingAnswer = null;
let onCommand = null;
rl.on('line', (line) => {
  const text = line.trim();
  if (pendingAnswer) {
    const resolve = pendingAnswer;
    pendingAnswer = null;
    resolve(text);
  } else if (onCommand) {
    onCommand(text);
  }
});

function ask(msg) {
  return new Promise((resolve) => {
    pendingAnswer = resolve;
    process.stdout.write(msg);
  });
}

// ---------------------------------------------------------------------------
// Pause button: a floating button on the page (outside the nav and content
// panes, so it never shows up in a dump). Its state lives in the tab's
// sessionStorage so it survives reloads; the scraper checks it between clicks,
// so a pause takes effect once the current click settles.
// ---------------------------------------------------------------------------
const PAUSE_KEY = 'pcx-paused';
const saveSession = (context, page) => saveLogin(context, page, { excludeKeys: [PAUSE_KEY] });

function pauseButtonInit() {
  if (window.top !== window) return;
  const mount = () => {
    if (!document.body || document.getElementById('pcx-pause-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'pcx-pause-btn';
    btn.type = 'button';
    Object.assign(btn.style, {
      position: 'fixed', right: '16px', bottom: '16px', zIndex: '2147483647',
      padding: '10px 16px', font: '600 14px system-ui, sans-serif', color: '#fff',
      border: 'none', borderRadius: '8px', boxShadow: '0 2px 8px rgba(0,0,0,.3)', cursor: 'pointer',
    });
    const render = () => {
      const paused = sessionStorage.getItem('pcx-paused') === '1';
      btn.textContent = paused ? '▶ Resume scraper' : '❚❚ Pause scraper';
      btn.style.background = paused ? '#2e7d32' : '#c62828';
    };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      sessionStorage.setItem('pcx-paused', sessionStorage.getItem('pcx-paused') === '1' ? '0' : '1');
      render();
    });
    window.__pcxRenderPause = render;
    render();
    document.body.appendChild(btn);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
}

async function isPaused(page) {
  return page.evaluate((key) => sessionStorage.getItem(key) === '1', PAUSE_KEY).catch(() => false);
}

async function togglePause(page) {
  await page.evaluate((key) => {
    sessionStorage.setItem(key, sessionStorage.getItem(key) === '1' ? '0' : '1');
    window.__pcxRenderPause?.();
  }, PAUSE_KEY).catch(() => {});
}

// Set by Ctrl-C: the scrape stops at its next safe point (before a click).
let stopRequested = false;
class ScrapeStopped extends Error {}

async function waitIfPaused(page) {
  if (stopRequested) throw new ScrapeStopped('stopped with Ctrl-C');
  if (!MANUAL) await page.evaluate(pauseButtonInit).catch(() => {}); // SPA re-renders can drop it
  if (!(await isPaused(page))) return;
  console.log('⏸  Paused. Click "Resume scraper" in the browser, or type p + Enter here.');
  while (await isPaused(page)) {
    if (stopRequested) throw new ScrapeStopped('stopped with Ctrl-C');
    await page.waitForTimeout(500);
  }
  console.log('▶  Resumed.');
}

// ---------------------------------------------------------------------------
// Frame helpers (nav and content may live in iframes)
// ---------------------------------------------------------------------------
async function findFrame(page, selector) {
  const since = Date.now();
  for (;;) {
    for (const frame of page.frames()) {
      try { if (await frame.$(selector)) return frame; } catch { /* frame detached */ }
    }
    if (!(await stillLoading(page, since))) return null;
    await page.waitForTimeout(250);
  }
}

// Waits only last while a loading spinner (busySelector) is showing, with no time limit.
async function isLoading(page) {
  for (const frame of page.frames()) {
    const busy = await frame.evaluate((sel) => Array.from(document.querySelectorAll(sel)).some((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }), CONFIG.busySelector).catch(() => false);
    if (busy) return true;
  }
  return false;
}

let loadingLoggedAt = 0;

// isLoading for wait loops: Ctrl-C still stops, and a load past 15 s is logged.
async function stillLoading(page, since) {
  if (stopRequested) throw new ScrapeStopped('stopped with Ctrl-C');
  if (!(await isLoading(page))) return false;
  if (Date.now() - since > 15000 && Date.now() - loadingLoggedAt > 15000) {
    loadingLoggedAt = Date.now();
    console.log(`  … still loading after ${Math.round((Date.now() - since) / 1000)}s`);
  }
  return true;
}

// Wait-loop gate: true while loading, then for graceMs more once the spinner is gone.
function waitGate(page, graceMs = CONFIG.loadGraceMs) {
  const since = Date.now();
  let quietSince = null;
  return async () => {
    if (await stillLoading(page, since)) {
      quietSince = null;
      return true;
    }
    quietSince ??= Date.now();
    return Date.now() - quietSince < graceMs;
  };
}

// ---------------------------------------------------------------------------
// Nav discovery: returns visible nav items with a stable key (path + occurrence)
// and tags each with data-pcx-idx so it can be clicked.
// ---------------------------------------------------------------------------
async function collectNavItems(navFrame) {
  return navFrame.evaluate((cfg) => {
    const nav = document.querySelector(cfg.navSelector);
    if (!nav) return [];
    nav.querySelectorAll('[data-pcx-idx]').forEach((e) => e.removeAttribute('data-pcx-idx'));

    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const candidates = Array.from(nav.querySelectorAll(cfg.navItemSelector));
    const candSet = new Set(candidates);

    const closestCandidate = (node) => {
      let el = node.nodeType === 1 ? node : node.parentElement;
      while (el && el !== nav) { if (candSet.has(el)) return el; el = el.parentElement; }
      return null;
    };
    // Text that belongs to this element itself, not to nested nav items.
    const ownText = (el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const parts = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (closestCandidate(n) !== el) continue;
        const t = clean(n.textContent);
        if (t) parts.push(t);
      }
      return clean(parts.join(' '));
    };
    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };

    // A collapsible group's label carries its chevron icon's text, which flips on toggle and would change its key.
    const labels = new Map(candidates.map((c) => [c, ownText(c).replace(/^Chevron (right|down|up|left)\s*/i, '')]));
    const groupCache = new Map();
    const groupLabel = (g) => {
      if (groupCache.has(g)) return groupCache.get(g);
      let label = labels.get(g) || '';
      if (!label) {
        for (const c of candidates) {
          if (c !== g && g.contains(c) && labels.get(c)) { label = labels.get(c); break; }
        }
      }
      groupCache.set(g, label);
      return label;
    };

    const items = [];
    const seen = new Map();
    for (const el of candidates) {
      const label = labels.get(el);
      if (!label || !isVisible(el)) continue;
      if (el.matches('[disabled], [aria-disabled="true"]')) continue;

      const chain = [];
      for (let a = el.parentElement; a && a !== nav; a = a.parentElement) {
        if (a.matches(cfg.navGroupSelector)) {
          const gl = groupLabel(a);
          if (gl) chain.unshift(gl);
        }
      }
      const deduped = chain.filter((t, i) => i === 0 || t !== chain[i - 1]);
      if (deduped.length && deduped[deduped.length - 1] === label) deduped.pop();
      const pathArr = [...deduped, label];

      const base = pathArr.join(' > ');
      const nth = (seen.get(base) || 0) + 1;
      seen.set(base, nth);

      const levelMatch = String(el.className || '').match(/leftnav-level-(\d+)/i);
      const level = levelMatch ? Number(levelMatch[1]) : null;
      const icon = el.querySelector('[class*="leftnav-expandable-icon"], [data-automation-id$="-collapsed"], [data-automation-id$="-expanded"]');
      const iconAuto = icon?.getAttribute('data-automation-id') || '';
      const iconText = `${icon?.textContent || ''} ${el.textContent || ''}`;
      let expanded = el.getAttribute('aria-expanded');
      if (expanded == null && (el.classList.contains('leftnav-expandable') || icon)) {
        if (/-collapsed/i.test(iconAuto) || /chevron right/i.test(iconText)) expanded = 'false';
        else if (/-expanded/i.test(iconAuto) || /chevron down/i.test(iconText)) expanded = 'true';
      }
      if (expanded == null) {
        expanded = el.closest(cfg.navGroupSelector)?.getAttribute('aria-expanded') ?? null;
      }

      const idx = items.length;
      el.setAttribute('data-pcx-idx', String(idx));
      items.push({ idx, label, path: pathArr, key: nth > 1 ? `${base} #${nth}` : base, expanded, level });
    }
    return items;
  }, CONFIG);
}

// ---------------------------------------------------------------------------
// Waiting helpers
// ---------------------------------------------------------------------------
async function contentSignature(frame) {
  if (!frame) return null;
  try {
    return await frame.evaluate((sel) => {
      const root = document.querySelector(sel);
      if (!root) return null;
      let s = root.innerText;
      root.querySelectorAll('input, select, textarea').forEach((c) => { s += '\u0001' + (c.value ?? ''); });
      let h = 5381;
      for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
      return `${s.length}:${h}`;
    }, CONFIG.contentSelector);
  } catch {
    return null;
  }
}

async function waitForContentChange(page, before) {
  const more = waitGate(page);
  for (;;) {
    const sig = await contentSignature(await findFrame(page, CONFIG.contentSelector));
    if (sig && sig !== before) return true;
    if (!(await more())) return false;
    await page.waitForTimeout(200);
  }
}

// Spinner gone, then the pane unchanged for stableWindowMs (an empty chunk bar counts as changing).
async function waitForSettled(page) {
  const more = waitGate(page, CONFIG.settleGraceMs);
  let last = null;
  let stableSince = Date.now();
  for (;;) {
    if (await isLoading(page)) {
      last = null;
      stableSince = Date.now();
    } else {
      const frame = await findFrame(page, CONFIG.contentSelector);
      const sig = await contentSignature(frame);
      const emptyChunkShell = frame
        ? await frame.evaluate((cfg) => {
            if (document.querySelector(cfg.chunkItemSelector)) return false;
            return Array.from(document.querySelectorAll(cfg.chunkBarSelector)).some((bar) => {
              const r = bar.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && !bar.querySelector('button, [role="tab"], li, .chunk-bar-item, .applicable-chunk');
            });
          }, CONFIG).catch(() => false)
        : false;
      if (emptyChunkShell || !sig || sig !== last) {
        last = sig;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= CONFIG.stableWindowMs) {
        return true;
      }
    }
    if (!(await more())) return false;
    await page.waitForTimeout(150);
  }
}

// ---------------------------------------------------------------------------
// Field extraction from the content pane
// ---------------------------------------------------------------------------
async function extractScreen(frame) {
  return frame.evaluate((cfg) => {
    const root = document.querySelector(cfg.contentSelector);
    if (!root) return null;

    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const controlSel =
      'input, select, textarea, [contenteditable="true"], [role="checkbox"], [role="radio"], [role="switch"], ' +
      '[role="combobox"], [role="textbox"], [role="spinbutton"], [role="listbox"]';
    const headingSel = 'h1, h2, h3, h4, h5, h6, [role="heading"], legend';
    const skipTypes = new Set(['hidden', 'submit', 'button', 'image', 'reset', 'file', 'password']);

    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const textWithoutControls = (el) => {
      const c = el.cloneNode(true);
      c.querySelectorAll('select, option, script, style, input, textarea').forEach((x) => x.remove());
      return clean(c.textContent);
    };
    const attrsOf = (el) => {
      const out = {};
      for (const a of el.attributes) {
        if (['id', 'name', 'title', 'placeholder', 'maxlength', 'pattern'].includes(a.name) ||
            a.name.startsWith('data-') || a.name.startsWith('aria-')) {
          out[a.name] = a.value;
        }
      }
      return out;
    };
    const labelFor = (el) => {
      if (el.labels && el.labels.length) {
        const t = clean(Array.from(el.labels).map(textWithoutControls).join(' '));
        if (t) return { text: t, source: 'label' };
      }
      const lb = el.getAttribute('aria-labelledby');
      if (lb) {
        const t = clean(lb.split(/\s+/).map((id) => {
          const n = document.getElementById(id);
          return n ? textWithoutControls(n) : '';
        }).join(' '));
        if (t) return { text: t, source: 'aria-labelledby' };
      }
      const al = clean(el.getAttribute('aria-label'));
      if (al) return { text: al, source: 'aria-label' };
      let a = el.parentElement;
      for (let i = 0; i < 5 && a && a !== root; i++, a = a.parentElement) {
        if (a.querySelectorAll(controlSel).length > 2) break;
        const t = textWithoutControls(a);
        if (t) return { text: t.slice(0, 300), source: 'nearby-text' };
      }
      const hint = clean(el.getAttribute('title') || el.getAttribute('placeholder'));
      return { text: hint, source: hint ? 'title/placeholder' : 'none' };
    };
    const valueOf = (el) => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'select') {
        const sel = Array.from(el.selectedOptions || []);
        // Every choice ("85" / "85 = MACRS 27.5-year SL Residential Rental Building"), minus the blank prompt.
        const options = Array.from(el.options || [])
          .map((o) => ({ value: o.value, text: clean(o.text) }))
          .filter((o) => o.value !== '' || (o.text && o.text !== 'Select'));
        return el.multiple
          ? { value: sel.map((o) => o.value), displayValue: sel.map((o) => clean(o.text)), options }
          : { value: sel[0]?.value ?? '', displayValue: clean(sel[0]?.text ?? ''), options };
      }
      if (tag === 'input') {
        const t = (el.type || 'text').toLowerCase();
        if (t === 'checkbox' || t === 'radio') return { value: el.value, checked: el.checked };
        return { value: el.value };
      }
      if (tag === 'textarea') return { value: el.value };
      const role = el.getAttribute('role');
      if (['checkbox', 'radio', 'switch'].includes(role)) return { checked: el.getAttribute('aria-checked') === 'true' };
      if (role === 'spinbutton') {
        return { value: el.getAttribute('aria-valuetext') ?? el.getAttribute('aria-valuenow') ?? clean(el.innerText) };
      }
      return { value: clean(el.innerText) };
    };
    const tableContext = (el) => {
      const cell = el.closest('td, th, [role="gridcell"], [role="cell"]');
      if (!cell || !root.contains(cell)) return null;
      const row = cell.closest('tr, [role="row"]');
      if (!row) return null;
      const cells = Array.from(row.children);
      const col = cells.indexOf(cell);
      const table = row.closest('table, [role="grid"], [role="table"]');
      let rowIndex = null;
      let columnHeader = '';
      if (table) {
        const rows = Array.from(table.querySelectorAll('tr, [role="row"]'));
        rowIndex = rows.indexOf(row);
        const headerRow = table.querySelector('thead tr') ||
          rows.find((r) => r.querySelector('th, [role="columnheader"]'));
        if (headerRow && headerRow !== row) columnHeader = clean(headerRow.children[col]?.innerText || '');
      }
      return { rowIndex, columnIndex: col, columnHeader, rowLabel: textWithoutControls(cells[0] || row).slice(0, 200) };
    };

    let heading = '';
    const headings = [];
    const fields = [];
    const fieldEls = [];
    for (const el of root.querySelectorAll(`${controlSel}, ${headingSel}`)) {
      if (el.matches(headingSel) && !el.matches(controlSel)) {
        const t = clean(el.innerText);
        if (t) { heading = t; headings.push(t); }
        continue;
      }
      const tag = el.tagName.toLowerCase();
      const native = ['input', 'select', 'textarea'].includes(tag);
      if (tag === 'input' && skipTypes.has((el.type || '').toLowerCase())) continue;
      if (!native && el.querySelector('input, select, textarea')) continue; // wrapper around a native control

      const lab = labelFor(el);
      fieldEls.push(el);
      fields.push({
        index: fields.length,
        heading,
        label: lab.text,
        labelSource: lab.source,
        tag,
        type: tag === 'input' ? (el.type || 'text').toLowerCase() : (el.getAttribute('role') || tag),
        ...valueOf(el),
        disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        readOnly: !!(el.readOnly || el.getAttribute('aria-readonly') === 'true'),
        visible: isVisible(el),
        attributes: attrsOf(el),
        table: tableContext(el),
      });
    }

    // Grids drawn with divs rather than <table> (e.g. Sch C Income Statement:
    // "Bank charges" | FEDERAL | PRIOR YEAR AMOUNT) are labeled by layout. A
    // cell is a control sharing its line with another control; its column is
    // the nearest text above it, its row the text left of the line's first
    // control, and its section the text beside (or else above) the column
    // header. Count badges ("2") and amounts never count as labels.
    const isNumberish = (t) => /^[\d,.$()%\s-]+$/.test(t);
    // Box numbers ("(5A)") and tax years ("2024") are row labels even though they look numeric.
    const isRowToken = (t) => /^\(\d+[A-Za-z]?\)$|^(19|20)\d\d$/.test(t);
    const allTexts = [];
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const t = clean(n.textContent);
      if (!t || n.parentElement?.closest('select, option, script, style, textarea')) continue;
      if (isNumberish(t) && !isRowToken(t)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (r.width && r.height) {
        allTexts.push({
          t,
          r,
          upper: getComputedStyle(n.parentElement).textTransform === 'uppercase',
          button: !!n.parentElement.closest('button, [role="button"], a'),
        });
      }
    }
    const texts = allTexts.filter((x) => !isNumberish(x.t));
    const vOverlap = (a, b) => a.top < b.bottom - 1 && a.bottom > b.top + 1;
    const hOverlap = (a, b) => a.left < b.right - 1 && a.right > b.left + 1;
    const GENERIC_LABEL = /^(expanded detail input|tax id input|tax id dropdown|select dropdown|search)?$/i;
    const rects = fieldEls.map((el) => el.getBoundingClientRect());
    // A heading is left-side text on a line with no control ("Basis Carryovers", "(12J) Section 59(e)...").
    const isHeading = (x, left) =>
      !x.upper && !x.button && !/^NOTE\b/i.test(x.t) && x.r.left < left &&
      !rects.some((o) => o.width && vOverlap(o, x.r));
    const cells = fieldEls
      .map((el, i) => ({ i, r: el.getBoundingClientRect() }))
      .filter((c) => !fields[c.i].table && c.r.width && c.r.height);
    for (const c of cells) {
      const line = cells.filter((o) => vOverlap(o.r, c.r));
      // A lone unlabeled input is a one-column grid cell (K-1 "FEDERAL AMOUNT") only under an
      // uppercase column header; other text above it is just the previous field's label.
      const single = line.length < 2;
      if (single && !GENERIC_LABEL.test(fields[c.i].label)) continue;
      const lineLeft = Math.min(...line.map((o) => o.r.left));
      const header = texts
        .filter((x) => x.r.bottom <= c.r.top + 2 && hOverlap(x.r, c.r) && (!single || x.upper))
        .sort((a, b) => b.r.bottom - a.r.bottom)[0];
      if (!header) continue;
      // A heading between the header and a lone cell starts a new block the header doesn't cover.
      const heading = single && texts
        .filter((x) => x.r.bottom <= c.r.top + 2 && isHeading(x, lineLeft))
        .sort((a, b) => b.r.bottom - a.r.bottom)[0];
      if (heading && heading.r.top > header.r.bottom - 2) continue;
      const rowText = (list) => clean(list
        .filter((x) => vOverlap(x.r, c.r) && x.r.right <= lineLeft + 2)
        .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left)
        .map((x) => x.t).join(' '));
      // Year-only rows (1116 carryovers) fall back to the numeric tokens; others keep their old text.
      const row = rowText(texts) || rowText(allTexts);
      const section = heading || texts
        .filter((x) => vOverlap(x.r, header.r) && x.r.right <= lineLeft + 2)
        .sort((a, b) => a.r.left - b.r.left)[0] ||
        texts
          .filter((x) => x.r.bottom <= header.r.top + 2 && x.r.left < lineLeft)
          .sort((a, b) => b.r.bottom - a.r.bottom)[0];
      fields[c.i].grid = { section: section?.t || '', row, column: header.t };
    }

    // Unlabeled inputs outside any grid only carry a generic aria-label ("expanded detail input");
    // their label is the text between the previous control on the line and this one.
    fields.forEach((f, i) => {
      const r = rects[i];
      if (f.grid || f.table || !GENERIC_LABEL.test(f.label) || !r.width || !r.height) return;
      const leftBound = Math.max(0, ...rects
        .filter((o, j) => j !== i && o.width && vOverlap(o, r) && o.right <= r.left + 2)
        .map((o) => o.right));
      const t = clean(allTexts
        .filter((x) => vOverlap(x.r, r) && x.r.right <= r.left + 2 && x.r.left >= leftBound - 2)
        .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left)
        .map((x) => x.t).join(' '));
      if (t) {
        f.label = t.slice(0, 300);
        f.labelSource = 'row-text';
      }
    });

    // The same cells as nested tables: section > row > { column: value }.
    // Empty cells (and unchecked boxes) are left out.
    const tables = [];
    for (const f of fields) {
      if (!f.grid) continue;
      const v = f.checked !== undefined ? (f.checked || null) : (f.displayValue ?? f.value);
      if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
      let table = tables.find((t) => t.section === f.grid.section);
      if (!table) tables.push(table = { section: f.grid.section, columns: [], rows: [] });
      if (!table.columns.includes(f.grid.column)) table.columns.push(f.grid.column);
      let row = table.rows.find((r) => r.label === f.grid.row);
      if (!row) table.rows.push(row = { label: f.grid.row, values: {} });
      row.values[f.grid.column] = v;
    }

    return { title: headings[0] || '', headings, fields, tables, rawText: root.innerText };
  }, CONFIG);
}

// ---------------------------------------------------------------------------
// Quick Entry and Details helpers
// ---------------------------------------------------------------------------
function screenView(title) {
  if (/^Quick Entry:/.test(title || '')) return 'quick-entry';
  if (/^Details:/.test(title || '')) return 'details';
  return null;
}

async function currentScreenView(page) {
  const title = await detailsHeading(page);
  const fromTitle = screenView(title);
  if (fromTitle) return fromTitle;
  const frame = await findFrame(page, CONFIG.contentSelector);
  const qeRows = frame
    ? await frame.evaluate((sel) => {
        const root = document.querySelector(sel);
        return root ? root.querySelectorAll('[id^="QuickEntry-row-action1-idx-"]').length : 0;
      }, CONFIG.contentSelector).catch(() => 0)
    : 0;
  return qeRows > 0 ? 'quick-entry' : null;
}

async function waitForDetailsView(page) {
  const more = waitGate(page);
  for (;;) {
    if (await currentScreenView(page) === 'details') {
      await waitForSettled(page);
      return (await currentScreenView(page)) === 'details';
    }
    if (!(await more())) break;
    await page.waitForTimeout(200);
  }
  return (await currentScreenView(page)) === 'details';
}

// Rows on the current Quick Entry grid that have a Details button and hold
// data. The grid always ends in a blank row for adding a new entry; checkboxes
// don't count as data since flag columns (e.g. SPOUSE) can be pre-set.
async function quickEntryRows(frame) {
  return frame.evaluate((cfg) => {
    const root = document.querySelector(cfg.contentSelector);
    if (!root) return [];
    const seen = new Set();
    return Array.from(root.querySelectorAll(cfg.quickEntryDetailsSelector)).map((btn) => {
      const id = btn.id || btn.getAttribute('data-testid') || '';
      const m = id.match(/idx-(\d+)/);
      if (!m || seen.has(m[1])) return null;
      seen.add(m[1]);
      const row = btn.closest('tr, [role="row"], [id*="proGridRow"], [class*="proGridRow"]');
      const hasData = !!row && Array.from(row.querySelectorAll('input, select, textarea')).some((c) => {
        if (c.tagName === 'SELECT') {
          const t = (c.selectedOptions[0]?.text || '').trim();
          return t !== '' && !/^select$/i.test(t);
        }
        if (['checkbox', 'radio'].includes((c.type || '').toLowerCase())) return false;
        return (c.value || '').trim() !== '';
      });
      return { id, row: Number(m[1]), hasData };
    }).filter(Boolean);
  }, CONFIG);
}

async function listQuickEntryRows(page) {
  const frame = await findFrame(page, CONFIG.quickEntryDetailsSelector)
    || await findFrame(page, CONFIG.contentSelector);
  if (!frame) return [];
  const rows = await quickEntryRows(frame).catch(() => []);
  return rows.filter((r) => r.hasData).sort((a, b) => a.row - b.row);
}

async function waitForQuickEntryView(page) {
  const more = waitGate(page);
  for (;;) {
    if (await currentScreenView(page) === 'quick-entry') {
      await waitForSettled(page);
      return (await currentScreenView(page)) === 'quick-entry';
    }
    if (!(await more())) break;
    await page.waitForTimeout(200);
  }
  return (await currentScreenView(page)) === 'quick-entry';
}

// Row-level Details on the Quick Entry grid (not the title-bar hamburger).
async function openQuickEntryRowByIndex(page, index) {
  if (!(await waitForQuickEntryView(page))) return false;
  const rows = await listQuickEntryRows(page);
  const row = rows.find((r) => r.row === index) || rows[index];
  if (!row) {
    console.warn(`  ! Quick Entry row ${index + 1} not found (${rows.length} data row(s))`);
    return false;
  }
  const frame = await findFrame(page, CONFIG.quickEntryDetailsSelector)
    || await findFrame(page, CONFIG.contentSelector);
  if (!frame) return false;
  console.log(`  → Quick Entry: Details on row ${row.row + 1}/${rows.length}`);
  const clicked = await frame.evaluate((id) => {
    const el = document.querySelector(`[id="${id}"], [data-testid="${id}"]`);
    if (!el) return false;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    el.click();
    return true;
  }, row.id).catch(() => false);
  if (!clicked) {
    console.warn(`  ! Quick Entry Details button missing for row ${row.row + 1}`);
    return false;
  }
  await page.waitForTimeout(CONFIG.postClickPauseMs);
  await waitForSettled(page);
  return waitForDetailsView(page);
}

// Native click: a pointer click at center is intercepted by the request-bar /
// collection-header overlays (~5s timeout each time) and also hits the wrong
// sibling on overlapping nav items.
async function robustClick(locator) {
  await locator.evaluate((el) => el.click(), undefined, { timeout: 3000 });
}

async function clickAndSettle(page, locator) {
  const before = await contentSignature(await findFrame(page, CONFIG.contentSelector));
  await locator.scrollIntoViewIfNeeded({ timeout: 5000 });
  await robustClick(locator);
  await page.waitForTimeout(CONFIG.postClickPauseMs);
  const changed = await waitForContentChange(page, before);
  const settled = await waitForSettled(page);
  return { changed, settled };
}

// ---------------------------------------------------------------------------
// Zero-return toggles (.pro-input-zero-return)
// ---------------------------------------------------------------------------

async function visibleControlCount(frame) {
  return frame.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return 0;
    return Array.from(root.querySelectorAll('input, select, textarea')).filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).length;
  }, CONFIG.contentSelector).catch(() => 0);
}

async function screenShape(page) {
  const frame = await findFrame(page, CONFIG.contentSelector);
  const tabs = frame ? await detailTabs(frame).catch(() => []) : [];
  let chunks = frame ? await chunkButtons(frame).catch(() => []) : [];
  if (!chunks.length) {
    for (const f of page.frames()) {
      chunks = await chunkButtons(f).catch(() => []);
      if (chunks.length) break;
    }
  }
  return {
    frame,
    sig: await contentSignature(frame),
    controls: frame ? await visibleControlCount(frame) : 0,
    tabs: tabs.map((t) => t.label),
    chunks: chunks.map((c) => c.label),
  };
}

async function detailsHeading(page) {
  for (const frame of page.frames()) {
    const t = await frame.evaluate((sel) => {
      const root = document.querySelector(sel);
      if (!root) return '';
      const h = root.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"], legend');
      return (h?.innerText || '').replace(/\s+/g, ' ').trim();
    }, CONFIG.contentSelector).catch(() => '');
    if (t) return t;
  }
  return '';
}

async function waitForZeroReturnReveal(page, before) {
  const startTitle = await detailsHeading(page);
  const more = waitGate(page);
  let logged = false;
  for (;;) {
    await page.waitForTimeout(300);
    const title = await detailsHeading(page);
    const now = await screenShape(page);
    const openedDetails = /^details:/i.test(title) && title !== startTitle;
    const moreFields = now.controls > before.controls;
    const moreTabs = now.tabs.length > before.tabs.length;
    if (openedDetails || moreFields || moreTabs) {
      if (!logged) {
        logged = true;
        console.log(`      revealed "${title || 'fields'}" (${before.controls} → ${now.controls} inputs)`);
      }
      await waitForSettled(page);
      const settledTitle = await detailsHeading(page);
      if (/^details:/i.test(settledTitle) || (await screenShape(page)).controls > before.controls) {
        return { ...now, title: settledTitle };
      }
    }
    if (!(await more())) break;
  }
  return null;
}

// Tags the clickable inside each zero-return block with data-pcx-zr.
// nav: a Link / "Back to …" / zero-prefix control that switches the pane
// after the current tabs/chunks are done (not a same-screen show/hide toggle).
async function zeroReturnToggles(frame) {
  return frame.evaluate((cfg) => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const isVisible = (e) => {
      if (!e) return false;
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const chromeRe = new RegExp(cfg.chromeLinkPattern, 'i');
    const isNavBtn = (btn, text) => {
      const testid = btn.getAttribute('data-testid') || '';
      return testid.includes('zero-prefix-button') || /^back to /i.test(text);
    };
    const deepQuery = (root, sel) => {
      const out = [];
      const visit = (node) => {
        if (!node?.querySelectorAll) return;
        out.push(...node.querySelectorAll(sel));
        for (const el of node.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
      };
      visit(root);
      return out;
    };
    document.querySelectorAll('[data-pcx-zr]').forEach((e) => e.removeAttribute('data-pcx-zr'));
    const seen = {};
    const root = document.querySelector(cfg.contentSelector) || document;
    const rootBox = root.getBoundingClientRect?.() || { top: 0, height: innerHeight };
    const inFormHeader = (btn) => {
      const y = btn.getBoundingClientRect().top;
      return y >= rootBox.top - 8 && y <= rootBox.top + Math.min(220, Math.max(120, rootBox.height * 0.25));
    };
    const blocks = deepQuery(root, cfg.zeroReturnSelector);
    const loose = deepQuery(root, cfg.zeroReturnLinkSelector)
      .filter((el) => !blocks.some((b) => b.contains(el)));
    return [...blocks, ...loose].map((block, idx) => {
      const btn = block.matches?.('button, a, [role="button"], [role="link"]') && isVisible(block)
        ? block
        : (deepQuery(block, 'button, a, [role="button"], [role="link"]').find(isVisible) || (isVisible(block) ? block : null));
      if (!btn) return null;
      const text = clean(btn.innerText || btn.textContent) || clean(block.innerText);
      if (!text || chromeRe.test(text)) return null;
      const testid = btn.getAttribute('data-testid') || '';
      const isZeroPrefix = testid.includes('zero-prefix-button');
      const inZeroWrap = !!(block.closest?.('.pro-input-zero-return') || block.matches?.('.pro-input-zero-return'));
      const inStickyHeader = !!(btn.closest?.('[class*="stickyHeader"], [class*="sticky-header"], [class*="view-header"]'));
      // Header .pro-input-zero-return + zero-prefix-button is a pane switch
      // (e.g. "General Information"). Field-row toggles stay expand-only.
      const headerNav = isZeroPrefix && (inFormHeader(btn) || inStickyHeader);
      const nav = headerNav || (/^back to /i.test(text) && !inZeroWrap) || (isNavBtn(btn, text) && !inZeroWrap && inFormHeader(btn));
      if (nav && !headerNav && !inFormHeader(btn) && !/^back to /i.test(text)) return null;
      btn.setAttribute('data-pcx-zr', String(idx));
      seen[text] = (seen[text] || 0) + 1;
      return { idx, key: `${text}#${seen[text]}`, text, nav, inZeroWrap, testid: btn.getAttribute('data-testid') || '' };
    }).filter(Boolean);
  }, CONFIG).catch(() => []);
}

async function zeroReturnLinksOnPage(page) {
  const out = [];
  for (const frame of page.frames()) {
    const items = await zeroReturnToggles(frame).catch(() => []);
    for (const t of items) out.push({ ...t, frame });
  }
  return out;
}

async function clickZeroReturnLink(page, link) {
  // One native click on the tagged button — the same path as left-nav items.
  // A pointer retry (or a second click) closes the Details pane this opens.
  return link.frame.evaluate((idx) => {
    const el = document.querySelector(`[data-pcx-zr="${idx}"]`);
    if (!el) return false;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    el.click();
    return true;
  }, link.idx).catch(() => false);
}

// Clicks every zero-return toggle on the showing screen once so the fields it
// reveals get dumped. A toggle that was already open hides fields when clicked,
// so that click is undone. Returns the labels of the toggles left open.
async function expandZeroReturn(page) {
  const tried = new Set();
  const opened = [];
  for (let n = 0; n < CONFIG.maxZeroReturnClicks; n++) {
    await waitIfPaused(page);
    const frame = await findFrame(page, CONFIG.zeroReturnSelector);
    if (!frame) break;
    const toggle = (await zeroReturnToggles(frame)).find((t) => !t.nav && !tried.has(t.key));
    if (!toggle) break;
    tried.add(toggle.key);
    const loc = frame.locator(`[data-pcx-zr="${toggle.idx}"]`);
    const before = await visibleControlCount(frame);
    await clickAndSettle(page, loc);
    const after = await visibleControlCount(frame);
    if (after < before) {
      const again = (await zeroReturnToggles(frame)).find((t) => t.key === toggle.key);
      if (again) await clickAndSettle(page, frame.locator(`[data-pcx-zr="${again.idx}"]`));
      continue;
    }
    opened.push(toggle.key);
    console.log(`      opened zero-return "${toggle.key}" (${before} → ${after} inputs)`);
  }
  return opened;
}

// ---------------------------------------------------------------------------
// Input-addon breakdowns (count badge beside a field)
// ---------------------------------------------------------------------------

// Tags each addon badge that shows a count with data-pcx-addon; returns { idx, fieldId, count }.
async function addonBadges(frame) {
  return frame.evaluate((cfg) => {
    const root = document.querySelector(cfg.contentSelector);
    if (!root) return [];
    root.querySelectorAll('[data-pcx-addon]').forEach((e) => e.removeAttribute('data-pcx-addon'));
    return Array.from(root.querySelectorAll(cfg.addonButtonSelector)).map((btn, idx) => {
      const r = btn.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return null;
      const count = Number((btn.innerText || '').trim());
      if (!Number.isInteger(count) || count < 1) return null;
      btn.setAttribute('data-pcx-addon', String(idx));
      const fieldId = (btn.getAttribute('data-testid') || '').replace(/-icon-control$/, '');
      return { idx, fieldId, count };
    }).filter(Boolean);
  }, CONFIG).catch(() => []);
}

// Marks every visible control and dialog on every frame, so a later snapshot can tell what a click revealed.
async function markRevealBaseline(page) {
  for (const frame of page.frames()) {
    await frame.evaluate((cfg) => {
      for (const e of document.querySelectorAll(`input, select, textarea, ${cfg.dialogSelector}`)) {
        const r = e.getBoundingClientRect();
        // Hidden inputs already in the DOM are what an inline breakdown reveals, so leave them unmarked.
        if (r.width > 0 && r.height > 0) e.setAttribute('data-pcx-pre', '1');
        else e.removeAttribute('data-pcx-pre');
      }
    }, CONFIG).catch(() => {});
  }
}

// What appeared after the badge click: an open dialog (modal breakdown) and/or new visible controls (inline).
async function revealedDetail(page) {
  const out = { dialogs: [], inputs: [], rawText: '', debug: [] };
  for (const frame of page.frames()) {
    const part = await frame.evaluate((cfg) => {
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const visible = (e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      // Modal wrappers (stacked-modal) can be 0×0 around fixed-position content, so look inside.
      const visibleDeep = (e) => visible(e) || Array.from(e.querySelectorAll('*')).some(visible);
      const labelOf = (e) => clean(
        (e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`)?.innerText) ||
        e.getAttribute('aria-label') || e.closest('label')?.innerText || ''
      );
      const ctlValue = (ctl) => (ctl.tagName === 'SELECT' ? ctl.options[ctl.selectedIndex]?.text ?? ctl.value : ctl.value);
      const rowOf = (e) => {
        const row = e.closest('tr, [role="row"], [class*="Row"], [class*="row"]');
        if (!row) return null;
        const cells = Array.from(row.querySelectorAll('td, th, [role="cell"], [role="gridcell"], [role="columnheader"]'));
        // Div-built grids have no cell elements; fall back to the row's controls in order.
        if (!cells.length) return Array.from(row.querySelectorAll('input, select, textarea')).map(ctlValue);
        return cells.map((c) => {
          const ctl = c.querySelector('input, select, textarea');
          return ctl ? ctlValue(ctl) : clean(c.innerText);
        });
      };
      const describe = (e) => ({
        id: e.id || null,
        testid: e.getAttribute('data-testid') || null,
        tag: e.tagName.toLowerCase(),
        type: (e.type || '').toLowerCase(),
        label: labelOf(e),
        value: e.tagName === 'SELECT' ? e.value : e.value ?? null,
        displayValue: e.tagName === 'SELECT' ? e.options[e.selectedIndex]?.text ?? null : undefined,
        checked: e.type === 'checkbox' || e.type === 'radio' ? e.checked : undefined,
        row: rowOf(e),
      });
      const okHosts = Array.from(document.querySelectorAll(cfg.dialogOkSelector)).filter(visible)
        .map((b) => b.closest(cfg.dialogSelector) ?? b.closest('[class*="odal"]') ?? b.parentElement?.parentElement);
      const open = [...new Set([
        ...Array.from(document.querySelectorAll(cfg.dialogSelector)).filter((d) => !d.hasAttribute('data-pcx-pre') && visibleDeep(d)),
        ...okHosts.filter(Boolean),
      ])];
      // A role="dialog" nested in stacked-modal is the same breakdown; keep the outermost.
      const dialogs = open.filter((d) => !open.some((o) => o !== d && o.contains(d))).map((d) => ({
        title: clean(d.querySelector('h1, h2, h3, h4, [role="heading"]')?.innerText || d.getAttribute('aria-label') || ''),
        rawText: d.innerText,
        headers: Array.from(d.querySelectorAll('th, [role="columnheader"]')).map((h) => clean(h.innerText)),
        inputs: Array.from(d.querySelectorAll('input, select, textarea')).filter(visible).map(describe),
      }));
      const fresh = Array.from(document.querySelectorAll('input, select, textarea'))
        .filter((e) => !e.hasAttribute('data-pcx-pre') && visible(e) && !open.some((d) => d.contains(e)))
        .map(describe);
      const debug = dialogs.length || fresh.length ? [] : Array.from(document.querySelectorAll('[data-testid*="modal" i], [data-testid*="expDetView"], [class*="odal"], [role="dialog"]'))
        .slice(0, 15)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return { testid: e.getAttribute('data-testid'), cls: String(e.className || '').slice(0, 80), w: Math.round(r.width), h: Math.round(r.height), display: getComputedStyle(e).display, visibleInside: visibleDeep(e) };
        });
      return { dialogs, inputs: fresh, debug, url: location.href.slice(0, 80) };
    }, CONFIG).catch(() => null);
    if (!part) continue;
    out.dialogs.push(...part.dialogs);
    out.inputs.push(...part.inputs);
    if (part.debug.length) out.debug.push({ frame: part.url, nodes: part.debug });
  }
  out.rawText = out.dialogs.map((d) => d.rawText).join('\n');
  if (out.dialogs.length || out.inputs.length) delete out.debug;
  return out;
}

// Closes a breakdown: a Cancel/Close-style button, else the breakdown modal's own OK (nothing was
// typed, so OK only closes), then Escape.
async function closeRevealedDetail(page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let open = false;
    for (const frame of page.frames()) {
      const closed = await frame.evaluate((cfg) => {
        const visible = (e) => {
          const r = e.getBoundingClientRect();
          const s = getComputedStyle(e);
          return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
        };
        const visibleDeep = (e) => visible(e) || Array.from(e.querySelectorAll('*')).some(visible);
        const dialogs = Array.from(document.querySelectorAll(cfg.dialogSelector)).filter(visibleDeep);
        const looseOk = Array.from(document.querySelectorAll(cfg.dialogOkSelector)).find(visible);
        if (!dialogs.length && !looseOk) return null;
        const isClose = (s) => cfg.dialogCloseNames.includes((s || '').trim().toLowerCase());
        for (const d of dialogs) {
          const btn = Array.from(d.querySelectorAll('button, [role="button"]')).filter(visible).find((b) =>
            isClose(b.innerText) || isClose(b.getAttribute('aria-label')))
            ?? Array.from(d.querySelectorAll(cfg.dialogOkSelector)).find(visible);
          if (btn) { btn.click(); return true; }
        }
        if (looseOk) { looseOk.click(); return true; }
        return false;
      }, CONFIG).catch(() => null);
      if (closed !== null) open = true;
    }
    if (!open) return true;
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(300);
  }
  return false;
}

// Badge buttons (tabindex=-1 icon controls) may open on pointer/mouse down rather than click, and
// Playwright's actionability wait timed out on them, so try a trusted forced click, then a dispatched
// pointer/mouse sequence, then a bare DOM click — stopping at the first that opens something.
const BADGE_CLICKS = [
  ['mouse', (loc) => loc.click({ force: true, timeout: 3000 })],
  ['pointer-events', (loc) => loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseup', at));
    el.dispatchEvent(new MouseEvent('click', at));
  }, undefined, { timeout: 3000 })],
  ['dom-click', (loc) => robustClick(loc)],
];

// Clicks every count badge on the showing screen, records what it reveals on the matching field
// (field.addonDetail) and closes it again. Inline breakdowns are toggled closed with a second click.
async function captureAddonDetails(page, frame, screen) {
  if (!frame || !screen?.fields?.length) return;
  const badges = (await addonBadges(frame)).slice(0, CONFIG.maxAddonClicks);
  for (const badge of badges) {
    await waitIfPaused(page);
    const field = screen.fields.find((f) => f.attributes?.id === badge.fieldId || f.attributes?.id === `field-${badge.fieldId}-label`)
      ?? screen.fields.find((f) => (f.attributes?.id ?? '').includes(badge.fieldId));
    try {
      await markRevealBaseline(page);
      const loc = frame.locator(`[data-pcx-addon="${badge.idx}"]`);
      await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      let detail = null;
      let clickedBy = null;
      for (const [how, click] of BADGE_CLICKS) {
        await click(loc).catch(() => {});
        const more = waitGate(page);
        for (;;) {
          await page.waitForTimeout(250);
          detail = await revealedDetail(page);
          if (detail.dialogs.length || detail.inputs.length || !(await more())) break;
        }
        if (detail.dialogs.length || detail.inputs.length) {
          clickedBy = how;
          break;
        }
      }
      await waitForSettled(page);
      detail = await revealedDetail(page);
      const record = { fieldId: badge.fieldId, count: badge.count, clickedBy, ...detail };
      if (field) field.addonDetail = record;
      (screen.addonDetails ??= []).push(record);
      console.log(`      addon "${badge.fieldId}" (${badge.count}): ${detail.dialogs.length} dialog(s), ${detail.inputs.length} new input(s)${clickedBy ? ` via ${clickedBy}` : ' — no click opened it'}`);
      if (detail.debug) console.log(`      ! nothing detected; modal-like nodes: ${JSON.stringify(detail.debug).slice(0, 400)}`);
      // Inline breakdowns toggle closed with the badge; anything else (incl. an undetected modal) gets the close pass.
      if (detail.inputs.length && !detail.dialogs.length) await robustClick(frame.locator(`[data-pcx-addon="${badge.idx}"]`)).catch(() => {});
      else await closeRevealedDetail(page);
      await waitForSettled(page);
    } catch (err) {
      (screen.addonDetails ??= []).push({ fieldId: badge.fieldId, count: badge.count, error: String(err.message || err).split('\n')[0] });
      await closeRevealedDetail(page);
    }
  }
}

// ---------------------------------------------------------------------------
// Details chunks (chunk-bar sections)
// ---------------------------------------------------------------------------

// Tags each section button in the chunk bar with data-pcx-chunk and returns
// { idx, label, active } for the applicable ones (all of them if none is
// marked). Earlier screens' chunk bars can stay mounted but hidden, so it
// uses the visible bar inside the content pane, not just the first one. The
// bar's markup isn't fixed, so it takes the outermost clickable elements,
// else the bar's text-bearing leaf elements.
async function chunkButtons(frame) {
  return frame.evaluate((cfg) => {
    const isVisible = (e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const clickSel = 'button, [role="tab"], [role="button"], a, .chunk-bar-item, ids-tab, [class*="chunk-bar"], [data-testid*="chunk"]';
    const deepQuery = (root, sel) => {
      const out = [];
      const visit = (node) => {
        if (!node?.querySelectorAll) return;
        try { out.push(...node.querySelectorAll(sel)); } catch { /* invalid in some roots */ }
        for (const el of node.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
      };
      visit(root);
      return out;
    };
    const isZeroReturn = (e) => !!(e.closest?.('.pro-input-zero-return')
      || String(e.getAttribute?.('data-testid') || '').includes('zero-prefix-button')
      || e.querySelector?.('[data-testid="zero-prefix-button"], [data-testid*="zero-prefix-button"]'));
    // Entry tabs (payer / dependent / K-1 name). Do not require "View All" —
    // Dependents and 1099 lists often omit it, and those tabs are not chunks.
    const inEntryTabs = (e) => {
      if (e.closest?.(cfg.chunkBarSelector)) return false;
      return !!e.closest?.(cfg.detailTabListSelector);
    };
    const skip = (e) => !e || !isVisible(e) || isZeroReturn(e)
      || !!e.closest?.('.leftnav-container, footer, [role="contentinfo"], [class*="footer"], [data-testid*="footer"]')
      || inEntryTabs(e);
    const clickables = (root) => {
      if (!root) return [];
      let buttons = deepQuery(root, clickSel).filter((e) => !skip(e));
      buttons = buttons.filter((b) => !buttons.some((o) => o !== b && o.contains(b)));
      if (!buttons.length) {
        buttons = deepQuery(root, '*').filter((e) => !skip(e) && !e.children.length && clean(e.textContent));
      }
      return buttons;
    };
    document.querySelectorAll('[data-pcx-chunk]').forEach((e) => e.removeAttribute('data-pcx-chunk'));
    const root = document.querySelector(cfg.contentSelector);
    const bars = Array.from(document.querySelectorAll(cfg.chunkBarSelector)).filter(isVisible);
    const populated = bars.map((bar) => ({ bar, buttons: clickables(bar) })).filter((x) => x.buttons.length);
    // An empty player-v2 <ul> mounts first; prefer a bar that already has tabs.
    let bar = (populated.find((x) => root && root.contains(x.bar)) || populated[0])?.bar;
    let buttons = populated.find((x) => x.bar === bar)?.buttons;
    if (!bar) bar = bars.find((b) => root && root.contains(b)) || bars[0];
    // No chunk bar on the page means no chunks; the fallbacks below would otherwise turn every
    // field label in the content pane (General > Client Information) into a "chunk".
    if (!bar) return [];
    if (!buttons?.length) buttons = clickables(bar);

    const labelRe = new RegExp(cfg.chunkLabelPattern);
    const hostOf = (el) => el.closest?.('button, [role="tab"], [role="button"], a, li, .chunk-bar-item, ids-tab') || el;
    const addButton = (list, seen, el) => {
      const host = hostOf(el);
      if (skip(host) || seen.has(host)) return;
      const label = clean(host.innerText || host.textContent);
      if (!label || label === cfg.viewAllText || /^New Tab$/i.test(label)) return;
      // Site chrome and the Details view toggle, not form sections.
      if (new RegExp(cfg.chromeLinkPattern, 'i').test(label) || /^Details$/i.test(label)) return;
      if (/^\d+$/.test(label) && !labelRe.test(label)) return;
      if (label.length > 40 && !labelRe.test(label)) return;
      seen.add(host);
      list.push(host);
    };

    // v2 paints section buttons beside the empty <ul>, on the bar's parent, or
    // in a header sibling of the scrollable content pane.
    if (!buttons?.length) {
      buttons = [];
      const seen = new Set();
      const scopes = [bar, bar?.parentElement, root].filter(Boolean);
      for (const scope of scopes) {
        for (const e of deepQuery(scope, cfg.chunkItemSelector)) addButton(buttons, seen, e);
        for (const e of clickables(scope)) addButton(buttons, seen, e);
      }
      if (!buttons.length && root) {
        for (const e of deepQuery(root, 'button, [role="tab"], [role="button"], a, ids-tab, .nav-link')) {
          if (labelRe.test(clean(e.innerText || e.textContent))) addButton(buttons, seen, e);
        }
      }
    }

    if (buttons?.length) {
      const known = buttons.filter((b) => {
        const t = clean(b.innerText || b.textContent);
        return labelRe.test(t) || /^\d+\s+more\b/i.test(t);
      });
      if (known.length >= 2) buttons = known;
    }

    if (!bar && !buttons?.length) return [];
    const scope = bar || root || document.body;
    const isActive = (b) => {
      const marked = (e) => e.getAttribute('aria-selected') === 'true' || e.getAttribute('aria-pressed') === 'true' ||
        e.getAttribute('aria-current') === 'true' || e.getAttribute('aria-current') === 'page' ||
        /(^|[\s_-])(active|selected|current)([\s_-]|$)/i.test(String(e.className || ''));
      for (let e = b; e && e !== scope; e = e.parentElement) if (marked(e)) return true;
      return false;
    };
    const anyMarked = buttons.some((b) => b.querySelector?.(cfg.applicableChunkSelector) || b.matches?.(cfg.applicableChunkSelector));
    return buttons.map((b, idx) => {
      b.setAttribute('data-pcx-chunk', String(idx));
      const label = clean(b.innerText || b.textContent);
      return {
        idx,
        label,
        // "3 more Overflow": opens a menu holding the chunks that don't fit in the bar.
        overflow: /^\d+\s+more\b/i.test(label),
        active: isActive(b),
        applicable: !anyMarked || !!(b.querySelector?.(cfg.applicableChunkSelector) || b.matches?.(cfg.applicableChunkSelector)),
      };
    }).filter((c) => c.label && (cfg.allChunks || c.applicable));
  }, CONFIG);
}

// The frame holding the visible chunk bar and its applicable buttons. Waits only while the page is
// loading, or up to emptyBarTimeoutMs while a visible bar is still empty (K-1 / Sch C player-v2
// mounts an empty <ul> first; a bar PC never fills is handled by refreshing the tab).
async function findChunkBar(page, emptyBarTimeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    let emptyBar = false;
    for (const frame of page.frames()) {
      const chunks = await chunkButtons(frame).catch(() => []);
      if (chunks.length) return { frame, chunks };
      emptyBar = emptyBar || await frame.evaluate((sel) => Array.from(document.querySelectorAll(sel)).some((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }), CONFIG.chunkBarSelector).catch(() => false);
    }
    if (await stillLoading(page, start)) {
      await page.waitForTimeout(250);
      continue;
    }
    if (!emptyBar || Date.now() - start >= emptyBarTimeoutMs) break;
    await page.waitForTimeout(250);
  }
  return { frame: null, chunks: [] };
}

const OVERFLOW_ITEM_SELECTOR = '[role="menuitem"], [role="option"], .dropdown-item, li, button, a';

// Clicks the chunk bar's "N more" button and tags the menu items it shows with data-pcx-more.
// The menu can render in a portal and the bar may re-render, so items are matched by text that
// wasn't visible before the click; real menu items (role="menuitem", …) win over plain leaves.
async function openChunkOverflow(page, frame, overflow) {
  const visibleTexts = (f) => f.evaluate((sel) => Array.from(document.querySelectorAll(sel))
    .filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })
    .map((e) => (e.innerText || '').replace(/\s+/g, ' ').trim()), OVERFLOW_ITEM_SELECTOR).catch(() => []);
  const before = new Set();
  for (const f of page.frames()) for (const t of await visibleTexts(f)) before.add(t);
  await robustClick(frame.locator(`[data-pcx-chunk="${overflow.idx}"]`));
  await page.waitForTimeout(400);
  const items = [];
  for (const f of page.frames()) {
    const labels = await f.evaluate(([sel, seen]) => {
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const visible = (e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      document.querySelectorAll('[data-pcx-more]').forEach((e) => e.removeAttribute('data-pcx-more'));
      const old = new Set(seen);
      const fresh = Array.from(document.querySelectorAll(sel)).filter((e) => {
        const t = clean(e.innerText);
        return t && t.length <= 60 && !old.has(t) && visible(e);
      });
      const menu = fresh.filter((e) => e.matches('[role="menuitem"], [role="option"], .dropdown-item'));
      const pool = menu.length ? menu : fresh;
      const leaves = pool.filter((e) => !pool.some((o) => o !== e && e.contains(o)));
      return leaves.map((e, i) => {
        e.setAttribute('data-pcx-more', String(i));
        return clean(e.innerText);
      });
    }, [OVERFLOW_ITEM_SELECTOR, [...before]]).catch(() => []);
    labels.forEach((label, idx) => items.push({ frame: f, idx, label }));
  }
  return items;
}

async function overflowChunkLabels(page, frame, overflow) {
  const items = await openChunkOverflow(page, frame, overflow);
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(200);
  return items.map((i) => i.label);
}

async function clickOverflowChunk(page, frame, overflow, label) {
  const item = (await openChunkOverflow(page, frame, overflow)).find((i) => i.label === label);
  if (!item) {
    await page.keyboard.press('Escape').catch(() => {});
    return false;
  }
  await clickAndSettle(page, item.frame.locator(`[data-pcx-more="${item.idx}"]`));
  return true;
}

// What every chunk bar on the page looks like, for a dump record when a bar
// exists but no button was picked up (so the selectors can be fixed).
async function chunkBarDebug(page) {
  const out = [];
  for (const frame of page.frames()) {
    const bars = await frame.evaluate((cfg) => {
      const root = document.querySelector(cfg.contentSelector);
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const labelRe = new RegExp(cfg.chunkLabelPattern);
      const nearby = [];
      for (const e of document.querySelectorAll('button, [role="tab"], [role="button"], a, ids-tab, .nav-link')) {
        const t = clean(e.innerText || e.textContent);
        if (t && (labelRe.test(t) || /chunk/i.test(`${e.className} ${e.getAttribute('data-testid') || ''}`))) {
          nearby.push({ label: t.slice(0, 80), testid: e.getAttribute('data-testid'), className: String(e.className || '').slice(0, 120) });
        }
      }
      return Array.from(document.querySelectorAll(cfg.chunkBarSelector)).map((bar) => {
        const r = bar.getBoundingClientRect();
        const parent = bar.parentElement;
        return {
          visible: r.width > 0 && r.height > 0,
          inContentPane: !!root && root.contains(bar),
          html: bar.outerHTML.slice(0, 1500),
          parentHtml: parent ? parent.outerHTML.slice(0, 2000) : null,
          nearby,
        };
      });
    }, CONFIG).catch(() => []);
    for (const b of bars) out.push({ frameUrl: frame.url(), ...b });
  }
  return out;
}

// Single-entry sections have no other tab to refresh through: switch to the nearest sibling sidebar
// item (same level, never a level-0 section) and back so PC re-renders the section.
async function reloadNavSection(page, navFrame, item) {
  if (!item || item.level === 0) return false;
  navFrame = (await findFrame(page, CONFIG.navSelector)) || navFrame;
  let items = await collectNavItems(navFrame);
  const at = items.findIndex((it) => it.key === item.key);
  if (at < 0) return false;
  const here = items[at];
  const level = here.level ?? null;
  // Leaf items only (clicking a group header would collapse/expand it), never level 0.
  const leafAt = (i, lvl) => {
    const it = items[i];
    return it && it.expanded === null && !isNavSection(it) && it.level !== 0 && (it.level ?? null) === lvl;
  };
  // Nearest match scanning outward from `at`, without crossing an item above `floor` level (the parent).
  const nearest = (lvl, floor) => {
    const inside = (i) => items[i] && !isNavSection(items[i]) && (floor == null || items[i].level == null || items[i].level >= floor);
    for (let i = at - 1; i >= 0 && inside(i); i--) if (leafAt(i, lvl)) return items[i];
    for (let i = at + 1; i < items.length && inside(i); i++) if (leafAt(i, lvl)) return items[i];
    return null;
  };
  // A sibling under the same parent group; an only child (level 2+) falls back to a leaf one level up.
  let pick = nearest(level, level);
  if (!pick && level != null && level >= 2) pick = nearest(level - 1, level - 1);
  if (!pick) return false;
  console.log(`    ↻ refresh: "${pick.label}" and back to "${item.label}"`);
  await robustClick(navFrame.locator(`[data-pcx-idx="${pick.idx}"]`), `"${pick.key}"`);
  await waitForSettled(page);
  let frame = await findFrame(page, CONFIG.navSelector);
  if (!frame) {
    await openInputReturn(page);
    frame = await findFrame(page, CONFIG.navSelector);
    if (!frame) return false;
  }
  items = await collectNavItems(frame);
  const back = items.find((it) => it.key === item.key);
  if (!back) return false;
  await robustClick(frame.locator(`[data-pcx-idx="${back.idx}"]`), `"${back.key}"`);
  await waitForSettled(page);
  return true;
}

// A Details tab whose chunk bar is still empty (the section buttons never rendered).
async function emptyChunkBarShowing(page) {
  for (const frame of page.frames()) {
    const empty = await frame.evaluate((cfg) => Array.from(document.querySelectorAll(cfg.chunkBarSelector))
      .some((b) => !b.querySelector('button, [role="tab"], li, .chunk-bar-item, .applicable-chunk')), CONFIG).catch(() => false);
    if (empty) return true;
  }
  return false;
}

// Tags the Details screen's entry tabs with data-pcx-tab and returns
// { idx, label, active } for each, minus "View All". Labels are truncated by
// ProConnect ("Thrift Savings Plan-...") and can repeat, so tabs are addressed
// by position, never by label.
async function detailTabs(frame) {
  return frame.evaluate((cfg) => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    document.querySelectorAll('[data-pcx-tab]').forEach((e) => e.removeAttribute('data-pcx-tab'));
    const root = document.querySelector(cfg.contentSelector) || document;
    const lists = Array.from(root.querySelectorAll(cfg.detailTabListSelector))
      .filter((l) => !l.closest(cfg.chunkBarSelector));
    // role="tab" when present: a tab's own action buttons sit inside it.
    const tabsOf = (list) => {
      const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
      const all = tabs.length ? tabs : Array.from(list.querySelectorAll('button'));
      return all.filter((t) => !all.some((o) => o !== t && o.contains(t)));
    };
    // Prefer .tab-tabslist / collection-tabs; the list with "View All" is the entry tabs.
    const list = lists.find((l) => /tab-tabslist|collection-tabs/i.test(`${l.className} ${l.getAttribute('data-testid') || ''}`)) ||
      lists.find((l) => tabsOf(l).some((t) => clean(t.innerText) === cfg.viewAllText)) ||
      lists.find((l) => tabsOf(l).length);
    if (!list) return [];
    // ProConnect cuts long names ("Contracting-Veterans..."); the full one is
    // looked for in the tab's title/aria-label attributes.
    const fullName = (t, label) => {
      const short = label.replace(/(\.\.\.|…)$/, '').trim();
      if (short === label) return label;
      const names = [t, ...t.querySelectorAll('*')]
        .flatMap((e) => [e.getAttribute('title'), e.getAttribute('aria-label'), e.textContent])
        .map(clean)
        .filter((n) => n && n.startsWith(short) && !/(\.\.\.|…)$/.test(n));
      return names.sort((a, b) => b.length - a.length)[0] || label;
    };
    return tabsOf(list)
      .map((t, idx) => {
        const labelEl = t.querySelector(cfg.detailTabLabelSelector) || t;
        labelEl.setAttribute('data-pcx-tab', String(idx));
        const label = clean(labelEl.innerText || labelEl.textContent);
        return { idx, label, name: fullName(t, label), active: t.getAttribute('aria-selected') === 'true' };
      })
      .filter((t) => t.label && t.label !== cfg.viewAllText);
  }, CONFIG);
}

// Identifies a Details section (not one entry of it) so a second nav item
// landing on the same section doesn't walk it again: the title minus the
// showing entry's name (the nav label for untitled screens, e.g. Adjustments
// to Income), plus its tab and chunk labels. Returns null when the screen has
// neither tabs nor chunks, i.e. nothing to walk.
async function detailsSectionKey(page, title, navLabel) {
  const frame = await findFrame(page, CONFIG.contentSelector);
  const tabs = frame ? await detailTabs(frame) : [];
  const { chunks } = await findChunkBar(page);
  if (!tabs.length && !chunks.length) return null;
  const active = tabs.find((t) => t.active)?.label;
  const base = (active ? (title || '').replace(active, '') : title || '').trim() || `nav:${navLabel}`;
  return JSON.stringify([base, tabs.map((t) => t.label), chunks.map((c) => c.label)]);
}

// Title-bar hamburger (aria-label="Details") — the only control that leaves
// Quick Entry before the chunk/tab/link walk. Searches every frame; the
// button sits in the view header, not always inside the content scroller.
async function clickDetailsViewToggle(page) {
  for (const frame of page.frames()) {
    const sel = await frame.evaluate((sels) => {
      const visible = (e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      for (const q of sels) {
        const btn = document.querySelector(q);
        if (!btn || !visible(btn)) continue;
        btn.scrollIntoView({ block: 'center', inline: 'nearest' });
        btn.click();
        return q;
      }
      return null;
    }, CONFIG.detailsViewToggleSelectors).catch(() => null);
    if (sel) return sel;
  }
  return null;
}

async function switchToDetailsMode(page) {
  if (await currentScreenView(page) === 'details') return true;
  console.log('  → Quick Entry: clicking title-bar Details');
  const sel = await clickDetailsViewToggle(page);
  if (!sel) {
    console.warn('  ! title-bar Details button not found');
    return false;
  }
  await page.waitForTimeout(CONFIG.postClickPauseMs);
  await waitForSettled(page);
  if (await waitForDetailsView(page)) return true;
  console.warn('  ! title-bar Details click did not switch the title');
  return false;
}

async function clickQuickEntryViewToggle(page) {
  for (const frame of page.frames()) {
    const sel = await frame.evaluate((sels) => {
      const visible = (e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      for (const q of sels) {
        const btn = document.querySelector(q);
        if (!btn || !visible(btn)) continue;
        btn.scrollIntoView({ block: 'center', inline: 'nearest' });
        btn.click();
        return q;
      }
      return null;
    }, CONFIG.quickEntryViewToggleSelectors).catch(() => null);
    if (sel) return sel;
  }
  return null;
}

async function returnToQuickEntry(page, base) {
  if (await currentScreenView(page) === 'quick-entry') return true;
  const sel = await clickQuickEntryViewToggle(page);
  if (sel) {
    await page.waitForTimeout(CONFIG.postClickPauseMs);
    await waitForSettled(page);
    if (await waitForQuickEntryView(page)) return true;
  }
  const navKey = base?.detailsOf;
  if (!navKey) return false;
  const navFrame = await findFrame(page, CONFIG.navSelector);
  if (!navFrame) return false;
  const items = await collectNavItems(navFrame);
  const item = items.find((it) => it.key === navKey);
  if (!item) return false;
  console.log(`  → re-open Quick Entry via "${navKey}"`);
  await robustClick(navFrame.locator(`[data-pcx-idx="${item.idx}"]`), `"${item.key}"`);
  await page.waitForTimeout(CONFIG.postClickPauseMs);
  await waitForSettled(page);
  return waitForQuickEntryView(page);
}

async function recordDetailsScreen(page, rec, onRecord) {
  if (await currentScreenView(page) === 'quick-entry') {
    console.warn(`  ! skipped dump of ${rec.key} (still Quick Entry)`);
    return 0;
  }
  const zeroReturnOpened = await expandZeroReturn(page);
  if (await currentScreenView(page) === 'quick-entry') {
    console.warn(`  ! skipped dump of ${rec.key} (Quick Entry after expand)`);
    return 0;
  }
  await waitForSettled(page);
  const contentFrame = await findFrame(page, CONFIG.contentSelector);
  const screen = contentFrame ? await extractScreen(contentFrame) : null;
  await captureAddonDetails(page, contentFrame, screen);
  const view = screen ? screenView(screen.title) : null;
  if (view === 'quick-entry') {
    console.warn(`  ! skipped dump of ${rec.key} (title is Quick Entry)`);
    return 0;
  }
  onRecord({
    ...rec,
    ...(zeroReturnOpened.length ? { zeroReturnOpened } : {}),
    ...(screen || { note: 'content container not found' }),
    view,
  });
  return 1;
}

// Tab list can mount after a chunk click; wait briefly so we don't skip it.
async function waitForDetailTabs(page) {
  const more = waitGate(page);
  for (;;) {
    const frame = await findFrame(page, CONFIG.contentSelector);
    const tabs = frame ? await detailTabs(frame).catch(() => []) : [];
    if (tabs.length || !(await more())) return { frame, tabs };
    await page.waitForTimeout(200);
  }
}

// After the current tabs/chunks are dumped, a zero-return link (e.g. "Back to
// Insurance Coverage") can switch the pane to another view that has its own
// tabs and chunks. Walk those under the link's label so keys don't collide.
async function followZeroReturnLinks(page, base, onRecord, seenNav, opts = {}) {
  let extra = 0;
  const entryKey = (t) => `${t.key}@${opts.tabIndex ?? 'root'}`;
  for (let n = 0; n < CONFIG.maxZeroReturnClicks; n++) {
    await waitIfPaused(page);
    if (await currentScreenView(page) === 'quick-entry') {
      return { extra, backToQuickEntry: true };
    }
    const links = (await zeroReturnLinksOnPage(page)).filter((t) => {
      if (!t.nav || seenNav.has(entryKey(t))) return false;
      if (opts.onlyZeroPrefix && !/zero-prefix-button/i.test(t.testid)) return false;
      return true;
    });
    if (!links.length) break;
    const link = links[0];
    seenNav.add(entryKey(link));
    const before = await screenShape(page);
    console.log(`  → zero-return link "${link.text}": clicking once, then waiting`);
    const ok = await clickZeroReturnLink(page, link);
    await page.waitForTimeout(CONFIG.postClickPauseMs);
    const view = await currentScreenView(page);
    if (view === 'quick-entry') {
      console.log(`  → header link "${link.text}" returned to Quick Entry (entry #${(opts.tabIndex ?? 0) + 1})`);
      return { extra, backToQuickEntry: true };
    }
    const revealed = ok ? await waitForZeroReturnReveal(page, before) : null;
    if (await currentScreenView(page) === 'quick-entry') {
      console.log(`  → header link "${link.text}" returned to Quick Entry (entry #${(opts.tabIndex ?? 0) + 1})`);
      return { extra, backToQuickEntry: true };
    }
    if (!revealed) {
      console.warn(`  ! zero-return link "${link.text}" did not reveal new fields`);
      continue;
    }
    await waitForSettled(page);
    if (opts.onlyZeroPrefix) {
      extra += await recordDetailsScreen(page, {
        key: `${base.key} > ${link.text} > Entry #${(opts.tabIndex ?? 0) + 1}`,
        path: [...base.path, link.text, `Entry #${(opts.tabIndex ?? 0) + 1}`],
        navLabel: base.navLabel,
        detailsOf: base.detailsOf,
        detailsGroup: base.key,
        detailsTab: opts.tabIndex ?? 0,
        detailsTabLabel: opts.tabState?.tabLabel,
        detailsTabName: opts.tabState?.tabName,
        chunk: link.text,
      }, onRecord);
      continue;
    }
    extra += await walkDetails(page, {
      ...base,
      key: `${base.key} > ${link.text}`,
      path: [...base.path, link.text],
    }, onRecord, seenNav, opts);
  }
  return { extra, backToQuickEntry: await currentScreenView(page) === 'quick-entry' };
}

function tabLabelKey(s) {
  return String(s ?? '').toLowerCase().replace(/(\.\.\.|…)$/g, '').replace(/\s+/g, ' ').trim();
}

// Person/payer tabs are entries, not chunk-bar sections (Business Information, …).
function dropEntryTabChunks(chunks, tabs) {
  const names = new Set((tabs ?? []).flatMap((t) => [tabLabelKey(t.label), tabLabelKey(t.name)].filter(Boolean)));
  if (!names.size) return chunks ?? [];
  return (chunks ?? []).filter((c) => !names.has(tabLabelKey(c.label)));
}

// For each entry tab, dump every chunk-bar section (including the ones in the
// "N more" menu) before moving to the next tab. After the last chunk of the last
// tab, follow the .pro-input-zero-return link. Keys stay
// "{nav} > Details > {chunk} > Entry #n" so extract still merges by entry.
async function walkDetails(page, base, onRecord, seenNav = new Set(), opts = {}) {
  let qeRows = [...(opts.qeRows ?? [])];
  if (await currentScreenView(page) === 'quick-entry') {
    if (!qeRows.length) qeRows = await listQuickEntryRows(page);
    const first = qeRows[opts.startRow ?? 0];
    const opened = first
      ? await openQuickEntryRowByIndex(page, first.row)
      : await switchToDetailsMode(page);
    if (!opened) {
      console.log('  ! Details walk skipped (could not leave Quick Entry)');
      return 0;
    }
  }
  const { chunks } = await findChunkBar(page);
  const chunkDebug = chunks.length ? null : (await chunkBarDebug(page)).filter((b) => b.visible);
  let attachedChunkDebug = false;
  await expandZeroReturn(page);
  if (await currentScreenView(page) === 'quick-entry') {
    if (!qeRows.length) qeRows = await listQuickEntryRows(page);
    const opened = await openQuickEntryRowByIndex(page, qeRows[opts.startRow ?? 0]?.row ?? 0);
    if (!opened) {
      console.log('  ! Details walk aborted (expand returned to Quick Entry)');
      return 0;
    }
  }
  const { tabs: rawTabs } = await waitForDetailTabs(page);
  const initialTabs = rawTabs.filter((t) => !/^add$/i.test(String(t.label ?? '').trim()));
  const tabCount = Math.max(initialTabs.length, qeRows.length, 1);
  console.log(`  → Details walk: ${tabCount} entr${tabCount === 1 ? 'y' : 'ies'} (${initialTabs.length} tab(s), ${qeRows.length} Quick Entry row(s))`);

  let dumped = 0;
  let maxControls = 0;
  const walkedSigs = new Set();
  const openedToggles = new Set();
  for (let i = opts.startRow ?? 0; i < tabCount; i++) {
    await waitIfPaused(page);
    if (!(await ensureEntry(i))) continue;
    if (await tabLooksUnloaded()) await refreshTab(i);
    const tabState = await tabStateFor(i, initialTabs.length);
    const { count, backToQuickEntry } = await walkChunksOnTab(i, tabState);
    dumped += count;
    if (backToQuickEntry) continue;
    if (await currentScreenView(page) !== 'quick-entry') await returnToFirstChunk();
  }
  if (await currentScreenView(page) === 'details') {
    dumped += await followZeroReturnPanes(Math.max(0, tabCount - 1));
  }
  return dumped;

  async function ensureEntry(i) {
    if (await currentScreenView(page) === 'quick-entry') {
      if (!qeRows.length) qeRows = await listQuickEntryRows(page);
      const rowNum = qeRows[i]?.row ?? i;
      return openQuickEntryRowByIndex(page, rowNum);
    }
    const needQeRow = qeRows.length > 1 && i < qeRows.length && (initialTabs.length <= 1 || i >= initialTabs.length);
    if (needQeRow && i > 0) {
      console.log(`  → reopen Quick Entry for row ${i + 1}`);
      if (await returnToQuickEntry(page, base)) {
        return openQuickEntryRowByIndex(page, qeRows[i]?.row ?? i);
      }
    }
    if (!initialTabs.length) return true;
    const tabState = await activateTab(i, initialTabs.length);
    if (await currentScreenView(page) === 'quick-entry') {
      if (!qeRows.length) qeRows = await listQuickEntryRows(page);
      return openQuickEntryRowByIndex(page, qeRows[i]?.row ?? i);
    }
    return !tabState.missing;
  }

  async function tabStateFor(i, hasTabs) {
    if (await currentScreenView(page) === 'quick-entry') {
      return { changed: true, settled: true, tabLabel: qeRows[i] ? `row ${qeRows[i].row + 1}` : null, tabName: null, missing: false };
    }
    const frame = await findFrame(page, CONFIG.contentSelector);
    const tabs = (frame ? await detailTabs(frame).catch(() => []) : []).filter((t) => !/^add$/i.test(String(t.label ?? '').trim()));
    const tab = tabs[i];
    return {
      changed: true,
      settled: true,
      tabLabel: tab?.label ?? (qeRows[i] ? `row ${qeRows[i].row + 1}` : null),
      tabName: tab?.name ?? null,
      missing: false,
    };
  }

  async function activateTab(i, hasTabs) {
    let changed = false;
    let settled = true;
    let tabLabel = null;
    let tabName = null;
    if (!hasTabs) return { changed, settled, tabLabel, tabName, missing: false };
    const frame = await findFrame(page, CONFIG.contentSelector);
    const tabs = (frame ? await detailTabs(frame) : []).filter((t) => !/^add$/i.test(String(t.label ?? '').trim()));
    const tab = tabs[i];
    if (!tab) {
      onRecord({
        key: `${base.key} > Entry #${i + 1}`,
        detailsGroup: base.key,
        detailsTab: i,
        error: `entry tab #${i + 1} not found`,
      });
      return { missing: true };
    }
    tabLabel = tab.label;
    tabName = tab.name;
    const alreadyActive = !!tab.active;
    const prevSig = alreadyActive ? null : await contentSignature(frame);
    if (!alreadyActive) ({ changed, settled } = await clickAndSettle(page, frame.locator(`[data-pcx-tab="${tab.idx}"]`)));
    await waitForTabReady(page, tab, prevSig, alreadyActive);
    return { changed, settled, tabLabel, tabName, missing: false };
  }

  async function waitForTabReady(page, tab, prevSig, alreadyActive) {
    const more = waitGate(page);
    const short = String(tab.label || '').replace(/\.\.\.\s*$/, '').trim();
    for (;;) {
      if (await currentScreenView(page) === 'quick-entry') return false;
      const frame = await findFrame(page, CONFIG.contentSelector);
      const title = await detailsHeading(page);
      const tabs = frame ? await detailTabs(frame).catch(() => []) : [];
      const active = tabs.find((t) => t.active);
      const sig = await contentSignature(frame);
      const tabOk = !tab.label
        || (active && (active.idx === tab.idx || active.label === tab.label))
        || (short && title.includes(short));
      if (tabOk && (alreadyActive || !prevSig || sig !== prevSig)) {
        await waitForSettled(page);
        return true;
      }
      if (!(await more())) break;
      await page.waitForTimeout(200);
    }
    await waitForSettled(page);
    return false;
  }

  async function listChunks(emptyBarMs = 3000) {
    const found = await findChunkBar(page, emptyBarMs);
    return { ...found, chunks: dropEntryTabChunks(found.chunks, initialTabs) };
  }

  // Bar chunks in order, then the ones behind its "N more" menu.
  async function plannedChunks() {
    const { frame, chunks: now } = await listChunks(5000);
    const labels = now.filter((c) => !c.overflow).map((c) => c.label);
    const overflow = now.find((c) => c.overflow);
    if (overflow && frame) {
      for (const label of await overflowChunkLabels(page, frame, overflow)) {
        if (!labels.includes(label)) labels.push(label);
      }
    }
    return labels;
  }

  async function ensureTabActive(i) {
    if (!initialTabs.length) return;
    const frame = await findFrame(page, CONFIG.contentSelector);
    const tabs = (frame ? await detailTabs(frame).catch(() => []) : []).filter((t) => !/^add$/i.test(String(t.label ?? '').trim()));
    if (tabs[i] && !tabs[i].active && tabs.some((t) => t.active)) await activateTab(i, initialTabs.length);
  }

  // PC sometimes doesn't load a tab's chunks/fields on the first click: empty chunk bar, no inputs, or
  // far fewer inputs than an earlier entry of this section.
  async function tabLooksUnloaded() {
    if (await currentScreenView(page) !== 'details') return false;
    const frame = await findFrame(page, CONFIG.contentSelector);
    const controls = frame ? await visibleControlCount(frame) : 0;
    const unloaded = controls === 0 || (maxControls > 0 && controls < maxControls / 2) || await emptyChunkBarShowing(page);
    maxControls = Math.max(maxControls, controls);
    return unloaded;
  }

  // Refresh the current entry tab: previous tab (else next) and back; a single-entry section goes to a
  // sibling sidebar item and back. Never for a level-0 nav section (General, …).
  async function refreshTab(i) {
    if (opts.navLevel === 0) return;
    const others = initialTabs.length;
    if (others > 1) {
      const other = i > 0 ? i - 1 : i + 1;
      console.log(`    ↻ refresh Entry #${i + 1}: tab #${other + 1} and back`);
      await activateTab(other, others);
      await activateTab(i, others);
    } else if (opts.navItem) {
      if (!(await reloadNavSection(page, opts.navFrame, opts.navItem))) return;
      if (await currentScreenView(page) === 'quick-entry') await ensureEntry(i);
    }
    maxControls = Math.max(maxControls, await (async () => {
      const frame = await findFrame(page, CONFIG.contentSelector);
      return frame ? visibleControlCount(frame) : 0;
    })());
  }

  // A chunk in the bar is clicked directly; one hidden in the "N more" menu through that menu.
  async function activateChunk(label, planned) {
    const { frame, chunks: now } = await listChunks();
    for (const c of now) {
      if (!c.overflow && !planned.includes(c.label)) planned.push(c.label);
    }
    if (!frame) return false;
    const current = now.find((c) => c.label === label && !c.overflow);
    if (current) {
      if (!current.active) await clickAndSettle(page, frame.locator(`[data-pcx-chunk="${current.idx}"]`));
      return true;
    }
    const overflow = now.find((c) => c.overflow);
    return overflow ? clickOverflowChunk(page, frame, overflow, label) : false;
  }

  async function returnToFirstChunk() {
    const { chunks: now } = await listChunks();
    const first = now[0];
    if (!first || first.active || first.overflow) return;
    await activateChunk(first.label, [first.label]);
  }

  // Every chunk of this entry tab, in bar order, before the walk moves to the next tab.
  // `pane` names a view reached through the zero-return link (keys stay apart from the tab's own chunks).
  async function walkChunksOnTab(tabIndex, tabState, pane = null) {
    const planned = await plannedChunks();
    if (!planned.length) planned.push(null);
    console.log(`    Entry #${tabIndex + 1}${tabState.tabLabel ? ` (${tabState.tabLabel})` : ''}${pane ? ` [${pane}]` : ''}: ${planned.filter(Boolean).length || 1} chunk(s)${planned[0] ? ` — ${planned.join(', ')}` : ''}`);
    let count = 0;
    for (let ci = 0; ci < planned.length; ci++) {
      await waitIfPaused(page);
      if (await currentScreenView(page) === 'quick-entry') return { count, backToQuickEntry: true };
      if (ci > 0) await ensureTabActive(tabIndex);
      const chunkLabel = planned[ci];
      const recLabel = pane ? [pane, chunkLabel].filter(Boolean).join(' / ') : chunkLabel;
      if (chunkLabel !== null && !(await activateChunk(chunkLabel, planned))) {
        if (await currentScreenView(page) === 'quick-entry') return { count, backToQuickEntry: true };
        onRecord({
          key: `${base.key} > ${recLabel} > Entry #${tabIndex + 1}`,
          detailsGroup: base.key,
          detailsTab: tabIndex,
          chunk: recLabel,
          error: `chunk "${chunkLabel}" not found`,
        });
        continue;
      }
      const { dumped, backToQuickEntry } = await dumpChunk(recLabel, tabIndex, tabState);
      count += dumped;
      walkedSigs.add(await contentSignature(await findFrame(page, CONFIG.contentSelector)));
      if (backToQuickEntry) return { count, backToQuickEntry: true };
    }
    return { count, backToQuickEntry: await currentScreenView(page) === 'quick-entry' };
  }

  // After the last chunk of the last tab: the link button in .pro-input-zero-return switches the pane
  // to another view ("Cur. Yr NOL / Misc.", "Back to Loss"); walk that view's chunks too. Stops when
  // there is no unfollowed link or the link leads back to a view already dumped.
  async function followZeroReturnPanes(tabIndex) {
    let count = 0;
    for (let n = 0; n < CONFIG.maxZeroReturnClicks; n++) {
      await waitIfPaused(page);
      if (await currentScreenView(page) !== 'details') break;
      const link = (await zeroReturnLinksOnPage(page))
        .find((t) => t.inZeroWrap && !openedToggles.has(t.key) && !seenNav.has(`${t.key}@${tabIndex}`));
      if (!link) break;
      seenNav.add(`${link.key}@${tabIndex}`);
      const before = await contentSignature(await findFrame(page, CONFIG.contentSelector));
      console.log(`  → .pro-input-zero-return link "${link.text}"`);
      if (!(await clickZeroReturnLink(page, link))) continue;
      await page.waitForTimeout(CONFIG.postClickPauseMs);
      const changed = await waitForContentChange(page, before);
      if (await currentScreenView(page) !== 'details') break;
      if (!changed) {
        console.warn(`  ! zero-return link "${link.text}" did not change the pane`);
        continue;
      }
      await waitForSettled(page);
      if (walkedSigs.has(await contentSignature(await findFrame(page, CONFIG.contentSelector)))) {
        console.log(`    "${link.text}" returned to a view already dumped`);
        break;
      }
      const tabState = await tabStateFor(tabIndex, initialTabs.length);
      const { count: dumped } = await walkChunksOnTab(tabIndex, tabState, link.text);
      count += dumped;
    }
    return count;
  }

  async function dumpChunk(chunkLabel, tabIndex, tabState) {
    const key = `${base.key} > ${chunkLabel ?? 'Details'} > Entry #${tabIndex + 1}`;
    try {
      const rec = {
        key,
        path: [...base.path, chunkLabel ?? 'Details', `Entry #${tabIndex + 1}`],
        navLabel: base.navLabel,
        detailsOf: base.detailsOf,
        detailsGroup: base.key,
        detailsTab: tabIndex,
        detailsTabLabel: tabState.tabLabel,
        detailsTabName: tabState.tabName,
        chunk: chunkLabel,
        contentChanged: tabState.changed,
        settled: tabState.settled,
      };
      const dumped = await recordDetailsScreen(page, rec, (record) => {
        for (const k of record.zeroReturnOpened ?? []) openedToggles.add(k);
        if (!attachedChunkDebug && chunkDebug?.length) {
          record.chunkBarDebug = chunkDebug;
          attachedChunkDebug = true;
        }
        onRecord(record);
      });
      if (!dumped) {
        return { dumped: 0, backToQuickEntry: await currentScreenView(page) === 'quick-entry' };
      }
      return { dumped, backToQuickEntry: false };
    } catch (err) {
      if (err instanceof ScrapeStopped) throw err;
      onRecord({
        key,
        path: [...base.path, chunkLabel ?? 'Details', `Entry #${tabIndex + 1}`],
        detailsGroup: base.key,
        detailsTab: tabIndex,
        detailsTabLabel: tabState.tabLabel,
        detailsTabName: tabState.tabName,
        chunk: chunkLabel,
        error: String(err.message || err).split('\n')[0],
      });
      return { dumped: 0, backToQuickEntry: await currentScreenView(page) === 'quick-entry' };
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function inspectReturn(page, navFrame, outPath) {
  const dir = path.dirname(outPath);
  const s = stamp();
  fs.writeFileSync(path.join(dir, `inspect_leftnav_${s}.html`),
    await navFrame.$eval(CONFIG.navSelector, (e) => e.outerHTML));
  const contentFrame = await findFrame(page, CONFIG.contentSelector);
  if (contentFrame) {
    fs.writeFileSync(path.join(dir, `inspect_content_${s}.html`),
      await contentFrame.$eval(CONFIG.contentSelector, (e) => e.outerHTML));
  } else {
    console.warn(`Content container ${CONFIG.contentSelector} not found.`);
  }
  const items = await collectNavItems(navFrame);
  fs.writeFileSync(path.join(dir, `inspect_navitems_${s}.json`), JSON.stringify(items, null, 2));
  console.log(`Saved inspection files to ${dir} (${items.length} visible nav items detected).`);
}

// ---------------------------------------------------------------------------
// Check return: ProConnect's own federal summary, compared against FTUSA's
// Federal Tax Summary (scripts/compare-pc-federal.mjs). The page isn't in the
// content pane, so every frame's text and tables are kept as-is.
// ---------------------------------------------------------------------------
const CHECK_RETURN_TAB = 'button[data-automation-id="SECTION_CHECK_RETURN"]';

async function pageSnapshot(page) {
  const frames = [];
  for (const frame of page.frames()) {
    try {
      frames.push(await frame.evaluate(() => {
        const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
        return {
          url: location.href,
          rawText: document.body?.innerText ?? '',
          tables: Array.from(document.querySelectorAll('table')).map((t) => ({
            caption: clean(t.caption?.innerText || t.getAttribute('aria-label') || ''),
            rows: Array.from(t.rows).map((r) => Array.from(r.cells).map((c) => clean(c.innerText))),
          })),
        };
      }));
    } catch { /* frame detached */ }
  }
  return frames.filter((f) => f.rawText.trim() || f.tables.length);
}

// Waits until the text of every frame stops changing (the summary loads after the tab click).
async function waitForPageStable(page, timeoutMs = 5000, stableMs = 1500) {
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  const deadline = Date.now() + timeoutMs;
  let last = null;
  let since = Date.now();
  while (Date.now() < deadline) {
    const sig = (await pageSnapshot(page)).map((f) => f.rawText.length + ':' + f.tables.length).join('|');
    if (sig !== last) { last = sig; since = Date.now(); }
    else if (Date.now() - since >= stableMs) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

// Check return opens on the federal summary, but its table renders well after the page shell.
const SUMMARY_LINE = /total income|adjusted gross income|taxable income/i;

async function waitForSummary(page, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await pageSnapshot(page)).some((f) => SUMMARY_LINE.test(f.rawText))) return true;
    await page.waitForTimeout(500);
  }
  return false;
}

const INPUT_RETURN_TAB = 'button[data-automation-id="SECTION_INPUT_RETURN"]';

// Check return's left panel: only the items under "Tax summary" are dumped (Federal Income Tax
// Summary, then one per state). Tags them data-pcx-sum and returns their labels.
async function taxSummaryItems(page) {
  for (const frame of page.frames()) {
    const labels = await frame.evaluate(() => {
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      document.querySelectorAll('[data-pcx-sum]').forEach((e) => e.removeAttribute('data-pcx-sum'));
      const heading = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6, div, span, p, li, button'))
        .find((e) => /^tax summary$/i.test(clean(e.innerText || e.textContent)) && e.children.length <= 2);
      let items = [];
      for (let a = heading; a && !items.length; a = a.parentElement) {
        items = Array.from(a.querySelectorAll('.sidenav-series-item, .sidenav-series button'));
      }
      if (!items.length) items = Array.from(document.querySelectorAll('.sidenav-series .sidenav-series-item'));
      return items.map((e, i) => { e.setAttribute('data-pcx-sum', String(i)); return clean(e.innerText || e.textContent); });
    }).catch(() => []);
    if (labels.length) return { frame, labels };
  }
  return { frame: null, labels: [] };
}

// Dumps every Tax summary item. With clickTab, opens Check return first (it lands on the federal summary).
async function dumpTaxSummaries(page, { clickTab = true } = {}) {
  if (clickTab) {
    const tabFrame = await findFrame(page, CHECK_RETURN_TAB);
    if (!tabFrame) return { error: 'Check return tab not found' };
    await robustClick(tabFrame.locator(CHECK_RETURN_TAB).first(), 'Check return');
  }
  await waitForSummary(page);
  await waitForPageStable(page);
  const { frame, labels } = await taxSummaryItems(page);
  const record = { capturedAt: new Date().toISOString(), url: page.url(), taxSummaryItems: labels, stateSummaries: [] };
  if (!labels.length) {
    record.federalSummaryLink = '(page showing; no Tax summary list found)';
    record.federalSummary = await pageSnapshot(page);
    console.warn('  ! Check return: no "Tax summary" items found — kept the page showing');
    return record;
  }
  for (let i = 0; i < labels.length; i++) {
    const item = frame.locator(`[data-pcx-sum="${i}"]`);
    const active = await item.evaluate((e) => /\bactive\b/.test(e.className) || e.getAttribute('aria-current') != null).catch(() => false);
    if (!active) {
      const before = (await pageSnapshot(page)).map((f) => f.rawText).join('\n');
      await robustClick(item, `"${labels[i]}"`);
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline && (await pageSnapshot(page)).map((f) => f.rawText).join('\n') === before) await page.waitForTimeout(500);
      await waitForPageStable(page);
    }
    const frames = await pageSnapshot(page);
    if (/federal/i.test(labels[i]) && !record.federalSummary) {
      record.federalSummaryLink = labels[i];
      record.federalSummary = frames;
    } else {
      record.stateSummaries.push({ label: labels[i], frames });
    }
    console.log(`Check return: captured "${labels[i]}" (${frames.reduce((n, f) => n + f.tables.length, 0)} tables)`);
    await taxSummaryItems(page); // re-tag: the panel re-renders after a click
  }
  return record;
}

const dumpCheckReturn = (page) => dumpTaxSummaries(page, { clickTab: true });

// Puts the return on Input return (the scrape walks its left nav). No-op when the tab isn't there.
async function openInputReturn(page) {
  const frame = await findFrame(page, INPUT_RETURN_TAB);
  if (!frame) return;
  const tab = frame.locator(INPUT_RETURN_TAB).first();
  const current = await tab.evaluate((e) => /\bactive\b/.test(e.className) || e.getAttribute('aria-current') != null || e.getAttribute('aria-selected') === 'true').catch(() => false);
  if (current) return;
  await robustClick(tab, 'Input return');
  await waitForSettled(page);
}

// Items that belong to `section` after it has been expanded. Children often
// appear as new siblings (path stays ["MA Schedule HC"]), so "newly visible
// after expand" counts, as does a path that names the group.
function underSection(item, section, items, beforeKeys) {
  if (!item || !section || item.key === section.key) return false;
  if ((item.path ?? []).some((p) => normSection(p) === normSection(section.label))) return true;
  if (beforeKeys && !beforeKeys.has(item.key) && !isNavSection(item)) return true;
  const start = items.findIndex((it) => it.key === section.key);
  if (start < 0) return false;
  const end = items.findIndex((it, i) => i > start && isNavSection(it) && it.key !== section.key);
  const at = items.findIndex((it) => it.key === item.key);
  return at > start && (end < 0 || at < end);
}

function upsertScreen(result, r, save) {
  const i = result.screens.findIndex((s) => s.key === r.key);
  if (i >= 0) result.screens[i] = r;
  else result.screens.push(r);
  console.log(`[${result.screens.length}] ${r.key}  (${r.fields ? r.fields.length + ' fields' : r.error || r.note})`);
  if (save) save();
  return r;
}

// Click one left-nav item, dump it, and walk its Details tabs/chunks.
async function visitNavItem(page, item, navFrame, { walkedSections, onRecord }) {
  const before = await contentSignature(await findFrame(page, CONFIG.contentSelector));
  const loc = navFrame.locator(`[data-pcx-idx="${item.idx}"]`);
  await loc.scrollIntoViewIfNeeded({ timeout: 5000 });
  await robustClick(loc, `"${item.key}"`);
  await page.waitForTimeout(CONFIG.postClickPauseMs);

  const changed = await waitForContentChange(page, before);
  const settled = await waitForSettled(page);
  const record = { key: item.key, path: item.path, navLabel: item.label, contentChanged: changed, settled };

  let frame = null;
  if (changed || item.expanded === null) {
    if (await currentScreenView(page) !== 'quick-entry') {
      const zeroReturnOpened = await expandZeroReturn(page);
      if (zeroReturnOpened.length) record.zeroReturnOpened = zeroReturnOpened;
    }
    frame = await findFrame(page, CONFIG.contentSelector);
    const screen = frame ? await extractScreen(frame) : null;
    await captureAddonDetails(page, frame, screen);
    if (screen) Object.assign(record, screen, { view: screenView(screen.title) });
    else record.note = 'content container not found after click';
  } else {
    record.note = 'content did not change; likely a group toggle';
  }
  onRecord(record);

  // A leaf nav item (expanded === null) is a real screen even when it was already showing
  // (contentChanged false), so it still gets its tabs, chunks and links walked.
  const fresh = frame && (changed || item.expanded === null);
  const walkBase = { key: `${item.key} > Details`, path: [...item.path, 'Details'], navLabel: item.label };
  const seenNav = new Set();
  let viewNow = await currentScreenView(page) ?? record.view;
  let qeRows = [];
  if (viewNow === 'quick-entry') {
    const gridKey = `grid:${record.title || item.key}`;
    if (!walkedSections.has(gridKey)) walkedSections.add(gridKey);
    walkBase.detailsOf = item.key;
    qeRows = await listQuickEntryRows(page);
    viewNow = (await switchToDetailsMode(page)) ? 'details' : viewNow;
  }
  const onDetails = viewNow === 'details' || (fresh && record.view === 'details');
  // Plain input screens can have a chunk bar too (Itemized Deductions: Medical / Taxes / Interest / …).
  const chunkScreen = !onDetails && fresh && viewNow !== 'quick-entry'
    && (await findChunkBar(page)).chunks.length > 0;
  let walkedDetails = false;
  if (onDetails || chunkScreen) {
    const detailsFrame = await findFrame(page, CONFIG.contentSelector);
    const title = detailsFrame ? (await extractScreen(detailsFrame))?.title : '';
    const sectionKey = (await detailsSectionKey(page, title, item.label))
      ?? (walkBase.detailsOf ? `from-grid:${walkBase.detailsOf}` : null)
      ?? (qeRows.length ? `from-grid-rows:${item.key}` : null);
    if (sectionKey && !walkedSections.has(sectionKey)) {
      walkedSections.add(sectionKey);
      walkedDetails = true;
      const n = await walkDetails(page, walkBase, onRecord, seenNav, { qeRows, startRow: 0, navItem: item, navFrame, navLevel: item.level });
      if (n > 0 && record.view !== 'quick-entry') record.supersededBy = walkBase.key;
    } else if (sectionKey) {
      record.supersededBy = 'Details section already walked from another nav item';
    }
  }
  if (!walkedDetails && (changed || item.expanded === null) && await currentScreenView(page) === 'details') {
    await followZeroReturnLinks(page, walkBase, onRecord, seenNav, { onlyZeroPrefix: true });
  }

  // A group must end expanded so its children get walked, whether the click collapsed it or
  // only opened its landing page (General → Client Information) while it stayed collapsed.
  if (item.expanded !== null) {
    const after = (await collectNavItems(navFrame)).find((it) => it.key === item.key);
    if (after && after.expanded === 'false') {
      await robustClick(navFrame.locator(`[data-pcx-idx="${after.idx}"]`), `"${after.key}"`);
      await waitForSettled(page);
    }
  }
  return record;
}

function findSectionChild(items, section, _beforeKeys, name) {
  const start = items.findIndex((it) => it.key === section.key);
  const after = start < 0 ? items : items.slice(start + 1);
  const want = normSection(name);
  return after.find((it) => normSection(it.label) === want || normSection(it.key) === want)
    || after.find((it) => matchesNavLabel(it, name))
    || null;
}

async function scrollNavToEnd(navFrame) {
  await navFrame.evaluate((sel) => {
    const nav = document.querySelector(sel);
    if (!nav) return;
    let el = nav;
    while (el && el !== document.documentElement) {
      const s = getComputedStyle(el);
      if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 8) {
        el.scrollTop = el.scrollHeight;
        return;
      }
      el = el.parentElement;
    }
  }, CONFIG.navSelector).catch(() => {});
}

// Expand a sidebar group (e.g. State & Local) and walk every item under it.
// `from` skips earlier siblings and starts at that left-nav label (inclusive).
async function walkNavSection(page, context, sectionName, { onRecord, errors, from } = {}) {
  await openInputReturn(page);
  let navFrame = await findFrame(page, CONFIG.navSelector);
  if (!navFrame) throw new Error('left nav not found');

  let items = await collectNavItems(navFrame);
  const beforeKeys = new Set(items.map((it) => it.key));
  let section = items.find((it) => matchesSection(it, sectionName));
  if (!section) {
    console.warn(`  ! sidebar section "${sectionName}" not found`);
    return { visited: 0 };
  }

  const startAt = (from || '').trim() || null;
  console.log(`  → walking sidebar section "${section.label}"${startAt ? ` from "${startAt}"` : ''}`);
  const visited = new Set();
  const walkedSections = new Set();
  visited.add(section.key);
  if (startAt) {
    if (section.expanded === 'false') {
      await robustClick(navFrame.locator(`[data-pcx-idx="${section.idx}"]`), `"${section.key}"`);
      await waitForSettled(page);
    }
    navFrame = (await findFrame(page, CONFIG.navSelector)) || navFrame;
    await scrollNavToEnd(navFrame);
    items = await collectNavItems(navFrame);
    section = items.find((it) => matchesSection(it, sectionName)) ?? section;
    const start = findSectionChild(items, section, beforeKeys, startAt);
    if (!start) {
      const after = items.slice(items.findIndex((it) => it.key === section.key) + 1)
        .filter((it) => !isNavSection(it))
        .map((it) => it.label);
      console.warn(`  ! --from "${startAt}" not found under "${section.label}"`);
      if (after.length) console.warn(`    visible children: ${after.join(', ')}`);
      return { visited: 0 };
    }
    for (const it of items) {
      if (it.key === start.key) break;
      if (underSection(it, section, items, beforeKeys)) visited.add(it.key);
    }
    console.log(`  → starting at "${start.label}"`);
  } else {
    try {
      await visitNavItem(page, section, navFrame, { walkedSections, onRecord });
    } catch (err) {
      if (err instanceof ScrapeStopped) throw err;
      errors.push({ key: section.key, message: String(err.message || err).split('\n')[0] });
      console.warn(`  ! ${section.key}: ${String(err.message || err).split('\n')[0]}`);
    }
  }

  for (let n = 0; n < CONFIG.maxItems; n++) {
    await waitIfPaused(page);
    navFrame = (await findFrame(page, CONFIG.navSelector)) || navFrame;
    items = await collectNavItems(navFrame);
    section = items.find((it) => matchesSection(it, sectionName)) ?? section;
    if (section.expanded === 'false') {
      await robustClick(navFrame.locator(`[data-pcx-idx="${section.idx}"]`), `"${section.key}"`);
      await waitForSettled(page);
      continue;
    }
    const item = items.find((it) => !visited.has(it.key) && underSection(it, section, items, beforeKeys));
    if (!item) break;
    visited.add(item.key);
    try {
      await visitNavItem(page, item, navFrame, { walkedSections, onRecord });
    } catch (err) {
      if (err instanceof ScrapeStopped) throw err;
      errors.push({ key: item.key, message: String(err.message || err).split('\n')[0] });
      console.warn(`  ! ${item.key}: ${String(err.message || err).split('\n')[0]}`);
    }
    await saveSession(context, page);
    await page.waitForTimeout(CONFIG.delayBetweenScreensMs);
  }
  return { visited: visited.size };
}

// Scrapes the return open in `page` into outPath. `run.save` is exposed so a
// Ctrl-C mid-scrape can still write what was collected.
async function scrapeReturn(page, context, navFrame, outPath, run, aprilId) {
  const existing = SECTION_ARG && fs.existsSync(outPath)
    ? (() => { try { return JSON.parse(fs.readFileSync(outPath, 'utf8')); } catch { return null; } })()
    : null;
  const result = existing?.screens
    ? existing
    : {
      meta: {
        source: 'Intuit ProConnect',
        scriptVersion: '0.7.0',
        extractedAt: new Date().toISOString(),
        pageTitle: await page.title(),
        url: page.url(),
        ...(aprilId ? { aprilId } : {}),
      },
      screens: [],
      errors: [],
    };
  result.meta ??= {};
  result.screens ??= [];
  result.errors ??= [];
  if (aprilId) result.meta.aprilId = aprilId;
  if (SECTION_ARG) result.meta.section = SECTION_ARG;
  const save = () => fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
  run.save = () => {
    result.meta.interruptedAt = new Date().toISOString();
    save();
  };
  const onRecord = (r) => upsertScreen(result, r, save);

  await openInputReturn(page);
  navFrame = (await findFrame(page, CONFIG.navSelector)) || navFrame;
  let visited = 0;
  if (SECTION_ARG) {
    const walked = await walkNavSection(page, context, SECTION_ARG, { onRecord, errors: result.errors, from: FROM_ARG });
    visited = walked.visited;
  } else {
    const seen = new Set();
    const walkedSections = new Set();
    const expandTried = new Set();
    for (let n = 0; n < CONFIG.maxItems; n++) {
      await waitIfPaused(page);
      navFrame = (await findFrame(page, CONFIG.navSelector)) || navFrame;
      const items = await collectNavItems(navFrame);
      const item = items.find((it) => !seen.has(it.key));
      if (!item) {
        // Groups still collapsed hide their children (General > Dependents); open each once and keep walking.
        const collapsed = items.find((it) => it.expanded === 'false' && !expandTried.has(it.key));
        if (!collapsed) break;
        expandTried.add(collapsed.key);
        console.log(`  → expanding collapsed "${collapsed.key}"`);
        await robustClick(navFrame.locator(`[data-pcx-idx="${collapsed.idx}"]`), `"${collapsed.key}"`).catch(() => {});
        await waitForSettled(page);
        continue;
      }
      seen.add(item.key);
      try {
        await visitNavItem(page, item, navFrame, { walkedSections, onRecord });
      } catch (err) {
        if (err instanceof ScrapeStopped) throw err;
        result.errors.push({ key: item.key, message: String(err.message || err).split('\n')[0] });
        console.warn(`  ! ${item.key}: ${String(err.message || err).split('\n')[0]}`);
      }
      save();
      await saveSession(context, page);
      await page.waitForTimeout(CONFIG.delayBetweenScreensMs);
    }
    visited = seen.size;
  }

  if (!SECTION_ARG) {
    try {
      result.checkReturn = await dumpCheckReturn(page);
    } catch (err) {
      result.checkReturn = { error: String(err.message || err).split('\n')[0] };
      console.warn(`  ! Check return: ${result.checkReturn.error}`);
    }
  }
  result.meta.finishedAt = new Date().toISOString();
  result.meta.navItemsVisited = visited;
  result.meta.updatedAt = new Date().toISOString();
  run.save = null;
  save();
  console.log(`\nDone: ${result.screens.length} screens, ${result.errors.length} errors -> ${outPath}`);
}

// ---------------------------------------------------------------------------
// Manual mode: you navigate, Enter dumps the screen showing
// ---------------------------------------------------------------------------

// Runs in every frame. Remembers the left-nav item last clicked so a manual
// dump can be keyed by it; the element and its text are both kept because the
// nav re-renders on navigation and can detach the element.
function navClickHook(cfg) {
  if (window.__pcxNavHooked) return;
  window.__pcxNavHooked = true;
  document.addEventListener('click', (e) => {
    const target = e.target.nodeType === 1 ? e.target : e.target.parentElement;
    const nav = target?.closest(cfg.navSelector);
    const item = nav && target.closest(cfg.navItemSelector);
    if (!item || !nav.contains(item)) return;
    window.__pcxLastNav = item;
    window.__pcxLastNavText = (item.innerText || item.textContent || '').replace(/\s+/g, ' ').trim();
  }, true);
}

// The nav item the showing screen belongs to: the one last clicked, else the
// one ProConnect marks active. null when neither can be found.
async function currentNavItem(navFrame) {
  const items = await collectNavItems(navFrame);
  const idx = await navFrame.evaluate(() => {
    const tagged = Array.from(document.querySelectorAll('[data-pcx-idx]'));
    const last = window.__pcxLastNav;
    if (last?.isConnected) {
      const hit = last.closest('[data-pcx-idx]') || last.querySelector('[data-pcx-idx]');
      if (hit) return Number(hit.dataset.pcxIdx);
    }
    const marked = (e) => e && (e.getAttribute('aria-current') === 'page' || e.getAttribute('aria-current') === 'true' ||
      e.getAttribute('aria-selected') === 'true' || /(^|[\s_-])(active|selected|current)([\s_-]|$)/i.test(String(e.className || '')));
    const active = tagged.filter((e) => marked(e) || marked(e.parentElement));
    if (active.length) return Number(active[active.length - 1].dataset.pcxIdx);
    const text = window.__pcxLastNavText;
    const byText = text && tagged.find((e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim() === text);
    return byText ? Number(byText.dataset.pcxIdx) : null;
  });
  return items.find((it) => it.idx === idx) ?? null;
}

// Same key/path shape as scrapeReturn and walkDetails, so the normalizer and
// dictionary builder can't tell a manual record from a scraped one.
async function manualRecord(page, item) {
  const frame = await findFrame(page, CONFIG.contentSelector);
  const screen = frame ? await extractScreen(frame) : null;
  if (!screen) return null;
  await captureAddonDetails(page, frame, screen);
  const view = screenView(screen.title);
  const tabs = await detailTabs(frame);
  const { chunks } = await findChunkBar(page, 1500);
  if (view === 'quick-entry' || (view !== 'details' && !tabs.length && !chunks.length)) {
    return { key: item.key, path: item.path, navLabel: item.label, manual: true, ...screen, view };
  }
  const chunk = chunks.find((c) => c.active)?.label ?? null;
  const tabIdx = Math.max(0, tabs.findIndex((t) => t.active));
  const tab = tabs[tabIdx];
  const base = `${item.key} > Details`;
  return {
    key: `${base} > ${chunk ?? 'Details'} > Entry #${tabIdx + 1}`,
    path: [...item.path, 'Details', chunk ?? 'Details', `Entry #${tabIdx + 1}`],
    navLabel: item.label,
    detailsGroup: base,
    detailsTab: tabIdx,
    detailsTabLabel: tab?.label ?? null,
    detailsTabName: tab?.name ?? null,
    chunk,
    manual: true,
    ...screen,
    view,
  };
}

// An existing --out file is added to: a screen dumped again replaces its
// earlier record (same key), so you can re-dump after fixing a selection.
async function manualDump(page, context, outPath, aprilId) {
  const result = fs.existsSync(outPath)
    ? JSON.parse(fs.readFileSync(outPath, 'utf8'))
    : {
        meta: { source: 'Intuit ProConnect', scriptVersion: '0.7.0', mode: 'manual', extractedAt: new Date().toISOString(), pageTitle: await page.title(), url: page.url() },
        screens: [],
        errors: [],
      };
  result.screens ??= [];
  result.errors ??= [];
  if (aprilId) result.meta.aprilId = aprilId;
  const save = () => {
    result.meta.updatedAt = new Date().toISOString();
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
  };
  const upsert = (r) => {
    const i = result.screens.findIndex((s) => s.key === r.key);
    if (i >= 0) result.screens[i] = r;
    else result.screens.push(r);
    console.log(`  ${i >= 0 ? 'replaced' : 'added'} [${result.screens.length}] ${r.key}  (${r.fields ? r.fields.length + ' fields' : r.error || r.note})`);
  };

  console.log(`\nManual dump -> ${outPath}${result.screens.length ? ` (${result.screens.length} screens already there)` : ''}`);
  console.log('Click a left-nav item in Firefox, open the section/entry you want, then:');
  console.log('  Enter      dump the screen showing');
  console.log('  w + Enter  walk every section and entry tab of the Details screen showing');
  console.log('  s + Enter  walk every left-nav item under the current sidebar group (or State & Local)');
  console.log('  s <name>   walk that sidebar group (e.g. s State & Local)');
  console.log('  s from <item>   start that walk at a left-nav label (e.g. s from MA Income)');
  console.log('  s <name> from <item>   same, for a named group');
  console.log('  c + Enter  open Check return and dump every Tax summary item (federal + states)');
  console.log('  f + Enter  on Check return already: dump every Tax summary item (federal + states)');
  console.log('  q + Enter  finish this return');
  for (;;) {
    const raw = await ask('> ');
    const cmd = raw.toLowerCase();
    if (cmd === 'q') break;
    if (cmd === 's' || cmd.startsWith('s ')) {
      const named = raw.slice(1).trim();
      const fromOnly = named.match(/^from\s+(.+)$/i);
      const fromSplit = !fromOnly && named.match(/^(.*?)\s+from\s+(.+)$/i);
      const sectionPart = fromOnly ? '' : (fromSplit ? fromSplit[1].trim() : named);
      const fromPart = fromOnly ? fromOnly[1].trim() : (fromSplit ? fromSplit[2].trim() : FROM_ARG);
      const navFrame = await findFrame(page, CONFIG.navSelector);
      const current = navFrame ? await currentNavItem(navFrame) : null;
      const sectionName = sectionPart
        || SECTION_ARG
        || (current && isNavSection(current) ? current.label : null)
        || current?.path?.find((p) => NAV_SECTIONS.has(p))
        || 'State & Local';
      try {
        await walkNavSection(page, context, sectionName, {
          onRecord: (r) => upsert({ ...r, manual: true }),
          errors: result.errors,
          from: fromPart,
        });
      } catch (err) {
        const message = String(err.message || err).split('\n')[0];
        result.errors.push({ at: new Date().toISOString(), message });
        console.warn(`  ! ${message}`);
      }
      save();
      await saveSession(context, page);
      continue;
    }
    if (cmd === 'c' || cmd === 'f') {
      try {
        if (cmd === 'f') await waitForPageStable(page);
        result.checkReturn = cmd === 'f'
          ? await dumpTaxSummaries(page, { clickTab: false })
          : await dumpCheckReturn(page);
      } catch (err) {
        result.checkReturn = { error: String(err.message || err).split('\n')[0] };
        console.warn(`  ! Check return: ${result.checkReturn.error}`);
      }
      save();
      continue;
    }
    if (cmd && cmd !== 'w') { console.log('  Enter, w, s, c, f or q.'); continue; }
    try {
      const navFrame = await findFrame(page, CONFIG.navSelector);
      const item = navFrame ? await currentNavItem(navFrame) : null;
      if (!item) {
        console.warn('  ! No left-nav item selected: click the screen\'s item in the left nav, then try again.');
        continue;
      }
      if (cmd === 'w') {
        let qeRows = [];
        if (await currentScreenView(page) === 'quick-entry') {
          qeRows = await listQuickEntryRows(page);
          if (!(await switchToDetailsMode(page))) {
            console.warn('  ! still Quick Entry; click the title-bar Details hamburger and try w again.');
            continue;
          }
        }
        const n = await walkDetails(page, { key: `${item.key} > Details`, path: [...item.path, 'Details'], navLabel: item.label },
          (r) => upsert({ ...r, manual: true }), new Set(), { qeRows, startRow: 0 });
        if (!n) console.log('  nothing to walk (no sections or entry tabs); press Enter to dump the screen instead.');
      } else {
        await waitForSettled(page);
        const record = await manualRecord(page, item);
        if (record) upsert(record);
        else console.warn('  ! content pane not found');
      }
      save();
    } catch (err) {
      const message = String(err.message || err).split('\n')[0];
      result.errors.push({ at: new Date().toISOString(), message });
      console.warn(`  ! ${message}`);
      save();
    }
    await saveSession(context, page);
  }
  save();
  console.log(`Done: ${result.screens.length} screens -> ${outPath}`);
}

// --out names the first return's file; later returns in the same session get
// a numbered suffix so they don't overwrite it.
function outPathFor(n) {
  if (outIdx < 0 || !args[outIdx + 1]) return path.resolve('output', `${OUT_PREFIX}_${stamp()}.json`);
  // Manual mode adds to the --out dump; reopening a return in the same session shouldn't fork it.
  if (n === 1 || MANUAL) return OUT;
  const ext = path.extname(OUT);
  return `${OUT.slice(0, OUT.length - ext.length)}_${n}${ext}`;
}

async function main() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });

  const { browser, attached } = await connectFirefox();
  const context = browser.contexts()[0] || (await browser.newContext());
  const page = pickPage(context) || (await context.newPage());
  page.on('dialog', (d) => d.dismiss().catch(() => {})); // never accept native "leave page?" prompts

  const run = { save: null };
  let shuttingDown = false;
  const shutdown = async (reason) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${reason}: saving login session${run.save ? ' and partial dump' : ''}. Nightly stays open — npm run scrape to attach again.`);
    if (run.save) run.save();
    await saveSession(context, page);
    await leaveFirefox(browser);
    rl.close();
    process.exit(0);
  };
  // readline owns the TTY, so Ctrl-C arrives here rather than as a process
  // signal (and never reaches Firefox). Ctrl-C stops a scrape; twice leaves
  // Nightly up and exits this process so you can restart the scraper.
  let lastCtrlC = 0;
  rl.on('SIGINT', () => {
    const now = Date.now();
    if (now - lastCtrlC < 2000) return shutdown('Ctrl-C twice');
    lastCtrlC = now;
    if (run.save) {
      stopRequested = true;
      console.log('\nCtrl-C: stopping the scrape after the current click (the partial dump is kept). Nightly stays open.');
    }
    console.log('Ctrl-C twice to exit this process (Nightly stays logged in), or close the Nightly window.');
  });
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGHUP', () => shutdown('SIGHUP'));
  onCommand = (text) => {
    if (text.toLowerCase() === 'p') togglePause(page);
  };
  const loginTimer = setInterval(() => { if (!shuttingDown) saveSession(context, page); }, 30000);
  context.on('close', () => {
    clearInterval(loginTimer);
    if (shuttingDown) return;
    if (run.save) run.save();
    console.log('\nNightly was closed. The login was saved.');
    process.exit(0);
  });

  if (MANUAL) await context.addInitScript(navClickHook, { navSelector: CONFIG.navSelector, navItemSelector: CONFIG.navItemSelector });
  else await context.addInitScript(pauseButtonInit);
  let restored = false;
  if (alreadyInApp(page)) {
    console.log(attached
      ? 'Attached to the Nightly window already open (no new login).'
      : 'Nightly is up with the saved profile (no new login).');
  } else {
    restored = await restoreSession(context);
    await page.goto(CONFIG.startUrl).catch(() => {});
  }

  for (let n = 1; ; n++) {
    const prompt = n === 1
      ? (alreadyInApp(page) || restored
        ? "\nOpen the client's return in this Firefox window (log in only if asked), then press Enter here... "
        : "\nLog in, open the client's return in this Firefox window, then press Enter here... ")
      : "\nOpen a client's return and press Enter to scrape it, or type q + Enter to leave Nightly open and exit... ";
    const answer = await ask(prompt);
    if (answer.toLowerCase() === 'q') {
      await shutdown('q');
      return;
    }
    await saveSession(context, page);
    const aprilId = INSPECT ? null : await askAprilId(outPathFor(n));

    const navFrame = await findFrame(page, CONFIG.navSelector);
    if (!navFrame) {
      console.warn(`Could not find ${CONFIG.navSelector}. Is the return open?`);
      continue;
    }
    if (!MANUAL) await page.evaluate(pauseButtonInit).catch(() => {});

    const outPath = outPathFor(n);
    if (INSPECT) {
      await inspectReturn(page, navFrame, outPath);
    } else if (MANUAL) {
      await manualDump(page, context, outPath, aprilId);
    } else {
      console.log('Scraping. Use the "Pause scraper" button in the browser, or type p + Enter here, to pause/resume.');
      try {
        await scrapeReturn(page, context, navFrame, outPath, run, aprilId);
      } catch (err) {
        console.error(`  ! scrape stopped: ${String(err.message || err).split('\n')[0]}`);
        if (run.save) run.save();
        if (err instanceof ScrapeStopped) console.log(`Partial dump saved -> ${outPath}`);
        run.save = null;
      }
      stopRequested = false;
    }
    await saveSession(context, page);
  }
}

// --april-id fills the first return; otherwise ask (an existing --out dump's ID is the default).
async function askAprilId(outPath) {
  if (APRIL_ID_ARG && !askAprilId.used) {
    askAprilId.used = true;
    return APRIL_ID_ARG;
  }
  let prior = null;
  try { prior = JSON.parse(fs.readFileSync(outPath, 'utf8')).meta?.aprilId ?? null; } catch { /* new dump */ }
  const answer = (await ask(`April ID for this return${prior ? ` [${prior}]` : ''} (Enter to ${prior ? 'keep' : 'skip'}): `)).trim();
  return answer || prior;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { CONFIG, captureAddonDetails, chunkButtons, walkDetails, reloadNavSection, extractScreen };
