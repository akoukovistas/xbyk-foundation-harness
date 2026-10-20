// The site chrome as a visitor meets it: the header at several window widths and every header dropdown opened by
// hovering. Ingest records the live site with these functions (ingest/scripts/capture-chrome.mjs) and the chrome
// gate measures the build with the same ones, so the two are compared like for like.
//
// eventsite, 2026-10-13: every gate was green while the header wrapped and overlapped below 1280 px, each
// dropdown closed in the 8 px gap above it, the panels lacked live's image cards, and the build had a theme
// toggle and a breadcrumb bar the live site never shows. Nothing measured the header the way a visitor uses it.
//
// No Playwright import here: callers pass a Playwright `page` (the gate takes Playwright from the workspace,
// ingest from its own dependencies).

export const WIDTHS = [1024, 1280, 1440, 1920];
export const MENU_WIDTH = 1440;

/** Lower-cased, whitespace-collapsed, without the chevrons and arrows menus decorate labels with. */
export function normaliseLabel(text) {
  return String(text ?? '').replace(/[←-⇿⌃⌄▲-▿❯➔➜➤]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

// Runs in the page. The header at rest: its box, whether the desktop menu or the hamburger shows, and every visible
// link and button in it with the number of lines its text wraps to.
function readHeader() {
  const header = document.querySelector('header') ?? document.querySelector('[role="banner"]');
  if (header === null) return null;
  const shown = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const onScreen = rect.right > 0 && rect.left < innerWidth && rect.bottom > 0;
    return onScreen && rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  };
  // A full-height fixed panel is a menu drawer, not the header bar (councilsite's mobile nav at 1024 px).
  const barLike = (element) => element.getBoundingClientRect().height <= innerHeight * 0.6;
  // A <header> whose bar is position: fixed collapses to 0 px (associationsite.example: a 132 px fixed div inside an empty header);
  // the header is then where its visible children are.
  const boxOf = (element, depth) => {
    const rect = element.getBoundingClientRect();
    if (rect.height >= 8 || depth === 0) return rect;
    const boxes = [...element.children].filter((child) => shown(child) && barLike(child)).map((child) => boxOf(child, depth - 1)).filter((child) => child.height > 0);
    if (boxes.length === 0) return rect;
    const top = Math.min(...boxes.map((child) => child.top));
    const bottom = Math.max(...boxes.map((child) => child.bottom));
    return { top, bottom, height: bottom - top };
  };
  const box = boxOf(header, 3);
  if (box.height < 8) return { top: Math.round(box.top), bottom: Math.round(box.bottom), height: 0, mode: 'unknown', items: [], themeToggle: false };
  const lineCount = (element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 1).map((rect) => Math.round(rect.top / 4)));
    return Math.max(1, tops.size);
  };
  const items = [...header.querySelectorAll('a[href], button, [role="button"]')]
    .filter((element) => shown(element))
    .filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.top >= box.top - 2 && rect.bottom <= box.bottom + 2;
    })
    .map((element) => {
      const rect = element.getBoundingClientRect();
      const text = (element.innerText ?? '').replace(/\s+/g, ' ').trim();
      const describe = `${element.getAttribute('aria-label') ?? ''} ${element.getAttribute('title') ?? ''} ${element.id} ${element.className}`;
      return {
        text,
        label: element.getAttribute('aria-label') ?? '',
        trigger: element.hasAttribute('aria-expanded') || (element.getAttribute('aria-haspopup') ?? 'false') !== 'false',
        theme: /theme|dark[ -]?mode|light[ -]?mode|night/i.test(`${describe} ${text}`),
        // An icon button's text is for screen readers only (clipped to 1 px), so it has no lines to wrap.
        lines: text === '' || (rect.width <= 56 && rect.height <= 56) ? 1 : lineCount(element),
        x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height),
      };
    });
  const texts = items.filter((item) => item.text !== '' && !item.theme);
  return {
    top: Math.round(box.top),
    bottom: Math.round(box.bottom),
    height: Math.round(box.height),
    mode: texts.length >= 3 ? 'desktop' : 'burger',
    items,
    themeToggle: items.some((item) => item.theme),
  };
}

// Runs in the page: a visible breadcrumb trail in the band under the header.
function readBreadcrumbs() {
  const header = document.querySelector('header') ?? document.querySelector('[role="banner"]');
  // councilsite.example: the trail sits under a page-title band, 170 px below the header; 160 px recorded "no breadcrumbs".
  const limit = Math.max(header?.getBoundingClientRect().bottom ?? 0, 0) + 400;
  return [...document.querySelectorAll('nav[aria-label*="breadcrumb" i], [class*="breadcrumb" i], ol[itemtype*="BreadcrumbList"]')]
    .some((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.top < limit && getComputedStyle(element).visibility !== 'hidden';
    });
}

// Runs in the page: every visible link outside the header's resting items, keyed so a later read can diff.
function readVisibleLinks() {
  const shown = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && Number(style.opacity) > 0.05;
  };
  return [...document.querySelectorAll('a[href]')].filter(shown).map((element, index) => {
    if (element.dataset.chromeLink === undefined) element.dataset.chromeLink = `${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
    const rect = element.getBoundingClientRect();
    const image = element.querySelector('img');
    return {
      key: element.dataset.chromeLink,
      text: (element.innerText ?? '').replace(/\s+/g, ' ').trim(),
      href: element.getAttribute('href'),
      img: image === null ? null : (image.currentSrc || image.src),
      x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height),
    };
  });
}

// Runs in the page: how many of the given panel links are still visible.
function countVisibleKeys(keys) {
  return keys.filter((key) => {
    const element = document.querySelector(`[data-chrome-link="${key}"]`);
    if (element === null) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden' && Number(getComputedStyle(element).opacity) > 0.05;
  }).length;
}

/** Parks the pointer where no menu is: far below the header, at the left edge. */
export async function restPointer(page) {
  const viewport = page.viewportSize() ?? { height: 900 };
  await page.mouse.move(2, viewport.height - 2);
  await page.keyboard.press('Escape').catch(() => undefined);
  await page.waitForTimeout(450);
}

export async function snapshotHeader(page) {
  await restPointer(page);
  return page.evaluate(readHeader);
}

export async function hasBreadcrumbs(page) {
  return page.evaluate(readBreadcrumbs);
}

/**
 * Hovers the header trigger whose label is `label` and returns the links that appeared (the panel), or null when
 * no such trigger is visible. `box` is the trigger's box, for a pointer-travel check afterwards.
 */
export async function openMenu(page, label) {
  await restPointer(page);
  const header = await page.evaluate(readHeader);
  const trigger = header?.items.find((item) => item.trigger && normaliseLabel(item.text || item.label) === normaliseLabel(label));
  if (trigger === undefined) return null;
  const before = new Set((await page.evaluate(readVisibleLinks)).map((link) => link.key));
  await page.mouse.move(trigger.x + trigger.w / 2, trigger.y + trigger.h / 2, { steps: 4 });
  await page.waitForTimeout(500);
  const links = (await page.evaluate(readVisibleLinks)).filter((link) => !before.has(link.key) && link.y >= header.top);
  return { trigger, headerBottom: header.bottom, links };
}

/**
 * Moves the pointer like a visitor: from the trigger's centre straight down to the first panel link, then across
 * to it, in 4 px steps, and reports the first point at which the panel's links stopped being visible.
 */
export async function pointerTravel(page, opened) {
  const keys = opened.links.map((link) => link.key);
  if (keys.length === 0) return { stayedOpen: false, closedAt: null };
  const target = [...opened.links].sort((left, right) => left.y - right.y || left.x - right.x)[0];
  const startX = opened.trigger.x + opened.trigger.w / 2;
  const startY = opened.trigger.y + opened.trigger.h / 2;
  const endY = target.y + Math.min(8, target.h / 2);
  const path = [];
  for (let y = startY; y < endY; y += 4) path.push([startX, y]);
  const endX = target.x + Math.min(12, target.w / 2);
  const stepX = endX > startX ? 8 : -8;
  for (let x = startX; Math.abs(endX - x) > 8; x += stepX) path.push([x, endY]);
  path.push([endX, endY]);
  for (const [x, y] of path) {
    await page.mouse.move(x, y);
    await page.waitForTimeout(16);
    if ((await page.evaluate(countVisibleKeys, keys)) === 0) {
      return { stayedOpen: false, closedAt: { x: Math.round(x), y: Math.round(y), belowTrigger: Math.round(y - (opened.trigger.y + opened.trigger.h)) } };
    }
  }
  return { stayedOpen: true, closedAt: null };
}
