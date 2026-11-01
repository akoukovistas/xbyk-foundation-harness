// The browser half of the forms gate (src/gates/builtin/forms.ts): find one form on each page by its field labels,
// then fill it with valid values and submit it on the first page. The builtin half reads the form definition and
// counts the stored records in SQL, which a browser cannot see.
//
//   node gates/lib/form-submit.mjs --workspace <path> --form <form.json> --out <result.json> --url <u1> [--url <u2> ...]
//
// <form.json> is one stage-spec `forms.items[]` entry. Playwright comes from the workspace, like the chrome gate.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const SUBMIT = 'button[type=submit], input[type=submit], button:not([type])';
const VALIDATION_ERROR = '.field-validation-error, .ktc-form-field-error, [aria-invalid=true], .validation-summary-errors';

async function loadPlaywright(workspace) {
  const require = createRequire(path.join(workspace, 'package.json'));
  const module = await import(pathToFileURL(require.resolve('playwright')).href);
  return module.chromium ?? module.default?.chromium;
}

const normalise = (text) => String(text ?? '').replace(/\s+/g, ' ').replace(/[\s:*]+$/, '').trim().toLowerCase();

/** The <form> on the page that holds the most of this form's field labels. */
async function locateForm(page, form) {
  const labels = form.fields.map((field) => normalise(field.label));
  const names = form.fields.map((field) => field.name.toLowerCase());
  const scores = await page.$$eval('form', (elements, { labels, names }) => elements.map((element, index) => {
    const seen = new Set();
    const text = (value) => String(value ?? '').replace(/\s+/g, ' ').replace(/[\s:*]+$/, '').trim().toLowerCase();
    for (const control of element.querySelectorAll('input, select, textarea')) {
      if (['hidden', 'submit', 'button'].includes(control.type)) continue;
      const candidates = [
        ...[...(control.labels ?? [])].map((label) => text(label.textContent)),
        text(control.getAttribute('aria-label')), text(control.getAttribute('placeholder')),
      ];
      labels.forEach((label, position) => {
        if (candidates.includes(label) || `${control.name} ${control.id}`.toLowerCase().includes(names[position])) seen.add(position);
      });
    }
    return { index, matched: seen.size };
  }), { labels, names });
  const best = scores.sort((left, right) => right.matched - left.matched)[0];
  return best && best.matched > 0 ? { handle: page.locator('form').nth(best.index), matched: best.matched } : null;
}

async function controlFor(scope, field) {
  const byLabel = scope.getByLabel(field.label, { exact: false });
  if (await byLabel.count() > 0) return byLabel.first();
  const byPlaceholder = scope.getByPlaceholder(field.placeholder ?? field.label, { exact: false });
  if (await byPlaceholder.count() > 0) return byPlaceholder.first();
  const byName = scope.locator(`[name*="${field.name}" i], [id*="${field.name}" i]`).locator('visible=true');
  if (await byName.count() > 0) return byName.first();
  return null;
}

async function fill(scope, field, stamp) {
  const control = await controlFor(scope, field);
  if (!control) return `no control for "${field.label}"`;
  switch (field.component) {
    case 'Email': await control.fill(`forms-gate-${stamp}@example.com`); break;
    case 'Number': await control.fill('1'); break;
    case 'Text area': await control.fill(`Forms gate check ${stamp}`); break;
    case 'Drop-down list': {
      const values = await control.locator('option').evaluateAll((options) => options.map((option) => option.value).filter(Boolean));
      if (values.length > 0) await control.selectOption(values[0]);
      break;
    }
    case 'Radio buttons':
    case 'Checkboxes':
    case 'Single checkbox':
    case 'Consent agreement': await control.check({ force: true }); break;
    case 'Upload file': if (field.required) return `"${field.label}" is a required upload; the gate does not upload files`; break;
    default: await control.fill(`Forms gate ${stamp}`);
  }
  return null;
}

async function main() {
  const { values } = parseArgs({ options: { workspace: { type: 'string' }, form: { type: 'string' }, out: { type: 'string' }, url: { type: 'string', multiple: true } } });
  const form = JSON.parse(await readFile(values.form, 'utf8'));
  const urls = values.url ?? [];
  const result = { codeName: form.codeName, pages: [], submit: null };
  const chromium = await loadPlaywright(values.workspace);
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [index, url] of urls.entries()) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const entry = { url, rendered: false };
      try {
        const response = await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
        entry.status = response?.status() ?? 0;
        const located = await locateForm(page, form);
        entry.matchedFields = located?.matched ?? 0;
        entry.rendered = located !== null && located.matched === form.fields.length;
        if (located) {
          const submit = located.handle.locator(SUBMIT).first();
          entry.submitText = (await submit.count()) > 0
            ? String(await submit.evaluate((element) => element.value || element.textContent || '')).replace(/\s+/g, ' ').trim()
            : null;
        }
        if (index === 0 && entry.rendered) {
          const stamp = Date.now().toString(36);
          const problems = [];
          for (const field of form.fields) {
            const problem = await fill(located.handle, field, stamp);
            if (problem) problems.push(problem);
          }
          const before = normalise(await located.handle.innerText().catch(() => ''));
          await located.handle.locator(SUBMIT).first().click();
          await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
          await page.waitForTimeout(1500);
          const errors = await page.locator(VALIDATION_ERROR).locator('visible=true').allInnerTexts().catch(() => []);
          const stillThere = await located.handle.count() > 0 ? normalise(await located.handle.innerText().catch(() => '')) : '';
          result.submit = {
            url,
            fillProblems: problems,
            validationErrors: errors.map((text) => text.trim()).filter(Boolean),
            formUnchanged: stillThere === before,
            afterText: stillThere.slice(0, 300),
          };
        }
      } catch (error) {
        entry.error = String(error?.message ?? error).split('\n')[0];
      } finally {
        await page.close();
      }
      result.pages.push(entry);
    }
  } finally {
    await browser.close();
  }
  await writeFile(values.out, `${JSON.stringify(result, null, 2)}\n`);
}

await main();
