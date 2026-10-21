// The owner's scope decisions: which second channel (if any) and which extra languages get built.
//
// Ingest detects candidates; it never decides them. A second channel or a language the owner did not confirm
// is a stage nobody asked for, so `inputs/SCOPE-DECISIONS.json` records the answer and both the delta writer
// (as evidence) and the stage assembly (as a hard rule) follow it.

import { join } from 'node:path'

import { readJson } from './io.mjs'

export const SECOND_CHANNEL_DIR = 'second-channel'

/** inputs/SCOPE-DECISIONS.json, or undefined for a run made before decisions were recorded. */
export async function readScopeDecisions (run) {
  return readJson(join(run, 'inputs', 'SCOPE-DECISIONS.json'), undefined).catch(() => undefined)
}

/** The crawled second property's route skeleton, when the owner confirmed one and it was captured. */
export async function readSecondChannelRoutes (run) {
  const skeleton = await readJson(join(run, SECOND_CHANNEL_DIR, 'spec', 'fragments', 'routes.json'), undefined).catch(() => undefined)
  return skeleton?.routes ?? []
}

/** What the stage 04 delta writer is told about the owner's second-channel decision. */
export function secondChannelDecisionText (decisions, secondRoutes) {
  const decision = decisions?.secondChannel
  if (decision === undefined) return 'No decision was recorded (an older run). Choose from the candidates as before.'
  switch (decision.decision) {
    case 'detected': {
      const rows = secondRoutes.filter((route) => !route.container).map((route) => {
        const variant = Object.values(route.variants ?? {})[0] ?? {}
        return `| \`${route.routeKey}\` | \`${variant.path ?? ''}\` | ${variant.title ?? ''} | ${route.archetype} |`
      })
      return [
        `The owner confirmed ${decision.url} as the second channel, and it was crawled. Answer \`secondChannel.kind = "detected"\``,
        `with \`sourceOrigin\` ${new URL(decision.url).origin}, a code name and display name for it, and \`enabled: true\`.`,
        'Its pages below are added to the second channel from the crawl after you answer, with their own design files and',
        'copy under `second-channel/`; do not list them in `reuse.pages`. Use `reuse.pages` only for a primary-channel page',
        'the second property also serves unchanged. Its pages reuse stage 02\'s content types, templates and widgets, but',
        'never the first site\'s copy: every card, heading and paragraph comes from its own crawl. Set `reuse.minSharedRatio`',
        'to 0 and write no acceptance check that requires a share of its pages to reference first-channel items.',
        '',
        '| Route key | Path | Title | Archetype |',
        '| --- | --- | --- | --- |',
        ...(rows.length === 0 ? ['| _(the crawl captured no page)_ | | | |'] : rows),
      ].join('\n')
    }
    case 'brief':
      return `The owner described the second channel: ${decision.brief}\nAnswer \`secondChannel.kind = "brief"\` and build that.`
    case 'regional':
      return 'The owner chose a regional market channel reusing this site\'s content. Answer `secondChannel.kind = "regional"`.'
    case 'none':
      return 'The owner decided there is no second channel. Answer `enabled: false` with that as the `disabledReason`.'
    default:
      return 'The owner has not confirmed a second channel yet. Answer `enabled: false`; the stage is not built until they do.'
  }
}

/**
 * Applies the decision to an assembled stage 04 spec: a channel nobody confirmed is not built, and a confirmed,
 * crawled property contributes its own pages to the second channel. Returns the routes it added.
 */
export function applySecondChannelDecision (spec, decisions, secondRoutes, warnings) {
  const decision = decisions?.secondChannel
  if (decision === undefined) return []
  if (decision.decision === 'none' || decision.decision === 'unconfirmed' || decision.decision === undefined) {
    spec.enabled = false
    spec.disabledReason = decision.decision === 'none'
      ? 'the owner decided there is no second channel'
      : `awaiting owner confirmation of the second channel (detected: ${(decision.candidates ?? []).join('; ') || 'none'}); ` +
        'answer in ingest with -SecondChannel <url|regional|none> or -SecondChannelBrief'
    return []
  }
  if (decision.decision !== 'detected') return []
  const second = (spec.channels ?? []).find((channel) => channel.portRole === 'secondary')
  if (second === undefined) {
    warnings.push(`the owner confirmed ${decision.url} as the second channel, but the delta answer declared none; its crawled pages were not added`)
    return []
  }
  spec.secondChannel = { ...spec.secondChannel, kind: 'detected', sourceOrigin: spec.secondChannel?.sourceOrigin ?? new URL(decision.url).origin }
  // Its own site: it shares content types, templates and widgets, never another site's copy, so no shared-copy floor.
  if (spec.secondChannel.reuse !== undefined) spec.secondChannel.reuse = { ...spec.secondChannel.reuse, minSharedRatio: 0, targetSharedRatio: 0 }
  const added = secondRoutes.map((route) => ({
    ...route,
    channel: second.codeName,
    variants: Object.fromEntries(Object.entries(route.variants ?? {}).map(([culture, variant]) => [culture, {
      ...variant,
      ...(variant.designFile === undefined ? {} : { designFile: `${SECOND_CHANNEL_DIR}/${variant.designFile}` }),
      ...(variant.contentSource === undefined ? {} : { contentSource: `${SECOND_CHANNEL_DIR}/${variant.contentSource}` }),
      source: 'new',
    }])),
  }))
  // The property's own page outranks a reuse entry with the same key: it has its own copy and design.
  const ownKeys = new Set(added.map((route) => route.routeKey))
  const before = spec.routes.length
  spec.routes = spec.routes.filter((route) => route.channel !== second.codeName || !ownKeys.has(route.routeKey))
  if (spec.routes.length < before) warnings.push(`${before - spec.routes.length} reuse entr(ies) on ${second.codeName} were replaced by the crawled property's own page of the same route key`)
  spec.routes.push(...added)
  return added
}
