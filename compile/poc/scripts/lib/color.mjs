// Colour parsing and role heuristics.
//
// Computed styles arrive as `rgb(15, 111, 168)` / `rgba(…)`, stylesheets carry `#0f6fa8`,
// `hsl(…)` and `oklch(…)`. Everything is normalised to sRGB and then to OKLCH, because "is this a
// brand colour or a neutral?" is a chroma question and chroma is exactly what sRGB does not
// expose: `#0f6fa8` and `#4d5b6b` have similar luminance and very different saturation.

const NAMED = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff',
  gray: '#808080', grey: '#808080', silver: '#c0c0c0', navy: '#000080', teal: '#008080',
  orange: '#ffa500', purple: '#800080', maroon: '#800000', olive: '#808000', lime: '#00ff00',
  aqua: '#00ffff', fuchsia: '#ff00ff', yellow: '#ffff00', transparent: undefined,
}

/** @returns {{ hex: string, r: number, g: number, b: number, a: number } | undefined} */
export function parseColor (input) {
  if (typeof input !== 'string') return undefined
  const value = input.trim().toLowerCase()
  if (value === '' || value === 'none' || value === 'transparent' || value === 'currentcolor' || value === 'inherit') return undefined

  if (Object.hasOwn(NAMED, value)) return NAMED[value] === undefined ? undefined : parseColor(NAMED[value])

  const hex = /^#([0-9a-f]{3,8})$/.exec(value)
  if (hex !== null) {
    const digits = hex[1]
    const expand = (text) => text.length === 3 || text.length === 4
      ? [...text].map((character) => character + character).join('')
      : text
    const full = expand(digits)
    if (full.length !== 6 && full.length !== 8) return undefined
    return build(Number.parseInt(full.slice(0, 2), 16), Number.parseInt(full.slice(2, 4), 16), Number.parseInt(full.slice(4, 6), 16),
      full.length === 8 ? Number.parseInt(full.slice(6, 8), 16) / 255 : 1)
  }

  const rgb = /^rgba?\(\s*([0-9.]+)[\s,]+([0-9.]+)[\s,]+([0-9.]+)(?:[\s,/]+([0-9.%]+))?\s*\)$/.exec(value)
  if (rgb !== null) {
    const alpha = rgb[4] === undefined ? 1 : (rgb[4].endsWith('%') ? Number.parseFloat(rgb[4]) / 100 : Number.parseFloat(rgb[4]))
    if (alpha === 0) return undefined
    return build(Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), alpha)
  }

  const hsl = /^hsla?\(\s*([0-9.]+)(?:deg)?[\s,]+([0-9.]+)%[\s,]+([0-9.]+)%(?:[\s,/]+([0-9.%]+))?\s*\)$/.exec(value)
  if (hsl !== null) {
    const [red, green, blue] = hslToRgb(Number(hsl[1]), Number(hsl[2]) / 100, Number(hsl[3]) / 100)
    return build(red, green, blue, 1)
  }
  return undefined
}

function build (r, g, b, a) {
  const clamp = (value) => Math.max(0, Math.min(255, Math.round(value)))
  const [red, green, blue] = [clamp(r), clamp(g), clamp(b)]
  return { hex: `#${[red, green, blue].map((value) => value.toString(16).padStart(2, '0')).join('')}`, r: red, g: green, b: blue, a }
}

function hslToRgb (hue, saturation, lightness) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
  const secondary = chroma * (1 - Math.abs(((hue / 60) % 2) - 1))
  const match = lightness - chroma / 2
  const sextant = Math.floor(((hue % 360) + 360) % 360 / 60)
  const table = [[chroma, secondary, 0], [secondary, chroma, 0], [0, chroma, secondary], [0, secondary, chroma], [secondary, 0, chroma], [chroma, 0, secondary]]
  return table[sextant].map((value) => (value + match) * 255)
}

/** sRGB -> OKLab -> OKLCH. Returns lightness 0..1, chroma 0..~0.4, hue degrees. */
export function toOklch ({ r, g, b }) {
  const linear = (channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const [red, green, blue] = [linear(r), linear(g), linear(b)]
  const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue)
  const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue)
  const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue)
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const aAxis = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bAxis = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return {
    l: lightness,
    c: Math.sqrt(aAxis * aAxis + bAxis * bAxis),
    h: ((Math.atan2(bAxis, aAxis) * 180) / Math.PI + 360) % 360,
  }
}

/** Relative luminance, for the neutral test and for contrast reporting. */
export function luminance ({ r, g, b }) {
  const channel = (value) => {
    const normalised = value / 255
    return normalised <= 0.03928 ? normalised / 12.92 : ((normalised + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

export function contrastRatio (foreground, background) {
  const light = Math.max(luminance(foreground), luminance(background))
  const dark = Math.min(luminance(foreground), luminance(background))
  return Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100
}

/** A colour with little chroma is a neutral (ink, surface, mist), not a brand colour. */
export function isNeutral (color, { chromaThreshold = 0.04 } = {}) {
  return toOklch(color).c < chromaThreshold
}

/** CIEDE2000-ish distance is overkill here; OKLab euclidean distance ranks candidates well enough. */
export function colorDistance (left, right) {
  const a = toOklch(left)
  const b = toOklch(right)
  const hueDelta = ((a.h - b.h + 540) % 360) - 180
  return Math.hypot((a.l - b.l) * 2, a.c - b.c, (hueDelta / 180) * a.c)
}
