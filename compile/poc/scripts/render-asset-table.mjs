#!/usr/bin/env node
// Phase F1 - the asset table fragment.
//
// The specification needs to name every image an editor will upload and say which item it belongs
// to, and it must do that WITHOUT the binaries entering anybody's read set: 89 MB of photographs in
// a builder's context is the benchmark's most expensive mistake and buys nothing, because the model
// cannot see them anyway. The table is the asset: id, file, role, dimensions, alt text, and the
// pages that use it.
//
// Dropped assets appear in their own table rather than being omitted. A design page that still
// references one is a preflight failure, and a reader needs to know which ones went and why.

import { join, resolve } from 'node:path'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { formatBytes } from './lib/assets.mjs'
import { readJson, writeText } from './lib/io.mjs'

const OPTIONS = {
  run: { describe: 'Run directory', required: true, placeholder: 'dir' },
  manifest: { describe: 'ASSET-MANIFEST.json path', placeholder: 'file' },
  'out-dir': { describe: 'Fragment output directory', placeholder: 'dir' },
  'max-rows': { type: 'number', describe: 'Rows before the table is summarised by group', default: 80 },
}

const META = {
  usage: 'node ingest/scripts/render-asset-table.mjs --run <runDir> [options]',
  description: 'Render the asset table fragment from ASSET-MANIFEST.json, in the shape a content-items document embeds verbatim.',
  examples: ['node ingest/scripts/render-asset-table.mjs --run runs/r1'],
}

export function renderAssetTable (manifest, { maxRows = 80 } = {}) {
  const assets = [...(manifest.assets ?? [])].sort((left, right) => (left.file ?? '').localeCompare(right.file ?? '', 'en'))
  const lines = [
    '### Assets',
    '',
    `${assets.length} file(s), ${formatBytes(manifest.totals?.bytes ?? 0)} of a ${formatBytes(manifest.totals?.budgetBytes ?? 0)} budget. Every file below is already on disk under`,
    '`build_resources/html_design/assets/` and is copied into the workspace upload directory by step 01.',
    'Upload each one through the Management API from that server-local path and bind it to the item named in *Used by*.',
    'Never open an asset binary: the table is the asset for every purpose a builder has.',
    '',
  ]

  if (assets.length > maxRows) {
    const groups = new Map()
    for (const asset of assets) {
      const group = (asset.file ?? '').split('/')[0]
      const record = groups.get(group) ?? { group, files: 0, bytes: 0, roles: new Set() }
      record.files += 1
      record.bytes += asset.bytes ?? 0
      record.roles.add(asset.role)
      groups.set(group, record)
    }
    lines.push(
      `The corpus holds more than ${maxRows} assets, so they are summarised by folder; \`ASSET-MANIFEST.json\` carries every row.`,
      '',
      '| Folder | Files | Size | Roles |',
      '| --- | --- | --- | --- |',
      ...[...groups.values()].sort((left, right) => left.group.localeCompare(right.group, 'en'))
        .map((group) => `| \`${group.group}/\` | ${group.files} | ${formatBytes(group.bytes)} | ${[...group.roles].sort((left, right) => left.localeCompare(right, 'en')).join(', ')} |`),
      '',
    )
  } else {
    lines.push(
      '| Id | File | Role | Dimensions | Alt text | Used by |',
      '| --- | --- | --- | --- | --- | --- |',
      ...assets.map((asset) => {
        const dimensions = asset.dimensions === undefined ? '-' : `${asset.dimensions.width}x${asset.dimensions.height}`
        const usedOn = [...new Set((asset.usedOn ?? []).map((entry) => entry.designFile ?? entry.pageId))]
        const usage = usedOn.length === 0
          ? ((asset.cssUsage ?? []).length > 0 ? 'stylesheet background' : 'not referenced')
          : usedOn.slice(0, 3).map((file) => `\`${file}\``).join(', ') + (usedOn.length > 3 ? ` +${usedOn.length - 3}` : '')
        return `| \`${asset.id}\` | \`${asset.file}\` | ${asset.role} | ${dimensions} | ${asset.alt === undefined || asset.alt === '' ? '_(none recorded)_' : asset.alt} | ${usage} |`
      }),
      '',
    )
  }

  const missingAlt = assets.filter((asset) => asset.kind === 'image' && (asset.alt === undefined || asset.alt === '') && (asset.usedOn ?? []).length > 0)
  if (missingAlt.length > 0) {
    lines.push(
      `${missingAlt.length} image(s) carry no alt text on the source site. Author one from the surrounding copy rather than`,
      'leaving it empty; an empty alt on a content image is an accessibility failure the a11y gate will find.',
      '',
    )
  }

  const licensed = assets.filter((asset) => asset.rights === 'licensed-unknown')
  if (licensed.length > 0) {
    lines.push(
      `${licensed.length} file(s) come from a host with no stated redistribution licence and are marked \`licensed-unknown\` in the manifest.`,
      'They are mirrored for design fidelity only; clear them before anything ships.',
      '',
    )
  }

  if ((manifest.dropped ?? []).length > 0) {
    lines.push(
      '### Assets not mirrored',
      '',
      'These did not survive the crawl or the budget. No design page references one - the mirror replaced each with a',
      'placeholder of the same shape - and no content item should either.',
      '',
      '| Source | Reason |',
      '| --- | --- |',
      ...manifest.dropped.map((entry) => `| ${entry.sourceUrl} | ${entry.reason} |`),
      '',
    )
  }
  return lines.join('\n')
}

async function main () {
  const options = parseArgs(OPTIONS, META)
  const run = resolve(options.run)
  const manifestPath = options.manifest ?? join(run, 'out', 'html_design', 'ASSET-MANIFEST.json')
  const manifest = await readJson(manifestPath)
  const outDir = options.outDir ?? join(run, 'spec', 'fragments')
  const table = renderAssetTable(manifest, { maxRows: options.maxRows ?? 80 })
  const path = join(outDir, 'assets.table.md')
  await writeText(path, table)
  process.stdout.write(`${JSON.stringify({
    ok: true,
    kind: 'asset-table-summary',
    assets: (manifest.assets ?? []).length,
    dropped: (manifest.dropped ?? []).length,
    missingAlt: (manifest.assets ?? []).filter((asset) => asset.kind === 'image' && (asset.alt ?? '') === '' && (asset.usedOn ?? []).length > 0).length,
    out: path,
  })}\n`)
  return 0
}

if (isMain(import.meta.url)) await runMain(main)
