// The site's data-entry forms, as observed: port of the POC's ingest/scripts/detect-forms.mjs (Kentico/xbyk-foundation-poc
// @ e30db6e), on the tree of html.ts instead of cheerio. Its output is the POC's discovery/FORMS.json, so an inventory
// from either tool feeds the same stage 07 delta writer (compile/poc/scripts/write-forms-delta.mjs).
//
// A capture lists each <form> element's controls, which is not what a visitor sees: an ASP.NET WebForms site (Kentico 12
// and older) wraps the whole page in one <form>, so the site search, a newsletter sign-up and the cookie banner arrive as
// one "form". Controls are grouped the way a visitor reads them - each belongs to the smallest element around it that
// also holds a submit control - and what stage 07 does not build is left out: search boxes and listing filters (the
// search stage), cookie consent, log-in. What is left is deduplicated across pages by its labels, so a footer sign-up
// seen on 37 pages is one form placed site-wide.
//
// It never invents a field: every field carries the label, type and required flag read from the markup. Forms hosted
// elsewhere (Typeform, Microsoft Forms, Google Forms ...) are listed as external links; they are not rebuilt.
import {
  ancestors, attr, closest, descendants, find, hasClass, isElement, parseHtml, textContent, type HtmlNode,
} from './html.ts';

export type FormKind = 'data-entry' | 'search' | 'filter' | 'login' | 'consent';

export type FormComponent =
  | 'Text' | 'Text area' | 'Email' | 'Number' | 'Drop-down list' | 'Radio buttons' | 'Checkboxes' | 'Single checkbox' | 'Upload file';

export interface FormOption {
  value: string;
  text: string;
}

export interface DetectedField {
  label: string;
  sourceType: string;
  /** null when Form Builder has no component for the control (see `unsupported`). */
  component: FormComponent | null;
  required: boolean;
  unsupported?: string;
  placeholder?: string;
  options?: FormOption[];
}

export interface DetectedForm {
  kind: FormKind;
  pageUrl: string;
  region: string;
  heading?: string;
  sourceName?: string;
  submitText?: string;
  captcha?: 'none' | 'recaptcha';
  contextText?: string;
  fields: DetectedField[];
}

export interface ExternalForm {
  url: string;
  host: string;
  label: string;
  embedded: boolean;
}

export interface InventoryField extends DetectedField {
  name: string;
}

export interface InventoryForm {
  codeName: string;
  displayName: string;
  placement: 'site-wide' | 'page';
  region: string;
  routeKeys: string[];
  sourcePages: string[];
  pageCount: number;
  heading?: string;
  submitText?: string;
  captcha: 'none' | 'recaptcha';
  contextText: string;
  fields: InventoryField[];
}

/** discovery/FORMS.json. */
export interface FormsInventory {
  schemaVersion: 1;
  kind: 'forms-inventory';
  forms: InventoryForm[];
  excluded: { kind: FormKind; occurrences: number }[];
  external: (ExternalForm & { routeKeys: string[]; pages: string[] })[];
}

export interface DetectedPage {
  url: string;
  forms: DetectedForm[];
  external?: ExternalForm[];
}

const NOT_FIELDS = new Set(['hidden', 'submit', 'button', 'image', 'reset']);
const CONSENT_CONTAINER = /cookie|consent|gdpr|ccpa|onetrust|cookiebot/i;
const SEARCH_WORDS = /search|query|keyword|txtword|\bq\b|find/i;
const CAPTCHA = /g-recaptcha|h-captcha|cf-turnstile|captcha/i;

export const EXTERNAL_FORM_HOSTS: readonly RegExp[] = [
  /(^|\.)typeform\.com$/i, /^forms\.office\.com$/i, /^forms\.microsoft\.com$/i, /^forms\.gle$/i, /^docs\.google\.com$/i,
  /(^|\.)jotform\.com$/i, /(^|\.)formstack\.com$/i, /(^|\.)surveymonkey\.(com|co\.uk)$/i, /(^|\.)wufoo\.com$/i,
  /(^|\.)cognitoforms\.com$/i, /(^|\.)hsforms\.(com|net)$/i, /(^|\.)smartsurvey\.co\.uk$/i, /(^|\.)formsite\.com$/i,
  /(^|\.)123formbuilder\.com$/i, /(^|\.)paperform\.co$/i, /(^|\.)tally\.so$/i,
];

// Input types Form Builder has no default component for; the field is listed for the owner instead of approximated.
export const UNSUPPORTED_TYPES: Readonly<Record<string, string>> = {
  date: 'a date picker', 'datetime-local': 'a date and time picker', time: 'a time picker', month: 'a month picker',
  week: 'a week picker', color: 'a colour picker', range: 'a slider',
};

// ---- selectors (the POC's CSS selectors, as predicates) ---------------------------------------------------------

const typeOf = (node: HtmlNode) => (attr(node, 'type') ?? '').toLowerCase();
const isControl = (node: HtmlNode) => isElement(node, 'input', 'select', 'textarea');
// input[type=submit], input[type=image], button[type=submit], button:not([type])
const isSubmit = (node: HtmlNode) =>
  (isElement(node, 'input') && ['submit', 'image'].includes(typeOf(node))) ||
  (isElement(node, 'button') && (attr(node, 'type') === undefined || typeOf(node) === 'submit'));
// .g-recaptcha, .h-captcha, .cf-turnstile, [class*=recaptcha], [id*=recaptcha], [data-sitekey],
// textarea[name="g-recaptcha-response"], iframe[title=reCAPTCHA]
const isCaptchaElement = (node: HtmlNode) =>
  hasClass(node, 'g-recaptcha') || hasClass(node, 'h-captcha') || hasClass(node, 'cf-turnstile') ||
  (attr(node, 'class') ?? '').includes('recaptcha') || (attr(node, 'id') ?? '').includes('recaptcha') || attr(node, 'data-sitekey') !== undefined ||
  (isElement(node, 'textarea') && attr(node, 'name') === 'g-recaptcha-response') || (isElement(node, 'iframe') && attr(node, 'title') === 'reCAPTCHA');
const isHeading = (node: HtmlNode) => isElement(node, 'h1', 'h2', 'h3', 'h4');

/** Text of a node with whitespace collapsed. */
const textOf = (node: HtmlNode | undefined, skip?: (element: HtmlNode) => boolean) => (node ? textContent(node, skip).replace(/\s+/g, ' ').trim() : '');

/** A label without its trailing colon, asterisk or required marker. */
export function cleanLabel(text: string | undefined | null): string {
  return String(text ?? '').replace(/\s+/g, ' ').replace(/\(required\)/i, '').replace(/[\s:*]+$/g, '').replace(/^[\s*]+/, '').trim();
}

/** PascalCase identifier from a label, for a field or form code name. */
export function toIdentifier(text: string | undefined | null, fallback = 'Field'): string {
  const words = String(text ?? '').normalize('NFKD').replace(/[^\w\s]/g, ' ').replace(/_/g, ' ').split(/\s+/).filter(Boolean);
  const joined = words.map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase()).join('');
  const identifier = joined.replace(/^[^A-Za-z]+/, '');
  return identifier.length > 0 ? identifier.slice(0, 50) : fallback;
}

/** The last meaningful segment of a server-generated control name (p$lt$ctl09$NewsletterForm$viewBiz$FirstName$txtText). */
function nameTail(name: string | undefined): string {
  const parts = String(name ?? '').split(/[$:.[\]]+/).filter((part) => part && !/^(ctl\d+|txt\w*|p|lt|plc\w*|viewBiz|pageplaceholder|EditingForm\w*)$/i.test(part));
  return parts.at(-1) ?? '';
}

function labelFor(document: HtmlNode, control: HtmlNode): string {
  const id = attr(control, 'id');
  if (id) {
    const label = find(document, (node) => isElement(node, 'label') && attr(node, 'for') === id);
    if (label) return cleanLabel(textOf(label));
  }
  const wrapping = closest(control, (node) => isElement(node, 'label'));
  if (wrapping) return cleanLabel(textOf(wrapping));
  const labelledBy = attr(control, 'aria-labelledby');
  if (labelledBy) {
    const text = labelledBy.split(/\s+/).map((ref) => textOf(find(document, (node) => attr(node, 'id') === ref))).join(' ');
    if (text.trim()) return cleanLabel(text);
  }
  for (const name of ['aria-label', 'placeholder', 'title']) {
    const value = attr(control, name);
    if (value && value.trim()) return cleanLabel(value);
  }
  return cleanLabel(nameTail(attr(control, 'name')));
}

function isRequired(document: HtmlNode, control: HtmlNode, label: string): boolean {
  if (attr(control, 'required') !== undefined || attr(control, 'aria-required') === 'true') return true;
  const id = attr(control, 'id');
  const raw = id ? textOf(find(document, (node) => isElement(node, 'label') && attr(node, 'for') === id)) : '';
  return /\*\s*:?\s*$/.test(raw) || /\(required\)/i.test(raw) || /\*\s*$/.test(label);
}

function controlKind(control: HtmlNode): string {
  if (control.tag === 'select') return attr(control, 'multiple') !== undefined ? 'multiselect' : 'select';
  if (control.tag === 'textarea') return 'textarea';
  return String(attr(control, 'type') ?? 'text').toLowerCase();
}

function inConsentContainer(control: HtmlNode): boolean {
  return ancestors(control).some((parent) => CONSENT_CONTAINER.test(`${attr(parent, 'id') ?? ''} ${attr(parent, 'class') ?? ''}`));
}

/** Hidden from the visitor in the served markup: the `hidden` attribute, aria-hidden, or an inline display:none. */
function isHiddenElement(node: HtmlNode): boolean {
  return attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr(node, 'style') ?? '');
}

function isHoneypot(document: HtmlNode, control: HtmlNode): boolean {
  const parent = control.parent;
  const style = `${attr(control, 'style') ?? ''} ${parent && parent.type === 'element' ? attr(parent, 'style') ?? '' : ''}`;
  if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style) || (attr(control, 'tabindex') === '-1' && attr(control, 'aria-hidden') === 'true')) return true;
  // Port-specific (the POC kept these, koukovistas.com's Formspree trap among them): a wrapper around the field alone
  // that hides it, a field no visitor can tab to with autofill off, and the names and labels honeypots are given.
  for (const wrapper of ancestors(control)) {
    if (find(wrapper, isSubmit) || isElement(wrapper, 'form', 'body')) break;
    if (isHiddenElement(wrapper)) return true;
  }
  if (attr(control, 'tabindex') === '-1' && attr(control, 'autocomplete') === 'off') return true;
  if (/^_?(gotcha|honeypot|hp|bot[-_]?field)$/i.test(attr(control, 'name') ?? '')) return true;
  return /leave (this|it) (field )?(empty|blank)/i.test(labelFor(document, control));
}

/** The element a visitor reads as one form: the smallest ancestor that also holds a submit control. */
function groupRoot(document: HtmlNode, control: HtmlNode): HtmlNode {
  for (const node of ancestors(control)) {
    if (find(node, isSubmit)) return node;
    if (isElement(node, 'form', 'body')) return node;
  }
  return closest(control, (node) => isElement(node, 'form')) ?? find(document, (node) => isElement(node, 'body'))!;
}

function regionOf(root: HtmlNode): string {
  for (const parent of [root, ...ancestors(root)]) {
    if (['header', 'footer', 'main', 'aside', 'nav'].includes(parent.tag)) return parent.tag;
    const role = attr(parent, 'role');
    if (role === 'contentinfo') return 'footer';
    if (role === 'banner') return 'header';
    if (role === 'main') return 'main';
    if (/\bfooter\b/i.test(`${attr(parent, 'id') ?? ''} ${attr(parent, 'class') ?? ''}`)) return 'footer';
  }
  return 'main';
}

/** Whether the node sits in a subtree hidden in the served markup (an after-submit or error panel). */
const insideHidden = (node: HtmlNode) => isHiddenElement(node) || ancestors(node).some(isHiddenElement);

/**
 * The heading a visitor sees above the form, searching the group and then outward. Port-specific: a heading in a hidden
 * panel is skipped (koukovistas.com: the after-submit "Got it. I'll be in touch." named the form).
 */
function headingOf(root: HtmlNode): string | undefined {
  for (const scope of [root, ...ancestors(root).slice(0, 3)]) {
    const heading = find(scope, (node) => isHeading(node) && !insideHidden(node));
    if (heading && textOf(heading)) return textOf(heading).slice(0, 120);
  }
  return undefined;
}

function contextTextOf(root: HtmlNode, labels: string[]): string {
  // Port-specific: hidden panels (the after-submit message, an error line) are not the copy around the form.
  const rootLength = textOf(root, isHiddenElement).length;
  const scope = ancestors(root).find((parent) => textOf(parent, isHiddenElement).length > rootLength + 20) ?? root;
  let text = textOf(scope, (node) => isCaptchaElement(node) || isElement(node, 'label', 'button', 'select') || isHiddenElement(node));
  for (const label of labels) text = text.replace(label, ' ');
  return text.replace(/(\s*:)+\s*$/, '').replace(/\s+:(?=\s|$)/g, '').replace(/\s+/g, ' ').trim().slice(0, 400);
}

function submitTextOf(root: HtmlNode): string | undefined {
  const submit = find(root, isSubmit);
  if (!submit) return undefined;
  return cleanLabel(attr(submit, 'value') || textOf(submit) || attr(submit, 'aria-label') || attr(submit, 'title')) || undefined;
}

/** Form Builder component for an observed control, or null when Form Builder has none. */
export function componentFor(kind: string, label: string, name: string, groupSize = 1): FormComponent | null {
  if (UNSUPPORTED_TYPES[kind] !== undefined) return null;
  if (kind === 'email' || /e-?mail/i.test(`${label} ${name}`)) return 'Email';
  if (kind === 'textarea') return 'Text area';
  if (kind === 'select') return 'Drop-down list';
  if (kind === 'multiselect') return 'Checkboxes';
  if (kind === 'radio') return 'Radio buttons';
  if (kind === 'checkbox') return groupSize > 1 ? 'Checkboxes' : 'Single checkbox';
  if (kind === 'file') return 'Upload file';
  if (kind === 'number') return 'Number';
  return 'Text';
}

function optionsOf(document: HtmlNode, controls: HtmlNode[], kind: string): FormOption[] | undefined {
  if (kind === 'select' || kind === 'multiselect') {
    return descendants(controls[0], (node) => isElement(node, 'option'))
      .map((option) => ({ value: attr(option, 'value') ?? textOf(option), text: textOf(option) }))
      .filter((option) => option.text && option.value !== '');
  }
  if ((kind === 'radio' || kind === 'checkbox') && controls.length > 1) {
    return controls.map((control) => ({ value: attr(control, 'value') ?? '', text: labelFor(document, control) }));
  }
  return undefined;
}

/** Removes script, style, noscript and template elements, as the POC did before reading the page. */
function stripInert(node: HtmlNode): void {
  node.children = node.children.filter((child) => !isElement(child, 'script', 'style', 'noscript', 'template'));
  for (const child of node.children) stripInert(child);
}

/**
 * Every control group on one page, classified. `kind` is `data-entry` for a form stage 07 builds, else `search`,
 * `filter`, `login` or `consent`, which it leaves alone.
 */
export function detectFormsInHtml(html: string, pageUrl: string): DetectedForm[] {
  const document = parseHtml(html);
  stripInert(document);
  const groups = new Map<HtmlNode, HtmlNode[]>();
  let consent = 0;
  for (const control of descendants(document, isControl)) {
    const kind = controlKind(control);
    if (NOT_FIELDS.has(kind)) continue;
    const name = attr(control, 'name') ?? '';
    if (CAPTCHA.test(`${name} ${attr(control, 'id') ?? ''} ${attr(control, 'class') ?? ''}`)) continue;
    if (isHoneypot(document, control)) continue;
    if (inConsentContainer(control)) {
      consent++;
      continue;
    }
    const root = groupRoot(document, control);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(control);
  }

  const found: DetectedForm[] = [];
  for (const [root, controls] of groups) {
    // Radios and same-named checkboxes are one field with options.
    const byName = new Map<unknown, HtmlNode[]>();
    for (const control of controls) {
      const kind = controlKind(control);
      const name = attr(control, 'name');
      const key = (kind === 'radio' || kind === 'checkbox') && name ? `${kind}:${name}` : control;
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key)!.push(control);
    }
    const fields: DetectedField[] = [];
    for (const members of byName.values()) {
      const first = members[0];
      const kind = controlKind(first);
      const fieldset = members.length > 1 ? closest(first, (node) => isElement(node, 'fieldset')) : undefined;
      const groupLegend = fieldset ? cleanLabel(textOf(find(fieldset, (node) => isElement(node, 'legend')))) : '';
      const label = groupLegend || labelFor(document, first);
      const name = attr(first, 'name') ?? '';
      const field: DetectedField = {
        label,
        sourceType: kind,
        component: componentFor(kind, label, name, members.length),
        required: members.some((member) => isRequired(document, member, label)),
      };
      if (field.component === null) field.unsupported = `${UNSUPPORTED_TYPES[kind]}, which Form Builder has no default component for`;
      const placeholder = attr(first, 'placeholder');
      if (placeholder && cleanLabel(placeholder) !== label) field.placeholder = placeholder.trim();
      const options = optionsOf(document, members, kind);
      if (options !== undefined) field.options = options;
      fields.push(field);
    }

    const submitText = submitTextOf(root);
    const hints = `${fields.map((field) => `${field.label} ${field.placeholder ?? ''}`).join(' ')} ${submitText ?? ''} ${attr(root, 'role') ?? ''} ${attr(root, 'action') ?? ''} ${controls.map((control) => `${attr(control, 'name') ?? ''} ${attr(control, 'id') ?? ''}`).join(' ')}`;
    const textFields = fields.filter((field) => ['text', 'search'].includes(field.sourceType));
    let kind: FormKind = 'data-entry';
    if (fields.some((field) => field.sourceType === 'password')) kind = 'login';
    else if (textFields.length <= 1 && (fields.some((field) => field.sourceType === 'search') || closest(root, (node) => attr(node, 'role') === 'search') || SEARCH_WORDS.test(hints))) {
      kind = fields.length > textFields.length ? 'filter' : 'search';
    } else if (textFields.length === 0 && fields.every((field) => ['select', 'radio', 'checkbox'].includes(field.sourceType)) && !submitText) {
      kind = 'filter';
    }

    const captcha = Boolean(find(root, isCaptchaElement)) || ancestors(root).slice(0, 2).some((parent) => Boolean(find(parent, isCaptchaElement)));
    const labels = fields.map((field) => field.label);
    const sourceName = nameTail(controls.map((control) => attr(control, 'name') ?? '').find((name) => /Form|Biz/i.test(name))?.replace(/\$viewBiz.*$/i, '') ?? '');
    const heading = headingOf(root);
    found.push({
      kind,
      pageUrl,
      region: regionOf(root),
      ...(heading === undefined ? {} : { heading }),
      sourceName,
      ...(submitText === undefined ? {} : { submitText }),
      captcha: captcha ? 'recaptcha' : 'none',
      contextText: contextTextOf(root, labels),
      fields,
    });
  }
  if (consent > 0) found.push({ kind: 'consent', pageUrl, region: 'page', fields: [] });
  return found;
}

/** Links and frames that point at a hosted form service. */
export function detectExternalForms(html: string, pageUrl: string): ExternalForm[] {
  const document = parseHtml(html);
  const found: ExternalForm[] = [];
  for (const element of descendants(document, (node) => (isElement(node, 'a') && attr(node, 'href') !== undefined) || (isElement(node, 'iframe') && attr(node, 'src') !== undefined))) {
    const raw = attr(element, 'href') ?? attr(element, 'src')!;
    let url: URL;
    try {
      url = new URL(raw, pageUrl);
    } catch {
      continue;
    }
    if (!EXTERNAL_FORM_HOSTS.some((host) => host.test(url.hostname))) continue;
    if (/^docs\.google\.com$/i.test(url.hostname) && !url.pathname.startsWith('/forms')) continue;
    found.push({ url: `${url.origin}${url.pathname}`, host: url.hostname, label: cleanLabel(textOf(element) || attr(element, 'title')) || url.hostname, embedded: element.tag === 'iframe' });
  }
  return found;
}

/** The visitor-facing identity of a form: its labels and its button, so the same footer form on every page is one. */
export function formSignature(form: Pick<DetectedForm, 'fields' | 'submitText'>): string {
  return `${form.fields.map((field) => `${field.component}:${field.label.toLowerCase()}`).join('|')}#${(form.submitText ?? '').toLowerCase()}`;
}

function uniqueFieldNames(fields: DetectedField[]): InventoryField[] {
  const used = new Map<string, number>();
  return fields.map((field) => {
    const base = toIdentifier(field.label, 'Field');
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    return { name: count === 1 ? base : `${base}${count}`, ...field };
  });
}

function displayNameOf(form: DetectedForm): string {
  const fromSource = form.sourceName ? form.sourceName.replace(/Form$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2') : '';
  if (fromSource) return `${fromSource} form`.replace(/^\w/, (letter) => letter.toUpperCase());
  if (form.heading) return form.heading;
  if (form.fields.some((field) => field.component === 'Text area')) return 'Contact form';
  return `${form.fields.map((field) => field.label).slice(0, 2).join(' and ')} form`;
}

export interface InventoryOptions {
  /** Code-name prefix, e.g. the project prefix. */
  prefix?: string;
  /** Page URL -> route key. */
  routeKeyByUrl?: Map<string, string>;
  /** Pages captured in all (for the site-wide threshold); default the pages given. */
  pageCount?: number;
}

/** Merges per-page detections into the run's inventory: data-entry forms deduplicated, everything else counted. */
export function buildInventory(pages: DetectedPage[], options: InventoryOptions = {}): FormsInventory {
  const { prefix, routeKeyByUrl = new Map<string, string>(), pageCount = pages.length } = options;
  const bySignature = new Map<string, DetectedForm & { pages: string[] }>();
  const excluded = new Map<FormKind, { kind: FormKind; occurrences: number }>();
  const external = new Map<string, ExternalForm & { pages: string[] }>();
  for (const page of pages) {
    for (const form of page.forms) {
      if (form.kind !== 'data-entry') {
        const entry = excluded.get(form.kind) ?? { kind: form.kind, occurrences: 0 };
        entry.occurrences += 1;
        excluded.set(form.kind, entry);
        continue;
      }
      const signature = formSignature(form);
      if (!bySignature.has(signature)) bySignature.set(signature, { ...form, pages: [] });
      bySignature.get(signature)!.pages.push(page.url);
    }
    for (const link of page.external ?? []) {
      if (!external.has(link.url)) external.set(link.url, { ...link, pages: [] });
      const entry = external.get(link.url)!;
      if (!entry.pages.includes(page.url)) entry.pages.push(page.url);
    }
  }

  const usedCodeNames = new Set<string>();
  const routeKeysOf = (urls: string[]) => [...new Set(urls.map((url) => routeKeyByUrl.get(url)).filter((key): key is string => key !== undefined))];
  const forms = [...bySignature.values()].map((form): InventoryForm => {
    const displayName = displayNameOf(form);
    let codeName = `${prefix ?? ''}${toIdentifier(displayName, 'Form')}`.replace(/[^A-Za-z0-9_]/g, '').slice(0, 92);
    for (let suffix = 2; usedCodeNames.has(codeName); suffix += 1) codeName = `${codeName.replace(/\d+$/, '')}${suffix}`;
    usedCodeNames.add(codeName);
    const siteWide = form.region === 'header' || form.region === 'footer' || form.pages.length >= Math.max(3, Math.ceil(pageCount / 2));
    const routeKeys = routeKeysOf(form.pages);
    return {
      codeName,
      displayName,
      placement: siteWide ? 'site-wide' : 'page',
      region: form.region,
      // A site-wide form is checked on a sample of its pages; a page form on every page it was seen on.
      routeKeys: siteWide ? routeKeys.slice(0, 5) : routeKeys,
      sourcePages: form.pages.slice(0, 5),
      pageCount: form.pages.length,
      ...(form.heading === undefined ? {} : { heading: form.heading }),
      ...(form.submitText === undefined ? {} : { submitText: form.submitText }),
      captcha: form.captcha ?? 'none',
      contextText: form.contextText ?? '',
      fields: uniqueFieldNames(form.fields),
    };
  });
  return {
    schemaVersion: 1,
    kind: 'forms-inventory',
    forms,
    excluded: [...excluded.values()],
    external: [...external.values()].map((link) => ({ ...link, routeKeys: routeKeysOf(link.pages), pages: link.pages.slice(0, 5) })),
  };
}

/** One page's detections, for buildInventory. */
export function detectPage(html: string, url: string): DetectedPage {
  return { url, forms: detectFormsInHtml(html, url), external: detectExternalForms(html, url) };
}
