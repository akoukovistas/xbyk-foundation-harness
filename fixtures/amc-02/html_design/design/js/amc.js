/* ==========================================================================
   AMC — design behaviour.

   Deliberately small and dependency-free. It exists so the static designs can
   be reviewed in the states they actually have — an open mega panel, the
   drawer, dark mode — instead of being frozen in one state.

   Phase 02 subset. The full design's shared-shell rebuild (CS/JP chrome),
   account and basket controls, cookie consent, and the listing
   filter/sort/paginate engine are removed — they belong to later phases.
   ========================================================================== */

(function () {
  'use strict';

  var root = document.documentElement;
  var savedTheme = null;
  try { savedTheme = localStorage.getItem('amc-theme'); } catch (e) {}
  if (savedTheme === 'light' || savedTheme === 'dark') root.setAttribute('data-theme', savedTheme);
  if (!root.getAttribute('lang') || root.getAttribute('lang') === 'en') root.setAttribute('lang', 'en-US');

  var mq = window.matchMedia('(min-width: 1025px)');

  /* ----------------------------------------------------------------------
     1. Theme — dark/light toggle, remembered across visits.
     ---------------------------------------------------------------------- */

  var themeToggle = document.querySelector('[data-theme-toggle]');

  function setTheme(theme) {
    root.setAttribute('data-theme', theme);
    try { localStorage.setItem('amc-theme', theme); } catch (e) {}
    if (themeToggle) {
      var dark = theme === 'dark';
      themeToggle.setAttribute('aria-pressed', String(dark));
      themeToggle.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
      themeToggle.textContent = dark ? '☀' : '◐';
    }
  }

  setTheme(root.getAttribute('data-theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      setTheme((root.getAttribute('data-theme') || 'light') === 'dark' ? 'light' : 'dark');
    });
  }
  /* ----------------------------------------------------------------------
     2. Mega panel — click to open, one at a time.
     ---------------------------------------------------------------------- */

  var triggers = Array.prototype.slice.call(document.querySelectorAll('[data-panel]'));

  function panelFor(trigger) {
    return document.getElementById(trigger.getAttribute('data-panel'));
  }

  function closePanels(except) {
    triggers.forEach(function (t) {
      if (t === except) return;
      var panel = panelFor(t);
      t.setAttribute('aria-expanded', 'false');
      if (panel) panel.hidden = true;
    });
  }

  triggers.forEach(function (trigger) {
    var panel = panelFor(trigger);
    if (!panel) return;

    trigger.addEventListener('click', function (event) {
      event.preventDefault();
      var open = trigger.getAttribute('aria-expanded') === 'true';
      closePanels(trigger);
      trigger.setAttribute('aria-expanded', open ? 'false' : 'true');
      panel.hidden = open;
    });
  });

  // Close on outside click and on Escape.
  document.addEventListener('click', function (event) {
    if (!event.target.closest('.header')) closePanels();
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    closePanels();
    closeDrawer();
  });

  /* ----------------------------------------------------------------------
     3. Mobile drawer
     ---------------------------------------------------------------------- */

  var navToggle = document.querySelector('[data-nav-toggle]');
  var nav = document.getElementById('site-nav');

  function closeDrawer() {
    if (!navToggle || !nav || mq.matches) return;
    navToggle.setAttribute('aria-expanded', 'false');
    nav.hidden = true;
    document.body.style.overflow = '';
  }

  if (navToggle && nav) {
    navToggle.addEventListener('click', function () {
      var open = navToggle.getAttribute('aria-expanded') === 'true';
      navToggle.setAttribute('aria-expanded', open ? 'false' : 'true');
      nav.hidden = open;
      document.body.style.overflow = open ? '' : 'hidden';
      if (open) closePanels();
    });

    // Leaving mobile width must never leave the desktop nav hidden.
    mq.addEventListener('change', function (event) {
      if (event.matches) {
        nav.hidden = false;
        navToggle.setAttribute('aria-expanded', 'false');
        document.body.style.overflow = '';
      } else {
        nav.hidden = navToggle.getAttribute('aria-expanded') !== 'true';
      }
      closePanels();
    });

    nav.hidden = !mq.matches;
  }
})();
