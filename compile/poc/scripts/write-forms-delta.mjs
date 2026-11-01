#!/usr/bin/env node
// Phase G7 - stage 07's delta, written from the forms inventory instead of by a model.
//
// Stages 03-06 get their delta from a spec-writer session because they need judgement (slug policy, a reuse plan).
// Forms need none: what to build is exactly what detect-forms.mjs read off the pages, and a model asked to describe a
// form tends to "improve" it - a phone field nobody had, a consent box the source never showed. So this script
// renders the same stage-delta-response a P5 session would, and assemble-stage.mjs merges it like any other.
//
// What the build cannot finish is handed to a person, not guessed: a field Form Builder has no component for, the
// real notification recipients, reCAPTCHA keys, an externally hosted form. The supported part of every form is still
// built; the rest is listed in `forms.followUps` and the builder writes it up in docs/FORMS-FOLLOW-UP.md. Without a
// forms brief (inputs/FORMS-BRIEF.md) every form notifies one obviously fake, disabled recipient whose address is
// PLACEHOLDER_EMAIL, so the wiring exists and the address is the one thing to change.
//
// Output: the response file (default <run>/spec/responses/P5-07.json).

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { exists, readJson, writeJson } from './lib/io.mjs'

const OPTIONS = {
  run: { describe: 'Run directory', required: true, placeholder: 'dir' },
  forms: { describe: 'FORMS.json (default <run>/discovery/FORMS.json)', placeholder: 'file' },
  brief: { describe: 'Owner forms brief, markdown (default <run>/inputs/FORMS-BRIEF.md when it exists)', placeholder: 'file' },
  previous: { describe: 'The previous stage-spec.json, whose invariants carry forward', placeholder: 'file' },
  out: { describe: 'Response file (default <run>/spec/responses/P5-07.json)', placeholder: 'file' },
}

const META = {
  usage: 'node ingest/scripts/write-forms-delta.mjs --run <runDir> [--brief FORMS-BRIEF.md]',
  description: 'Write stage 07 (forms) as a stage-delta response from the forms inventory and the owner brief.',
  examples: ['node ingest/scripts/write-forms-delta.mjs --run runs/20261028-173019-districtsite-org'],
}

export const FORMS_DOCUMENT = 'forms.md'
export const FOLLOW_UP_DOCUMENT = 'docs/FORMS-FOLLOW-UP.md'
// example.com is reserved (RFC 2606): mail to it is never delivered, so a placeholder left in place cannot reach a
// stranger the way a made-up domain could.
export const PLACEHOLDER_EMAIL = 'placeholder@example.com'
export const PLACEHOLDER_USER = 'forms-placeholder'

const cell = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()

function fieldTable (fields) {
  const rows = fields.map((field) => `| \`${field.name}\` | ${cell(field.label)} | ${field.component} | ${field.required ? 'yes' : 'no'} | ${cell(field.placeholder)} | ${cell((field.options ?? []).map((option) => option.text).join('; '))} |`)
  return ['| Field name | Label | Form Builder component | Required | Placeholder | Options |', '| --- | --- | --- | --- | --- | --- |', ...rows].join('\n')
}

function placementText (form) {
  if (form.placement === 'site-wide') {
    return `site-wide: seen on ${form.pageCount} captured page(s) (${form.region} region), so it belongs to the shared layout, not to one page. Sample pages: ${form.routeKeys.map((key) => `\`${key}\``).join(', ')}.`
  }
  return `on ${form.routeKeys.length === 1 ? 'the page' : 'the pages'} ${form.routeKeys.map((key) => `\`${key}\``).join(', ')} (${form.region} region).`
}

/** Everything a person has to finish, one sentence each, in the order the follow-up document lists them. */
export function buildFollowUps ({ forms, skipped, external, brief }) {
  const followUps = []
  if (!brief) {
    followUps.push(`Notification recipients: every form notifies only the placeholder user "${PLACEHOLDER_USER}" (${PLACEHOLDER_EMAIL}, disabled, so nothing is sent). Add the real recipients in Notifications, then delete that user.`)
    followUps.push('Autoresponders and automation processes: none is set up; decide whether any form should answer the visitor.')
  }
  for (const form of forms) {
    for (const field of form.unsupported ?? []) {
      followUps.push(`${form.displayName}: the source's "${field.label}" field is ${field.unsupported}; it was not built. Add it with a custom form component or drop it.`)
    }
  }
  for (const form of skipped) {
    followUps.push(`${form.displayName}: none of its fields (${form.fields.map((field) => `"${field.label}"`).join(', ')}) has a Form Builder component, so the form was not built. Source: ${form.sourcePages[0]}.`)
  }
  const captcha = forms.filter((form) => form.captcha !== 'none')
  if (captcha.length > 0) {
    followUps.push(`reCAPTCHA: the source protects ${captcha.map((form) => form.displayName).join(', ')} with reCAPTCHA. Add the site's keys per website channel in Channel management, then add a reCAPTCHA field to ${captcha.length === 1 ? 'that form' : 'those forms'}.`)
  }
  for (const link of external) {
    followUps.push(`External form "${link.label}" (${link.url}) is hosted on ${link.host} and is still linked, not rebuilt. Decide whether to keep it there or rebuild it as a Form Builder form.`)
  }
  return followUps
}

export function renderFormsDocument ({ brand, forms, external, excluded, brief, followUps }) {
  const lines = [
    '# Forms',
    '',
    `${brand}'s data-entry forms, read from the captured pages. This document is the field list: build every field it names and no other, with the label, component and required flag it gives.`,
    '',
    '## Decisions',
    '',
    '- **Form Builder forms.** Each form is a Form Builder form (Forms application), created through the Management MCP `Form` tools (`create_form`, `create_form_field`), so editors can change it later. No form posts to a custom controller or writes `BizFormItem` itself; an earlier stage\'s hand-rolled form handler is replaced, not kept beside the real form.',
    '- **Build what is supported, hand over the rest.** A field the build cannot create (no Form Builder component, or a field type `list_form_available_field_types` does not offer) does not stop the form: create every other field, and list the missing one in `docs/FORMS-FOLLOW-UP.md`. Never approximate it with a different component.',
    '- **Displayed with the Form widget.** A site-wide form is rendered in the shared layout with `RenderStandaloneWidgetAsync` / `<standalone-widget>` (`SystemComponentIdentifiers.FORM_WIDGET_IDENTIFIER`). A page form goes in the Page Builder zone where the source shows it, or is rendered by that page\'s template when the page has no zone there.',
    '- **After submit.** A message in place of the form (`FormAfterSubmitModeConstants.DISPLAY_MESSAGE`). The source\'s own thank-you text was not observed (live forms are never submitted during a crawl), so write one short sentence in the site\'s voice that says what happens next; never placeholder text.',
    brief
      ? '- **Notifications follow the owner\'s brief** (below). Anything the brief does not name stays off.'
      : `- **Placeholder notifications.** The owner has not named recipients. Each form gets a form submission notification whose only recipient is a placeholder administration user \`${PLACEHOLDER_USER}\` with the email address \`${PLACEHOLDER_EMAIL}\`, **disabled** (so nothing is sent) and holding only a role with View permission for Forms. Its subject says it is a placeholder. No other address appears anywhere, no autoresponder, no automation process.`,
    '- **Required.** "yes" means the source marks the field required (attribute, asterisk or "(required)"); "no" means it marks nothing visible, which on many sites only means validation happens on the server. Keep a "yes" field required; make a "no" field required only when the form cannot do its job without it (the email address of a sign-up).',
    '- **Look.** The forms look like the source: field height, border, radius, label treatment (visible or visually hidden), button colour and case. Style the Form Builder markup through its rendering configuration and the site stylesheet; do not fork the system Form widget.',
  ]
  if (excluded.length > 0) {
    lines.push(`- **Not forms for this stage:** ${excluded.map((entry) => `${entry.kind} (${entry.occurrences})`).join(', ')}. Search and listing filters belong to the search stage; cookie consent and log-in are out of scope.`)
  }
  for (const form of forms) {
    lines.push('', `## ${form.displayName} (\`${form.codeName}\`)`, '')
    lines.push(`- Placement: ${placementText(form)}`)
    if (form.heading) lines.push(`- Heading beside the form: "${cell(form.heading)}"`)
    if (form.contextText) lines.push(`- Copy around the form: "${cell(form.contextText)}"`)
    if (form.submitText) lines.push(`- Submit button text: "${cell(form.submitText)}" (set it on the form: \`update_form\` submit button text).`)
    lines.push(`- Source pages: ${form.sourcePages.join(', ')}`, '', fieldTable(form.fields))
    if ((form.unsupported ?? []).length > 0) {
      lines.push('', `Not built (follow-up): ${form.unsupported.map((field) => `"${field.label}" (${field.unsupported})`).join('; ')}.`)
    }
  }
  lines.push('', '## Follow-up for the owner', '',
    `Write \`${FOLLOW_UP_DOCUMENT}\` for the person who takes the site over: one checklist item per line below, plus anything you could not build. Say plainly that \`${PLACEHOLDER_EMAIL}\` is a placeholder that must be replaced. The hand-over package carries this file.`, '',
    ...followUps.map((item) => `- ${item}`))
  if (brief) lines.push('', '## Owner brief', '', brief.trim())
  return `${lines.join('\n')}\n`
}

export function buildAcceptance ({ forms, external, brief, followUps }) {
  const acceptance = []
  for (const form of forms) {
    const fieldList = form.fields.map((field) => `${field.name} (${field.component}${field.required ? ', required' : ''})`).join(', ')
    acceptance.push({
      text: `Form Builder form ${form.codeName} ("${form.displayName}") exists with the fields ${fieldList}, in that order${form.submitText ? `, and the submit button text "${form.submitText}"` : ''}; a field missing from it is listed in ${FOLLOW_UP_DOCUMENT} with the reason.`,
      gate: 'forms',
      check: `formFields(${form.codeName})==[${form.fields.map((field) => field.name).join(',')}]`,
      severity: 'blocker',
    })
    acceptance.push({
      text: `${form.displayName} renders with the Form widget on ${form.placement === 'site-wide' ? `every page that shows it in the source (checked on ${form.routeKeys.join(', ')})` : form.routeKeys.join(', ')}, and a submission with valid values is stored as a ${form.codeName} record and answered with the after-submit message.`,
      gate: 'forms',
      check: `formSubmits(${form.codeName})`,
      severity: 'blocker',
    })
  }
  acceptance.push(brief
    ? { text: 'Every notification email, autoresponder and recipient the owner brief names is configured on the form it names, and nothing the brief does not name is.', gate: 'judge', severity: 'blocker' }
    : { text: `Every form has a form submission notification whose only recipient is the disabled placeholder user ${PLACEHOLDER_USER} (${PLACEHOLDER_EMAIL}); no form has an autoresponder or an automation process, and no other email address is configured.`, gate: 'forms', check: 'formNotifications()==placeholder', severity: 'blocker' })
  acceptance.push(
    { text: `${FOLLOW_UP_DOCUMENT} exists and lists, as a checklist for the owner, every follow-up item in the spec (${followUps.length}) and anything else the build could not do; it names ${PLACEHOLDER_EMAIL} as a placeholder to replace.`, gate: 'forms', check: 'formFollowUp()', severity: 'blocker' },
    { text: 'No controller, endpoint or service stores form submissions itself (no `BizFormItem` insert, no form POST route); every form on the site is a Form Builder form shown by the Form widget, and an earlier hand-rolled form is removed.', gate: 'judge', severity: 'blocker' },
    { text: "Every after-submit message and every validation message is written copy in the site's voice: no resource key, template macro, placeholder or default system text is shown to a visitor.", gate: 'judge', severity: 'blocker' },
    { text: 'Each form looks like the source at desktop and mobile widths: field height, border and radius, label treatment, button colour and text case; the after-submit message replaces the form in the same place.', gate: 'runtime-judge', severity: 'blocker' },
    { text: 'The end-to-end suite submits every form once with valid values (asserting the after-submit message) and once empty (asserting a required-field message for each required field).', gate: 'e2e', severity: 'blocker' },
    { text: 'Every form field has an accessible name and the pages that show a form have no serious or critical accessibility violation.', gate: 'a11y', severity: 'blocker' },
    { text: 'The CI repository holds every form and its notification after serialization, and re-serializing changes nothing.', gate: 'ci-store', severity: 'blocker' },
  )
  if (external.length > 0) {
    acceptance.push({ text: `The externally hosted form${external.length === 1 ? '' : 's'} (${external.map((link) => link.url).join(', ')}) ${external.length === 1 ? 'is' : 'are'} still linked from the page${external.length === 1 ? '' : 's'} that link${external.length === 1 ? 's' : ''} to ${external.length === 1 ? 'it' : 'them'} in the source.`, gate: 'judge', severity: 'minor' })
  }
  return acceptance
}

export function buildFormsDelta ({ inventory, profile, previousSpec, brief }) {
  const detected = (inventory.forms ?? []).map((form) => ({
    ...form,
    fields: form.fields.filter((field) => field.component),
    unsupported: form.fields.filter((field) => !field.component),
  }))
  const forms = detected.filter((form) => form.fields.length > 0)
  const skipped = detected.filter((form) => form.fields.length === 0)
  const external = inventory.external ?? []
  const excluded = inventory.excluded ?? []
  const followUps = buildFollowUps({ forms, skipped, external, brief })
  const formsBlock = {
    items: forms.map((form) => ({
      codeName: form.codeName,
      displayName: form.displayName,
      placement: form.placement,
      routeKeys: form.routeKeys,
      ...(form.heading === undefined ? {} : { heading: form.heading }),
      ...(form.submitText === undefined ? {} : { submitText: form.submitText }),
      captcha: form.captcha,
      fields: form.fields.map(({ name, label, component, required, placeholder, options }) => ({
        name, label, component, required, ...(placeholder === undefined ? {} : { placeholder }), ...(options === undefined ? {} : { options }),
      })),
      ...(form.unsupported.length === 0 ? {} : { unsupportedFields: form.unsupported.map(({ name, label, sourceType, unsupported }) => ({ name, label, sourceType, reason: unsupported })) }),
    })),
    notifications: brief ? 'briefed' : 'placeholder',
    placeholderEmail: PLACEHOLDER_EMAIL,
    placeholderUser: PLACEHOLDER_USER,
    followUpDocument: FOLLOW_UP_DOCUMENT,
    followUps,
    external: external.map((link) => ({ url: link.url, host: link.host, label: link.label, routeKeys: link.routeKeys })),
  }
  const invariantsFromPreviousStages = (previousSpec?.invariantsFromPreviousStages ?? []).slice(0, 10)
  if (forms.length === 0) {
    return {
      schemaVersion: 1,
      kind: 'stage-delta-response',
      stageNumber: '07',
      documents: {},
      stageSpec: {
        enabled: false,
        disabledReason: skipped.length > 0
          ? `the ${skipped.length} data-entry form(s) found have no field Form Builder can build; they are listed in forms.followUps`
          : external.length > 0
            ? `no data-entry form was found on the captured pages; the ${external.length} externally hosted form(s) stay links`
            : 'no data-entry form was found on the captured pages',
        forms: formsBlock,
        acceptance: [{ text: 'Stage 07 is disabled because the crawl found no data-entry form to build.', gate: 'judge', severity: 'minor' }],
        invariantsFromPreviousStages,
        notes: [],
      },
    }
  }
  return {
    schemaVersion: 1,
    kind: 'stage-delta-response',
    stageNumber: '07',
    documents: { [FORMS_DOCUMENT]: renderFormsDocument({ brand: profile.brand, forms, external, excluded, brief, followUps }) },
    stageSpec: {
      enabled: true,
      forms: formsBlock,
      acceptance: buildAcceptance({ forms, external, brief, followUps }),
      invariantsFromPreviousStages,
      notes: [
        `Forms come from discovery/FORMS.json (detect-forms.mjs): ${forms.length} buildable data-entry form(s), ${skipped.length} not buildable, ${external.length} external.`,
        brief ? 'Notifications follow inputs/FORMS-BRIEF.md.' : `No forms brief was given, so notifications go to the disabled placeholder ${PLACEHOLDER_EMAIL} and autoresponders and automation are left off.`,
      ],
    },
  }
}

async function main () {
  const args = parseArgs(OPTIONS, META)
  const run = args.run
  const inventory = await readJson(args.forms ?? join(run, 'discovery', 'FORMS.json'))
  const profile = await readJson(join(run, 'site-profile.json'))
  const briefPath = args.brief ?? join(run, 'inputs', 'FORMS-BRIEF.md')
  const brief = await exists(briefPath) ? await readFile(briefPath, 'utf8') : undefined
  const previousSpec = args.previous === undefined ? undefined : await readJson(args.previous, undefined)
  const response = buildFormsDelta({ inventory, profile, previousSpec, brief })
  const out = args.out ?? join(run, 'spec', 'responses', 'P5-07.json')
  await writeJson(out, response)
  console.log(JSON.stringify({ out, enabled: response.stageSpec.enabled, forms: response.stageSpec.forms.items.length, followUps: response.stageSpec.forms.followUps.length, acceptance: response.stageSpec.acceptance.length, notifications: response.stageSpec.forms.notifications }))
}

if (isMain(import.meta.url)) await runMain(main)
