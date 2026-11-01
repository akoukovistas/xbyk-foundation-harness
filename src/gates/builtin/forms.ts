// The forms gate (POC Invoke-FormsGate, scripts/modules/gates.psm1 @ e30db6e): each spec form exists in Form Builder
// with the spec's fields, notifies no one the owner did not ask for, renders on its pages and stores a submission. The
// gate deletes the records it created, which is why it runs after smoke and before e2e.
//
// SQL reads what a browser cannot (the form's class definition, its notifications, the stored records); the browser
// half is gates/lib/form-submit.mjs, with Playwright from the workspace like the chrome gate.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { getPropertyValue, isPlainObject, psArray, psString, readJsonFile, writeJsonFile } from '../../core/json.ts';
import { roundTripTimestamp } from '../../core/journal.ts';
import { runNative } from '../../core/proc.ts';
import { getTailText } from '../../core/text.ts';
import { REPO_ROOT } from '../../packs/loader.ts';
import type { GateFinding, RunBuiltinGate } from '../../pipeline/contracts.ts';
import { quoteSqlName, quoteSqlString, runSql, sqlTargetForWorkspace, type SqlTarget } from '../../platform/sql/index.ts';
import { readWorkspaceSecret } from '../../workspace/secrets.ts';
import { finishGate, newGateFinding, newGateResult, readGateSpec, readGateWorkspaceInfo } from './common.ts';

const COMMAND = 'forms gate (SQL + gates/lib/form-submit.mjs)';
export const FORM_SUBMIT_SCRIPT = path.join(REPO_ROOT, 'gates', 'lib', 'form-submit.mjs');

export interface DefinitionField {
  name: string;
  required: boolean;
}

const attributesOf = (tag: string) => new Map([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? '']));

/** Get-FormDefinitionField: the visitor-facing fields of a Form Builder form's class definition, in definition order. */
export function formDefinitionFields(classFormDefinition: string | null | undefined): DefinitionField[] {
  if (!classFormDefinition) return [];
  const fields: DefinitionField[] = [];
  for (const match of classFormDefinition.matchAll(/<field\b([^>]*)>/gi)) {
    const attributes = attributesOf(match[1]);
    if (attributes.get('ispk') === 'true' || attributes.get('system') === 'true') continue;
    const column = attributes.get('column') ?? '';
    if (['FormInserted', 'FormUpdated'].includes(column)) continue;
    fields.push({ name: column, required: attributes.get('allowempty') !== 'true' });
  }
  return fields;
}

interface SpecField {
  name: string;
  label: string;
  required: boolean;
}

const text = (value: unknown) => psString(value);

export const run: RunBuiltinGate = async (context) => {
  const { workspacePath, stageId, logPath } = context;
  const startedAt = roundTripTimestamp();
  const findings: GateFinding[] = [];
  const log: string[] = [];
  const spec = await readGateSpec(context.specPath);
  const formsBlock = getPropertyValue(spec, 'forms');
  const forms = psArray(getPropertyValue(formsBlock, 'items', [])).filter(isPlainObject);
  if (forms.length === 0) {
    await writeFile(logPath, 'The spec lists no forms.\n', 'utf8');
    return finishGate(context, newGateResult({ gate: 'forms', stageId, startedAt, command: COMMAND, logPath, findings }));
  }

  const info = await readGateWorkspaceInfo(workspacePath);
  const secret = await readWorkspaceSecret(workspacePath).catch(() => null);
  const target: SqlTarget = sqlTargetForWorkspace(info, secret);
  const database = text(info.databaseName);
  const query = async (sql: string) => (await runSql(target, sql, { database, logFile: `${logPath}.sql.log` })).rows;

  const primaryLanguage = text(getPropertyValue(spec, 'primaryLanguage'));
  const primaryChannel = psArray(getPropertyValue(spec, 'channels', [])).find((channel) => text(getPropertyValue(channel, 'portRole')) === 'primary');
  const origin = text(getPropertyValue(primaryChannel, 'origin')).replace(/\/+$/, '');
  const routes = psArray(getPropertyValue(spec, 'routes', []));
  const acceptance = psArray(getPropertyValue(spec, 'acceptance', [])).filter((item) => text(getPropertyValue(item, 'gate')) === 'forms');
  const followUpRelative = text(getPropertyValue(formsBlock, 'followUpDocument', 'docs/FORMS-FOLLOW-UP.md'));
  const followUpText = await readFile(path.join(workspacePath, ...followUpRelative.split('/')), 'utf8').catch(() => '');
  const placeholderEmail = text(getPropertyValue(formsBlock, 'placeholderEmail', 'placeholder@example.com'));
  const placeholderMode = text(getPropertyValue(formsBlock, 'notifications', 'placeholder')) !== 'briefed';
  const requirementOf = (checkPrefix: string, fallback: string) => {
    const match = acceptance.find((item) => text(getPropertyValue(item, 'check')).startsWith(checkPrefix));
    return match ? text(getPropertyValue(match, 'id')) : fallback;
  };

  for (const form of forms) {
    const codeName = text(form.codeName);
    const definitionRequirement = requirementOf(`formFields(${codeName})`, `Form ${codeName} exists with the spec's fields`);
    const submitRequirement = requirementOf(`formSubmits(${codeName})`, `Form ${codeName} renders and stores a submission`);
    const rows = await query(`SELECT f.FormID, f.FormSubmitButtonText, c.ClassFormDefinition, c.ClassTableName
FROM CMS_Form f JOIN CMS_Class c ON c.ClassID = f.FormClassID WHERE f.FormName = ${quoteSqlString(codeName)}`);
    if (rows.length === 0) {
      const existing = (await query('SELECT FormName FROM CMS_Form')).map((row) => text(row.FormName));
      findings.push(newGateFinding(definitionRequirement, 'blocker',
        `No Form Builder form named ${codeName} exists. Forms in the database: ${existing.length > 0 ? existing.join(', ') : 'none'}.`,
        'Management MCP get_form / list_forms; SELECT FormName FROM CMS_Form'));
      continue;
    }
    const row = rows[0];
    const actual = formDefinitionFields(text(row.ClassFormDefinition));
    const expected: SpecField[] = psArray(form.fields).filter(isPlainObject).map((field) => ({ name: text(field.name), label: text(field.label), required: field.required === true }));
    const actualNames = actual.map((field) => field.name);
    const expectedNames = expected.map((field) => field.name);
    let missing = expected.filter((field) => !actualNames.includes(field.name)).map((field) => field.name);
    const extra = actualNames.filter((name) => !expectedNames.includes(name));
    const notRequired = expected.filter((field) => field.required && actualNames.includes(field.name) && !actual.find((a) => a.name === field.name)!.required).map((field) => field.name);
    log.push(`${codeName} fields: ${actualNames.join(', ')} (expected ${expectedNames.join(', ')})`);
    // A field the builder could not create and handed to the owner in the follow-up document is recorded, not failed.
    const handedOver = missing.filter((name) => {
      const label = expected.find((field) => field.name === name)?.label ?? '';
      return followUpText !== '' && (followUpText.includes(name) || (label !== '' && followUpText.includes(label)));
    });
    if (handedOver.length > 0) {
      findings.push(newGateFinding(definitionRequirement, 'minor', `Form ${codeName} was built without ${handedOver.join(', ')}, which ${followUpRelative} hands to the owner.`, `Management MCP get_form ${codeName}; ${followUpRelative}`));
      missing = missing.filter((name) => !handedOver.includes(name));
    }
    if (missing.length > 0 || extra.length > 0 || notRequired.length > 0) {
      const problems: string[] = [];
      if (missing.length > 0) problems.push(`missing ${missing.join(', ')}`);
      if (extra.length > 0) problems.push(`not in the source: ${extra.join(', ')}`);
      if (notRequired.length > 0) problems.push(`required in the source but optional here: ${notRequired.join(', ')}`);
      findings.push(newGateFinding(definitionRequirement, 'blocker', `Form ${codeName} has fields ${actualNames.join(', ')}: ${problems.join('; ')}.`, `Management MCP get_form ${codeName}`));
    } else if (actualNames.join(',') !== expectedNames.join(',')) {
      findings.push(newGateFinding(definitionRequirement, 'minor', `Form ${codeName} has the right fields in a different order: ${actualNames.join(', ')}.`, `Management MCP get_form ${codeName}`));
    }
    const submitText = text(form.submitText);
    if (submitText && text(row.FormSubmitButtonText).trim() !== submitText) {
      findings.push(newGateFinding(definitionRequirement, 'blocker', `Form ${codeName} submit button text is '${text(row.FormSubmitButtonText)}'; the source says '${submitText}'.`, `Management MCP update_form ${codeName}`));
    }

    const formId = Number(row.FormID);
    if (placeholderMode) {
      const notificationRequirement = requirementOf('formNotifications()', 'Each form notifies only the disabled placeholder recipient');
      const recipients = await query(`SELECT n.NotificationEmailDisplayName AS Notification, u.UserName, u.Email, u.UserEnabled
FROM CMS_NotificationEmailForm nf
JOIN CMS_NotificationEmail n ON n.NotificationEmailID = nf.NotificationEmailFormNotificationEmailID
LEFT JOIN CMS_NotificationEmailUser nu ON nu.NotificationEmailUserNotificationEmailID = n.NotificationEmailID
LEFT JOIN CMS_User u ON u.UserID = nu.NotificationEmailUserUserID
WHERE nf.NotificationEmailFormFormID = ${formId}`);
      const triggers = await query(`SELECT TriggerDisplayName FROM CMS_ObjectWorkflowTrigger WHERE TriggerTargetObjectID = ${formId} AND TriggerTargetObjectType LIKE '%form%'`);
      const problems: string[] = [];
      if (recipients.length === 0) problems.push('no form submission notification is linked to it');
      const real = recipients.filter((r) => r.Email !== null && r.Email !== undefined && text(r.Email) !== '' && text(r.Email) !== placeholderEmail).map((r) => `${text(r.UserName)} <${text(r.Email)}>`);
      if (real.length > 0) problems.push(`it notifies an address other than the placeholder: ${real.join(', ')}`);
      if (recipients.length > 0 && !recipients.some((r) => text(r.Email) === placeholderEmail)) problems.push(`no recipient has the placeholder address ${placeholderEmail}`);
      const enabled = recipients.filter((r) => text(r.Email) === placeholderEmail && (r.UserEnabled === true || r.UserEnabled === 1)).map((r) => text(r.UserName));
      if (enabled.length > 0) problems.push(`the placeholder user ${enabled.join(', ')} is enabled, so notifications would be sent to a fake address`);
      if (triggers.length > 0) problems.push(`${triggers.length} automation trigger(s): ${triggers.map((t) => text(t.TriggerDisplayName)).join(', ')}`);
      if (problems.length > 0) {
        findings.push(newGateFinding(notificationRequirement, 'blocker', `Form ${codeName}: ${problems.join('; ')}.`, `Notifications application (form submission notifications for ${codeName}); Automation application`));
      }
    }

    const urls = psArray(form.routeKeys).map((routeKey) => {
      const route = routes.find((r) => text(getPropertyValue(r, 'routeKey')) === text(routeKey));
      const routePath = route ? text(getPropertyValue(getPropertyValue(route, 'variants'), `${primaryLanguage}.path`)) : '';
      return routePath ? `${origin}${routePath}` : '';
    }).filter(Boolean);
    if (urls.length === 0) {
      findings.push(newGateFinding(submitRequirement, 'blocker', `None of ${codeName}'s pages (${psArray(form.routeKeys).map(text).join(', ')}) is a route in the spec.`, 'stage-spec forms.items[].routeKeys'));
      continue;
    }
    const tableName = text(row.ClassTableName);
    const identity = text((await query(`SELECT c.name AS N FROM sys.identity_columns c WHERE c.object_id = OBJECT_ID(${quoteSqlString(tableName)})`))[0]?.N);
    const table = quoteSqlName(tableName);
    const key = quoteSqlName(identity);
    const maxBefore = Number((await query(`SELECT ISNULL(MAX(${key}), 0) AS N FROM ${table}`))[0]?.N ?? 0);
    const formFile = `${logPath}.${codeName}.form.json`;
    const resultFile = `${logPath}.${codeName}.result.json`;
    const browserLog = `${logPath}.${codeName}.browser.log`;
    await writeJsonFile(formFile, form);
    const args = [FORM_SUBMIT_SCRIPT, '--workspace', workspacePath, '--form', formFile, '--out', resultFile, ...urls.flatMap((url) => ['--url', url])];
    const browserRun = await runNative(process.execPath, args, { cwd: workspacePath, logFile: browserLog, timeoutMs: 10 * 60_000 });
    let browser: Record<string, unknown> | null = null;
    if (browserRun.exitCode === 0) {
      const parsed = await readJsonFile(resultFile).catch(() => null);
      browser = isPlainObject(parsed) ? parsed : null;
    }
    if (!browser) {
      findings.push(newGateFinding(submitRequirement, 'blocker', `The browser check did not run: ${await getTailText(browserLog, 15)}`, `node ${args.join(' ')}`));
      continue;
    }
    const added = Number((await query(`SELECT COUNT(*) AS N FROM ${table} WHERE ${key} > ${maxBefore}`))[0]?.N ?? 0);
    if (added > 0) await query(`DELETE FROM ${table} WHERE ${key} > ${maxBefore}`);
    log.push(`${codeName} browser: ${JSON.stringify(browser)}; records added ${added} (deleted)`);
    for (const page of psArray(browser.pages).filter(isPlainObject)) {
      if (page.rendered !== true) {
        const detail = page.error ? text(page.error) : `${text(page.matchedFields)} of ${expected.length} fields found in one <form> (HTTP ${text(page.status)})`;
        findings.push(newGateFinding(submitRequirement, 'blocker', `${codeName} does not render on ${text(page.url)}: ${detail}.`, `open ${text(page.url)}`));
      } else if (submitText && page.submitText && text(page.submitText).trim() !== submitText) {
        findings.push(newGateFinding(submitRequirement, 'blocker', `${codeName}'s button on ${text(page.url)} reads '${text(page.submitText)}'; the source says '${submitText}'.`, `open ${text(page.url)}`));
      }
    }
    const submit = isPlainObject(browser.submit) ? browser.submit : null;
    if (submit) {
      if (added < 1) {
        const why: string[] = [];
        if (psArray(submit.fillProblems).length > 0) why.push(`fill: ${psArray(submit.fillProblems).map(text).join('; ')}`);
        if (psArray(submit.validationErrors).length > 0) why.push(`validation: ${psArray(submit.validationErrors).map(text).join('; ')}`);
        findings.push(newGateFinding(submitRequirement, 'blocker', `Submitting ${codeName} with valid values on ${text(submit.url)} stored no ${tableName} record. ${why.join(' ')}`.trim(), `open ${text(submit.url)}, fill every field, submit; SELECT COUNT(*) FROM ${tableName}`));
      } else if (submit.formUnchanged === true) {
        findings.push(newGateFinding(submitRequirement, 'blocker', `${codeName} stored the record but the page did not change after submit: no after-submit message replaced the form on ${text(submit.url)}.`, `open ${text(submit.url)} and submit`));
      }
    }
  }

  const followUpRequirement = requirementOf('formFollowUp()', "The owner's forms follow-up checklist exists");
  if (!followUpText) {
    findings.push(newGateFinding(followUpRequirement, 'blocker', `${followUpRelative} does not exist; the owner gets no list of what is left to do.`, `test -f ${followUpRelative}`));
  } else {
    const mentions: string[] = [];
    if (placeholderMode) mentions.push(placeholderEmail);
    for (const form of forms) {
      for (const field of psArray(form.unsupportedFields)) mentions.push(text(getPropertyValue(field, 'label')));
      if (text(getPropertyValue(form, 'captcha', 'none')) !== 'none') mentions.push('reCAPTCHA');
    }
    for (const link of psArray(getPropertyValue(formsBlock, 'external', []))) mentions.push(text(getPropertyValue(link, 'host')));
    const lower = followUpText.toLowerCase();
    const absent = [...new Set(mentions)].filter((mention) => mention && !lower.includes(mention.toLowerCase()));
    if (absent.length > 0) {
      findings.push(newGateFinding(followUpRequirement, 'blocker', `${followUpRelative} does not mention: ${absent.join('; ')}.`, `cat ${followUpRelative}`));
    }
  }

  await writeFile(logPath, `${log.join('\n')}\n`, 'utf8');
  return finishGate(context, newGateResult({ gate: 'forms', stageId, startedAt, command: COMMAND, logPath, findings }));
};
