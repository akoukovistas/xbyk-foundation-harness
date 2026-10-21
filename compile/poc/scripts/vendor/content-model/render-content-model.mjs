#!/usr/bin/env node
// Self-contained static quality-overview renderer for design-content-model.
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const [, , modelArgument, outputArgument] = process.argv
if (!modelArgument) {
  console.error('Usage: node render-content-model.mjs <content-model.json> [output.html]')
  process.exitCode = 2
} else {
  const modelPath = resolve(modelArgument)
  const outputPath = resolve(outputArgument ?? join(dirname(modelPath), 'CONTENT-MODEL-OVERVIEW.html'))
  const model = JSON.parse(await readFile(modelPath, 'utf8'))
  const [validation, review] = await Promise.all([
    readJsonIfPresent(join(dirname(modelPath), 'VALIDATION.json')),
    readJsonIfPresent(join(dirname(modelPath), 'CONTENT-MODEL-REVIEW.json')),
  ])
  await writeFile(outputPath, render(model, { validation, review }), 'utf8')
  console.log(JSON.stringify({ success: true, output: outputPath, contentTypes: model.contentTypes?.length ?? 0, relationships: model.relationships?.length ?? 0 }))
}

function render(model, sidecars) {
  const types = array(model.contentTypes)
  const reusableTypes = types.filter((type) => type.useFor === 'Reusable content')
  const pageTypes = types.filter((type) => type.useFor === 'Pages')
  const schemas = array(model.reusableFieldSchemas)
  const taxonomies = array(model.taxonomies)
  const relationships = array(model.relationships)
  const builder = model.pageBuilder ?? {}
  const templates = array(builder.templates)
  const sections = array(builder.sections)
  const widgets = array(builder.widgets)
  const directFields = types.reduce((count, type) => count + array(type.fields).length, 0)
  const validation = sidecars.validation ?? model.validation ?? {}
  const validationStatus = validation.valid === false ? 'Invalid' : validation.valid === true ? 'Valid' : 'Not recorded'
  const findings = array(validation.findings)
  const requirements = model.requirements ?? {}
  const summary = [
    ['Content types', String(types.length)],
    ['Reusable / page types', `${reusableTypes.length} / ${pageTypes.length}`],
    ['Direct fields defined', String(directFields)],
    ['Reusable field schemas', String(schemas.length)],
    ['Taxonomies / relationships', `${taxonomies.length} / ${relationships.length}`],
    ['PB templates / sections / widgets', `${templates.length} / ${sections.length} / ${widgets.length}`],
    ['Validation', `${validationStatus}${findings.length ? ` — ${findings.length} finding${findings.length === 1 ? '' : 's'}` : ''}`],
  ]

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Content model quality overview</title><style>
:root{color-scheme:dark;--bg:#0c1520;--panel:#162536;--panel-2:#1c2d40;--line:#38536e;--text:#f1f6fc;--muted:#aebfd1;--cyan:#45d5f4;--good:#78e3a4;--warn:#ffd365;--bad:#ff8b85}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}header{background:#18263b;border-bottom:1px solid var(--line)}.header-inner,main{width:min(1440px,calc(100% - 36px));margin:auto}.header-inner{padding:20px 0 18px}h1{font-size:20px;margin:0 0 5px}.subtitle,.muted{color:var(--muted);font-size:12px}.toolbar{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:18px 0 10px;position:sticky;top:0;background:linear-gradient(var(--bg) 85%,transparent);z-index:2}.filters{display:flex;gap:7px;flex-wrap:wrap}.filter{border:1px solid var(--line);border-radius:5px;background:transparent;color:var(--text);font-size:11px;padding:5px 8px;cursor:pointer}.filter.active{border-color:var(--cyan);background:#12374a}.search{width:min(330px,100%);background:#122033;border:1px solid var(--line);color:var(--text);border-radius:5px;padding:7px 9px}.summary{display:grid;grid-template-columns:minmax(0,1fr);margin-bottom:10px}.panel{background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--cyan);border-radius:6px;overflow:hidden}.panel>header{background:transparent;border:0;padding:12px 14px}.panel h2{margin:0;font-size:15px}.body{padding:0 14px 14px}.metrics{width:100%;border-collapse:collapse;font-size:11px}.metrics td{padding:5px 0;border-top:1px solid #294159}.metrics td:last-child{text-align:right;color:#fff;font-weight:700}.good{color:var(--good)!important}.warn{color:var(--warn)!important}.bad{color:var(--bad)!important}.guide{border:1px solid var(--line);border-radius:5px;background:#112235;padding:10px 12px;margin:10px 0 18px;font-size:12px}.guide strong{color:var(--cyan)}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}.model-section{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:14px}.model-section h2{font-size:15px;margin:0 0 10px;color:#fff}.model-section h3{font-size:13px;margin:18px 0 8px;color:var(--cyan)}details{border:1px solid var(--line);border-radius:5px;background:#102033;margin:6px 0}summary{cursor:pointer;padding:8px 10px;list-style:none}summary::-webkit-details-marker{display:none}summary:after{content:'+';float:right;color:var(--cyan);font-weight:700}details[open]>summary:after{content:'−'}.type-card>summary{display:flex;gap:8px;align-items:center}.type-title{font-weight:700;color:#fff}.badge{border:1px solid #47647f;border-radius:999px;padding:1px 6px;color:#b7d1e9;font-size:9px}.field-count{font-size:10px;color:var(--muted)}.details-body{border-top:1px solid var(--line);padding:9px 10px}.purpose{color:var(--muted);margin:0 0 8px}.field{background:#0c1928;border-color:#2c4660;margin:7px 0}.field>summary{display:flex;align-items:center;gap:6px;font-size:12px}.field-name{font-weight:650;color:#fff}.data-type{color:var(--cyan);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10px}.field-body{border-top:1px solid #294159;padding:8px 10px;color:var(--muted);font-size:11px}.field-body p{margin:0 0 7px}.field-meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:5px 14px}.field-meta b{color:#d6e5f4}.property-list{margin:0;padding-left:17px;color:var(--muted);font-size:11px}.relationship{padding:9px 10px;background:#102033;border:1px solid var(--line);border-radius:5px;margin:6px 0}.relationship strong{color:#fff}.arrow{color:var(--cyan);padding:0 4px}.relation-meta{margin:5px 0 0;color:var(--muted);font-size:11px}.delivery-card,.taxonomy-card{padding:9px 10px;border:1px solid var(--line);border-radius:5px;background:#102033;margin:6px 0}.delivery-card strong,.taxonomy-card strong{color:#fff}.delivery-card p,.taxonomy-card p{margin:4px 0 0;color:var(--muted);font-size:11px}.full{grid-column:1/-1}.hidden{display:none!important}.empty{color:var(--muted);font-size:12px}@media(max-width:800px){.grid{grid-template-columns:1fr}.toolbar{align-items:stretch;flex-direction:column}.search{width:100%}.header-inner,main{width:min(100% - 24px,1440px)}}
</style></head><body>
<header><div class="header-inner"><h1>${escapeHtml(model.requirements?.projectName ?? 'Content model quality overview')}</h1><div class="subtitle">Native structured model, rendered for implementation review. Expand a card to inspect every explicitly authored field and configuration.</div></div></header>
<main><div class="toolbar"><div class="filters"><button class="filter active" data-filter="all">Everything</button><button class="filter" data-filter="reusable">Reusable content</button><button class="filter" data-filter="page">Page types</button><button class="filter" data-filter="schema">Reusable schemas</button><button class="filter" data-filter="relationship">Relationships</button><button class="filter" data-filter="delivery">Page Builder</button><button class="filter" data-filter="taxonomy">Taxonomies</button><button class="filter" data-filter="decision">Assumptions &amp; questions</button></div><input class="search" id="search" type="search" placeholder="Filter types, fields, data types"></div>
<section class="summary"><section class="panel"><header><h2>Proposed content model</h2><div class="muted">Machine-readable model, validation, and review-ready technical definitions</div></header><div class="body"><table class="metrics">${summary.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td class="${validationClass(label, validationStatus)}">${escapeHtml(value)}</td></tr>`).join('')}</table></div></section></section>
<section class="guide"><strong>Quality reading guide</strong> This overview distinguishes what is explicitly defined from what remains an implementation decision. Fields expose type, requiredness, localization, selectors, validation, and editor guidance; relationships expose cardinality and rationale; validation is structural only.</section>
<div class="grid"><section class="model-section" data-category="reusable page"><h2>Content types</h2><h3>Reusable content types</h3>${renderTypeList(reusableTypes, 'Reusable')}<h3>Page types</h3>${renderTypeList(pageTypes, 'Page')}</section><section class="model-section" data-category="schema"><h2>Reusable field schemas</h2>${renderSchemas(schemas)}</section><section class="model-section" data-category="relationship"><h2>Relationships</h2>${renderRelationships(relationships)}</section><section class="model-section" data-category="delivery"><h2>Page Builder / delivery</h2>${renderDelivery(templates, sections, widgets)}</section><section class="model-section" data-category="taxonomy"><h2>Taxonomies</h2>${renderTaxonomies(taxonomies)}</section><section class="model-section" data-category="decision"><h2>Assumptions, exclusions, and open decisions</h2>${renderDecisions(requirements, model, sidecars.review)}</section><section class="model-section full" data-category="validation"><h2>Validation</h2>${renderValidation(validationStatus, findings, validation)}</section></div></main>
<script>const buttons=[...document.querySelectorAll('.filter')],search=document.querySelector('#search');let active='all';function apply(){const q=search.value.trim().toLowerCase();document.querySelectorAll('.model-section').forEach(section=>{const category=section.dataset.category||'';const categoryMatches=active==='all'||category.split(' ').includes(active);const text=section.textContent.toLowerCase();section.classList.toggle('hidden',!categoryMatches||!!q&&!text.includes(q))});document.querySelectorAll('.type-card').forEach(card=>card.classList.toggle('hidden',!!q&&!card.dataset.search.includes(q)))}buttons.forEach(button=>button.addEventListener('click',()=>{active=button.dataset.filter;buttons.forEach(x=>x.classList.toggle('active',x===button));apply()}));search.addEventListener('input',apply)</script>
</body></html>`
}

function renderTypeList(types, kind) {
  if (types.length === 0) return '<p class="empty">No explicitly defined types.</p>'
  return types.map((type) => {
    const fields = array(type.fields)
    const search = [type.name, type.displayName, type.purpose, ...fields.flatMap((field) => [field.name, field.displayName, field.dataType, field.description])].join(' ').toLowerCase()
    return `<details class="type-card" data-search="${escapeHtml(search)}"><summary><span class="type-title">${escapeHtml(type.displayName ?? type.name)}</span><span class="badge">${escapeHtml(kind)}</span><span class="field-count">${fields.length} direct field${fields.length === 1 ? '' : 's'}</span></summary><div class="details-body"><p class="purpose">${escapeHtml(type.purpose ?? 'Purpose not explicitly defined.')}</p>${type.name ? `<p class="muted">Technical name: <code>${escapeHtml(type.name)}</code></p>` : ''}${array(type.reusableFieldSchemas).length ? `<p class="muted">Includes schemas: ${escapeHtml(array(type.reusableFieldSchemas).join(', '))}</p>` : ''}${fields.length ? fields.map(renderField).join('') : '<p class="empty">No direct fields explicitly defined.</p>'}</div></details>`
  }).join('')
}

function renderSchemas(schemas) {
  if (schemas.length === 0) return '<p class="empty">No reusable field schemas explicitly defined.</p>'
  return schemas.map((schema) => `<details class="type-card" data-search="${escapeHtml([schema.name, schema.purpose, ...array(schema.fields).flatMap((field) => [field.name, field.displayName, field.dataType])].join(' ').toLowerCase())}"><summary><span class="type-title">${escapeHtml(schema.name)}</span><span class="badge">Schema</span><span class="field-count">${array(schema.fields).length} field${array(schema.fields).length === 1 ? '' : 's'}</span></summary><div class="details-body"><p class="purpose">${escapeHtml(schema.purpose ?? 'Purpose not explicitly defined.')}</p>${array(schema.fields).map(renderField).join('') || '<p class="empty">No fields explicitly defined.</p>'}</div></details>`).join('')
}

function renderField(field) {
  const configuration = field.formComponentConfiguration ?? {}
  const validation = field.validation ?? {}
  const localization = field.localization ?? {}
  const metadata = [
    ['Required', field.required === undefined ? 'Not explicitly defined' : field.required ? 'Yes' : 'No'], ['Form component', field.formComponent ?? configuration.component ?? 'Not explicitly defined'], ['Translatable', localization.translatable === undefined ? 'Not explicitly defined' : localization.translatable ? 'Yes' : 'No'], ['AIRA', localization.aira ?? field.aira?.translations ?? 'Not explicitly defined'], ['Selector targets', array(configuration.allowedContentTypes).join(', ') || undefined], ['Cardinality', selectorCardinality(configuration)], ['Validation', formatObject(validation)], ['Default', formatValue(field.defaultValue)],
  ].filter(([, value]) => value !== undefined && value !== '')
  return `<details class="field"><summary><span class="field-name">${escapeHtml(field.displayName ?? field.name)}</span><span class="data-type">${escapeHtml(field.dataType ?? 'type not defined')}</span></summary><div class="field-body"><p><b>Technical name:</b> <code>${escapeHtml(field.name ?? 'Not explicitly defined')}</code></p>${field.description ? `<p>${escapeHtml(field.description)}</p>` : ''}<div class="field-meta">${metadata.map(([label, value]) => `<div><b>${escapeHtml(label)}:</b> ${escapeHtml(value)}</div>`).join('')}</div></div></details>`
}

function renderRelationships(relationships) {
  if (relationships.length === 0) return '<p class="empty">No explicit relationships defined.</p>'
  return relationships.map((relationship) => `<article class="relationship"><strong>${escapeHtml(relationship.fromContentType ?? relationship.from ?? 'Source not defined')}.${escapeHtml(relationship.fromField ?? 'field not defined')}</strong><span class="arrow">→</span><strong>${escapeHtml(array(relationship.toContentTypes ?? relationship.to).join(', ') || 'Target not defined')}</strong><div class="relation-meta"><b>${escapeHtml(relationship.implementation ?? 'Implementation not explicitly defined')}</b> · ${escapeHtml(relationship.cardinality ?? 'Cardinality not explicitly defined')}<br>${escapeHtml(relationship.rationale ?? relationship.description ?? 'Rationale not explicitly defined.')}</div></article>`).join('')
}

function renderDelivery(templates, sections, widgets) { return `<h3>Templates</h3>${renderDeliveryItems(templates, 'Template')}<h3>Sections</h3>${renderDeliveryItems(sections, 'Section')}<h3>Widgets</h3>${renderDeliveryItems(widgets, 'Widget')}` }
function renderDeliveryItems(items, label) {
  if (items.length === 0) return '<p class="empty">None explicitly defined.</p>'
  return items.map((item) => `<details class="delivery-card"><summary><strong>${escapeHtml(item.name ?? `${label} not named`)}</strong><span class="badge">${escapeHtml(item.classification ?? label)}</span></summary><div class="details-body"><p class="purpose">${escapeHtml(item.purpose ?? 'Purpose not explicitly defined.')}</p>${item.appliesTo ? `<p class="muted"><b>Applies to:</b> ${escapeHtml(array(item.appliesTo).join(', '))}</p>` : ''}${item.controls ? renderKeyValues('Controls', item.controls) : ''}${item.properties ? renderKeyValues('Properties', item.properties) : ''}${item.fieldMappings ? `<p class="muted"><b>Field mappings:</b> ${escapeHtml(item.fieldMappings)}</p>` : ''}</div></details>`).join('')
}

function renderTaxonomies(taxonomies) {
  if (taxonomies.length === 0) return '<p class="empty">No taxonomies explicitly defined.</p>'
  return taxonomies.map((taxonomy) => `<article class="taxonomy-card"><strong>${escapeHtml(taxonomy.name ?? 'Taxonomy not named')}</strong><p>${escapeHtml(taxonomy.purpose ?? 'Purpose not explicitly defined.')}</p>${taxonomy.evidence ? `<p><b>Evidence:</b> ${escapeHtml(taxonomy.evidence)}</p>` : ''}</article>`).join('')
}

function renderDecisions(requirements, model, review) { return `${renderList('Business goals', requirements.businessGoals)}${renderList('Assumptions', requirements.assumptions)}${renderList('Exclusions', requirements.exclusions)}${renderList('Open questions', review?.openQuestions ?? model.openQuestions)}${renderReview(review)}` }
function renderReview(review) { if (!review) return '<h3>Independent review</h3><p class="empty">Not recorded.</p>'; const history = array(review.reviewHistory); return `<h3>Independent review</h3><div class="delivery-card"><strong>${escapeHtml(review.selectedDraft ?? 'Selected draft not recorded')}</strong><p>${history.length ? history.map((entry) => `Turn ${entry.turn ?? 'not recorded'}: ${entry.needsRevision ? 'revision requested' : 'no revision requested'}${entry.selectionRationale ? ` — ${entry.selectionRationale}` : ''}`).join(' ') : 'Review history not explicitly defined.'}</p></div>` }
function renderValidation(status, findings, validation) { const statusClass = status === 'Valid' ? 'good' : status === 'Invalid' ? 'bad' : 'warn'; const notes = array(validation.notes); return `<div class="delivery-card"><strong class="${statusClass}">${escapeHtml(status)}</strong><p>${findings.length ? `${findings.length} finding${findings.length === 1 ? '' : 's'} recorded.` : 'No structural findings recorded.'}</p>${findings.length ? `<ul class="property-list">${findings.map((finding) => `<li><b>${escapeHtml(finding.ruleId ?? finding.path ?? 'Finding')}:</b> ${escapeHtml(finding.message ?? formatObject(finding))}</li>`).join('')}</ul>` : ''}${notes.length ? `<p class="muted"><b>Scope note:</b> ${escapeHtml(notes.join(' '))}</p>` : ''}</div>` }
function renderKeyValues(label, values) { return `<p class="muted"><b>${escapeHtml(label)}:</b></p><ul class="property-list">${Object.entries(values).map(([key, value]) => `<li><b>${escapeHtml(key)}:</b> ${escapeHtml(formatValue(value))}</li>`).join('')}</ul>` }
function renderList(title, values) { const items = array(values); return `<h3>${escapeHtml(title)}</h3>${items.length ? `<ul class="property-list">${items.map((value) => `<li>${escapeHtml(formatValue(value))}</li>`).join('')}</ul>` : '<p class="empty">Not explicitly defined.</p>'}` }
function selectorCardinality(configuration) { const minimum = configuration.minimumNumberOfSelectedItems; const maximum = configuration.maximumNumberOfSelectedItems; return minimum === undefined && maximum === undefined ? undefined : `${minimum ?? 'not defined'}..${maximum ?? 'not defined'}${configuration.allowReordering ? ' ordered' : ''}` }
function validationClass(label, status) { return label === 'Validation' ? status === 'Valid' ? 'good' : status === 'Invalid' ? 'bad' : 'warn' : '' }
function array(value) { return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value] }
async function readJsonIfPresent(path) { try { return JSON.parse(await readFile(path, 'utf8')) } catch (error) { if (error && typeof error === 'object' && error.code === 'ENOENT') return undefined; throw error } }
function formatValue(value) { return typeof value === 'string' ? value : value === undefined ? undefined : JSON.stringify(value) }
function formatObject(value) { return value && Object.keys(value).length ? Object.entries(value).map(([key, entry]) => `${key}: ${formatValue(entry)}`).join('; ') : undefined }
function escapeHtml(value) { return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;') }
