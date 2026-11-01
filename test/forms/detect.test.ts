// The forms detector (src/forms/detect.ts). The first cases are the POC's ingest/test/forms.test.mjs (@ e30db6e) on the
// same markup; the rest cover what the port adds and the HTML tree under it.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildInventory, cleanLabel, detectExternalForms, detectFormsInHtml, detectPage, toIdentifier } from '../../src/forms/detect.ts';
import { ancestors, find, isElement, parseHtml, textContent } from '../../src/forms/html.ts';
import { CONTACT, WEBFORMS } from './fixtures.ts';


describe('detect-forms (the POC cases)', () => {
  it('splits a WebForms page into what a visitor reads as separate forms', () => {
    const forms = detectFormsInHtml(WEBFORMS, 'https://example.org/');
    assert.deepEqual(forms.map((form) => form.kind).sort(), ['consent', 'data-entry', 'search']);
    const signup = forms.find((form) => form.kind === 'data-entry')!;
    assert.deepEqual(signup.fields.map((field) => [field.label, field.component]), [['First Name', 'Text'], ['Email Address', 'Email']]);
    assert.equal(signup.submitText, 'Sign Up');
    assert.equal(signup.captcha, 'recaptcha');
    assert.equal(signup.heading, 'Newsletter');
    assert.equal(signup.sourceName, 'NewsletterForm');
  });

  it('reads labels, required flags, options and radio groups, and skips honeypots and log-in forms', () => {
    const forms = detectFormsInHtml(CONTACT, 'https://example.org/contact');
    assert.deepEqual(forms.map((form) => form.kind), ['data-entry', 'login']);
    const fields = forms[0].fields;
    assert.deepEqual(fields.map((field) => field.component), ['Radio buttons', 'Text', 'Drop-down list', 'Text area']);
    assert.equal(fields[0].label, 'How should we reply?');
    assert.deepEqual(fields[0].options!.map((option) => option.value), ['email', 'phone']);
    assert.deepEqual(fields.map((field) => field.required), [false, true, false, true]);
    assert.deepEqual(fields[2].options!.map((option) => option.text), ['Bins', 'Roads']);
    assert.equal(forms[0].submitText, 'Send message');
  });

  it('lists hosted form services as external, and nothing else', () => {
    assert.deepEqual(detectExternalForms(CONTACT, 'https://example.org/contact').map((link) => link.url), ['https://acme.typeform.com/to/abc']);
  });

  it('deduplicates a form seen on many pages into one site-wide form', () => {
    const pages = ['/', '/a', '/b', '/c'].map((p) => ({ url: `https://example.org${p}`, forms: detectFormsInHtml(WEBFORMS, `https://example.org${p}`), external: [] }));
    pages.push({ url: 'https://example.org/contact', forms: detectFormsInHtml(CONTACT, 'https://example.org/contact'), external: [] });
    const routeKeyByUrl = new Map(pages.map((page) => [page.url, page.url.replace('https://example.org/', '') || 'home']));
    const inventory = buildInventory(pages, { prefix: 'Acme', routeKeyByUrl });
    assert.deepEqual(inventory.forms.map((form) => [form.codeName, form.placement, form.pageCount]), [['AcmeNewsletterForm', 'site-wide', 4], ['AcmeContactForm', 'page', 1]]);
    assert.deepEqual(inventory.forms[1].routeKeys, ['contact']);
    assert.deepEqual(inventory.forms[0].fields.map((field) => field.name), ['FirstName', 'EmailAddress']);
    assert.deepEqual(inventory.excluded, [{ kind: 'search', occurrences: 4 }, { kind: 'consent', occurrences: 4 }, { kind: 'login', occurrences: 1 }]);
  });

  it('makes identifiers and labels the platform accepts', () => {
    assert.equal(cleanLabel(' Email Address: * '), 'Email Address');
    assert.equal(toIdentifier('E-mail address (work)'), 'EMailAddressWork');
    assert.equal(toIdentifier('123'), 'Field');
  });
});

describe('detect-forms (port)', () => {
  it('builds the supported fields of a form and marks a date field unsupported instead of approximating it', () => {
    const html = '<form><label for="n">Name</label><input id="n" name="n"><label for="d">Preferred date</label><input id="d" type="date" name="d"><button>Book</button></form>';
    const [form] = detectFormsInHtml(html, 'https://example.org/book');
    assert.equal(form.kind, 'data-entry');
    assert.deepEqual(form.fields.map((field) => [field.label, field.component, field.sourceType]), [['Name', 'Text', 'text'], ['Preferred date', null, 'date']]);
    assert.match(form.fields[1].unsupported!, /date picker/);
  });

  // thetasite.example: a Formspree trap the POC kept as a field, and an after-submit panel that named the form.
  it('leaves out a honeypot hidden by its wrapper and names the form from a visible heading', () => {
    const html = `<main><aside><h2>Drop me a line.</h2><p>Tell me what is on your mind.</p>
      <div class="wrap"><form action="https://formspree.io/f/x" method="post">
        <div class="contact-hp" aria-hidden="true"><label>Leave this field empty <input type="text" name="_gotcha" tabindex="-1" autocomplete="off"></label></div>
        <label for="n">Name</label><input id="n" name="name" required>
        <label for="e">Email</label><input id="e" type="email" name="email" required>
        <button type="submit">Send message</button>
        <p class="error" role="alert" hidden></p>
      </form>
      <div class="success" hidden><h2>Got it. I'll be in touch.</h2><p>Thanks for reaching out.</p></div></div></aside></main>`;
    const inventory = buildInventory([detectPage(html, 'https://example.org/contact')], { prefix: 'Acme', routeKeyByUrl: new Map([['https://example.org/contact', 'contact']]) });
    const [form] = inventory.forms;
    assert.deepEqual(form.fields.map((field) => field.name), ['Name', 'Email']);
    assert.equal(form.displayName, 'Drop me a line.');
    assert.equal(form.codeName, 'AcmeDropMeALine');
    assert.equal(form.region, 'aside');
    assert.equal(form.contextText.includes('Got it'), false);
    assert.match(form.contextText, /Tell me what is on your mind/);
  });

  it('names a form with a text area and no heading or server name a contact form', () => {
    const html = '<form><label for="m">Your message</label><textarea id="m" name="m"></textarea><input type="submit" value="Send"></form>';
    const inventory = buildInventory([detectPage(html, 'https://example.org/x')], { prefix: 'Acme' });
    assert.equal(inventory.forms[0].displayName, 'Contact form');
    assert.equal(inventory.forms[0].codeName, 'AcmeContactForm');
  });

  it('gives two forms with the same name distinct code names', () => {
    const one = '<form><label for="m">Message</label><textarea id="m" name="m"></textarea><button>Send</button></form>';
    const two = '<form><label for="qu">Question</label><textarea id="qu" name="question"></textarea><button>Ask</button></form>';
    const inventory = buildInventory([detectPage(one, 'https://example.org/a'), detectPage(two, 'https://example.org/b')], { prefix: 'Acme' });
    assert.deepEqual(inventory.forms.map((form) => form.codeName), ['AcmeContactForm', 'AcmeContactForm2']);
  });

  it('only counts Google documents under /forms as external forms, and records embedded ones', () => {
    const html = '<a href="https://docs.google.com/forms/d/e/1/viewform">Survey</a><iframe src="https://forms.office.com/r/abc" title="Feedback"></iframe>';
    assert.deepEqual(detectExternalForms(html, 'https://example.org/').map((link) => [link.host, link.label, link.embedded]), [
      ['docs.google.com', 'Survey', false], ['forms.office.com', 'Feedback', true],
    ]);
  });
});

describe('the HTML tree', () => {
  it('nests as a browser does: implied end tags, void and raw-text elements, entities', () => {
    const root = parseHtml('<p>One<p>Two <b>&amp; three</b><ul><li>a<li>b</ul><script>if (a < b) document.write("<form>")</script><input name=x value="1 &lt; 2">');
    const body = find(root, (node) => isElement(node, 'body'))!;
    assert.deepEqual(body.children.filter((node) => node.type === 'element').map((node) => node.tag), ['p', 'p', 'ul', 'script', 'input']);
    const items = body.children.find((node) => node.tag === 'ul')!.children.map((node) => textContent(node));
    assert.deepEqual(items, ['a', 'b']);
    assert.equal(find(root, (node) => isElement(node, 'form')), undefined);
    assert.equal(find(root, (node) => isElement(node, 'input'))!.attrs.get('value'), '1 < 2');
    assert.equal(textContent(body.children[1]), 'Two & three');
  });

  it('ignores a form inside an open form, so its controls belong to the outer one', () => {
    const root = parseHtml('<form id="outer"><form id="inner"><input name="a"></form><input name="b"></form>');
    const inputs: string[] = [];
    for (const name of ['a', 'b']) {
      const input = find(root, (node) => isElement(node, 'input') && node.attrs.get('name') === name)!;
      inputs.push(ancestors(input).find((node) => node.tag === 'form')!.attrs.get('id')!);
    }
    assert.deepEqual(inputs, ['outer', 'outer']);
  });
});
