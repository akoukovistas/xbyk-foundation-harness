// Stage 07's delta writer (compile/poc/scripts/write-forms-delta.mjs, the POC's, pinned) on inventories from this
// repository's detector: the cases of the POC's ingest/test/forms.test.mjs (@ e30db6e) and the acceptance rows the
// forms gate reads.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildFormsDelta } from '../../compile/poc/scripts/write-forms-delta.mjs';
import { buildInventory, detectPage } from '../../src/forms/detect.ts';
import { CONTACT, WEBFORMS } from './fixtures.ts';

const profile = { prefix: 'Acme', brand: 'Acme' };
const contactInventory = buildInventory([detectPage(CONTACT, 'https://example.org/contact')], {
  prefix: 'Acme', routeKeyByUrl: new Map([['https://example.org/contact', 'contact']]),
});

describe('write-forms-delta', () => {
  it('notifies only the placeholder recipient when there is no brief, and lists what a person must finish', () => {
    const delta = buildFormsDelta({ inventory: contactInventory, profile, previousSpec: { invariantsFromPreviousStages: ['A-02-01'] } });
    const spec = delta.stageSpec;
    assert.equal(spec.enabled, true);
    assert.equal(spec.forms.notifications, 'placeholder');
    assert.equal(spec.forms.placeholderEmail, 'placeholder@example.com');
    assert.equal(spec.forms.placeholderUser, 'forms-placeholder');
    assert.equal(spec.forms.followUpDocument, 'docs/FORMS-FOLLOW-UP.md');
    assert.ok(spec.acceptance.length >= 10, `${spec.acceptance.length} acceptance rows`);
    const checks = spec.acceptance.map((item) => item.check).filter(Boolean);
    assert.deepEqual(checks, ['formFields(AcmeContactForm)==[HowShouldWeReply,YourName,Topic,Message]', 'formSubmits(AcmeContactForm)', 'formNotifications()==placeholder', 'formFollowUp()']);
    for (const gate of ['forms', 'judge', 'runtime-judge', 'e2e', 'a11y', 'ci-store']) assert.ok(spec.acceptance.some((item) => item.gate === gate), gate);
    assert.equal(spec.acceptance.find((item) => item.text.includes('externally hosted'))?.severity, 'minor');
    assert.match(delta.documents['forms.md'], /Placeholder notifications/);
    assert.ok(spec.forms.followUps.some((item) => item.includes('placeholder@example.com')));
    assert.ok(spec.forms.followUps.some((item) => item.includes('acme.typeform.com')));
    assert.deepEqual(spec.invariantsFromPreviousStages, ['A-02-01']);
    assert.equal(spec.forms.external[0].host, 'acme.typeform.com');
  });

  it('hands notifications to the judge when the owner briefed them', () => {
    const delta = buildFormsDelta({ inventory: contactInventory, profile, brief: 'Send contact form submissions to the web team.' });
    assert.equal(delta.stageSpec.forms.notifications, 'briefed');
    assert.ok(!delta.stageSpec.acceptance.some((item) => item.check === 'formNotifications()==placeholder'));
    assert.ok(delta.stageSpec.acceptance.some((item) => item.gate === 'judge' && /owner brief names/.test(item.text)));
    assert.ok(!delta.stageSpec.forms.followUps.some((item) => item.includes('placeholder@example.com')));
    assert.match(delta.documents['forms.md'], /## Owner brief\n\nSend contact form/);
  });

  it('builds the supported fields of a form and hands the unsupported ones over', () => {
    const html = '<form><label for="n">Name</label><input id="n" name="n"><label for="d">Preferred date</label><input id="d" type="date" name="d"><button>Book</button></form>';
    const inventory = buildInventory([detectPage(html, 'https://example.org/book')], { prefix: 'Acme' });
    const delta = buildFormsDelta({ inventory, profile });
    const form = delta.stageSpec.forms.items[0];
    assert.deepEqual(form.fields.map((field) => field.name), ['Name']);
    assert.deepEqual(form.unsupportedFields!.map((field) => [field.label, field.sourceType]), [['Preferred date', 'date']]);
    assert.ok(delta.stageSpec.forms.followUps.some((item) => item.includes('"Preferred date"') && item.includes('date picker')));
    assert.match(delta.documents['forms.md'], /Not built \(follow-up\): "Preferred date"/);
  });

  it('asks for the reCAPTCHA keys instead of building a reCAPTCHA field', () => {
    const inventory = buildInventory([detectPage(WEBFORMS, 'https://example.org/')], { prefix: 'Acme' });
    const delta = buildFormsDelta({ inventory, profile });
    assert.equal(delta.stageSpec.forms.items[0].captcha, 'recaptcha');
    assert.ok(delta.stageSpec.forms.followUps.some((item) => item.startsWith('reCAPTCHA:')));
  });

  it('disables the stage when no data-entry form was found, or none has a buildable field', () => {
    const none = buildFormsDelta({ inventory: { forms: [], external: [], excluded: [] }, profile });
    assert.equal(none.stageSpec.enabled, false);
    assert.match(none.stageSpec.disabledReason!, /no data-entry form/);
    const datesOnly = buildInventory([detectPage('<form><label for="d">Date</label><input id="d" type="date" name="d"><button>Go</button></form>', 'https://example.org/d')], { prefix: 'Acme' });
    const skipped = buildFormsDelta({ inventory: datesOnly, profile });
    assert.equal(skipped.stageSpec.enabled, false);
    assert.match(skipped.stageSpec.disabledReason!, /no field Form Builder can build/);
    assert.ok(skipped.stageSpec.forms.followUps.some((item) => item.includes('was not built')));
  });
});
