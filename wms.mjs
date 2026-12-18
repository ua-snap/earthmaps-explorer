// WMS layer catalog for SNAP's GeoServer and Rasdaman (Zeus) servers.
//
// The server reads both GetCapabilities documents, keeps a compact catalog
// (cached on disk for a day, since Zeus's document is ~140 MB), serves it to
// the browser, and validates the map layers a selection asks for. The browser
// then requests map tiles straight from the WMS servers in EPSG:3338.
//
// Two findings about these servers shape the catalog:
//  - Zeus draws a usable picture only through a named style. Its styles are
//    rasql presets that fix the slice (era, model, scenario) and colour map, so
//    dimension parameters are ignored. Layers without styles come back as raw,
//    near-black values, so they are left out.
//  - Zeus renders EPSG:3857 transposed, so the map uses EPSG:3338 (Alaska Albers).
//  - Zeus's WMS layer titles are just the coverage names. Readable titles (and
//    units) come from each coverage's WCS DescribeCoverage metadata instead.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { XMLParser } from 'fast-xml-parser'

export const sources = {
  geoserver: { label: 'GeoServer', url: 'https://gs.earthmaps.io/geoserver/wms' },
  rasdaman: { label: 'Rasdaman (Zeus)', url: 'https://zeus.snap.uaf.edu/rasdaman/ows' },
}

export const MAX_LAYERS = 4
export const DEFAULT_OPACITY = 0.75

const CACHE_FILE = '.cache/wms-catalog.json'
const CATALOG_VERSION = 3 // bump when the cached entry format changes
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 180_000
const MAX_DIMENSION_VALUES = 1000
const MAX_LEGEND_ENTRIES = 24
const DESCRIBE_TIMEOUT_MS = 60_000
const DESCRIBE_CONCURRENCY = 8

// ---------------------------------------------------------------------------
// Capabilities -> compact layer entries
// ---------------------------------------------------------------------------

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => ['Layer', 'Style', 'Dimension'].includes(name),
})

/** Text of an element that may also carry attributes. */
const text = (node) => (node && typeof node === 'object' ? node['#text'] : node) ?? ''

/** Plain-language part of an abstract, without embedded rasdaman/OWS XML. */
function cleanAbstract(raw) {
  return String(text(raw))
    .replace(/<rasdaman>[\s\S]*?<\/rasdaman>/g, '')
    .replace(/<(\w+:)?AdditionalParameters[\s\S]*?<\/(\w+:)?AdditionalParameters>/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Legend swatches from a rasdaman style's ColorTableDefinition, if present. */
function colorTableLegend(rawAbstract) {
  const match = /<ColorTableDefinition>([\s\S]*?)<\/ColorTableDefinition>/.exec(String(text(rawAbstract)))
  if (!match) return null
  try {
    const { type, colorTable } = JSON.parse(match[1])
    const entries = Object.entries(colorTable)
      .filter(([, rgba]) => rgba[3] > 0) // skip transparent no-data entries
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([value, [r, g, b, a]]) => ({ value, color: `rgba(${r},${g},${b},${(a / 255).toFixed(2)})` }))
    return entries.length ? { type, entries: entries.slice(0, MAX_LEGEND_ENTRIES) } : null
  } catch {
    return null
  }
}

/** The WCPS expression a rasdaman style renders, used to read values at a point. */
function wcpsFragment(rawAbstract) {
  return /<WcpsQueryFragment>([\s\S]*?)<\/WcpsQueryFragment>/.exec(String(text(rawAbstract)))?.[1].trim() || null
}

function styleEntry(style) {
  return {
    name: text(style.Name),
    title: text(style.Title),
    description: cleanAbstract(style.Abstract).slice(0, 200),
    legendUrl: style.LegendURL?.OnlineResource?.href || null,
    colorTable: colorTableLegend(style.Abstract),
    wcps: wcpsFragment(style.Abstract),
  }
}

function dimensionEntry(dimension) {
  const raw = String(text(dimension)).trim()
  // Interval syntax (start/end/period) isn't offered as a picker.
  if (!raw || raw.includes('/')) return null
  const values = raw.split(',').map((v) => v.trim().replace(/^"|"$/g, ''))
  if (values.length > MAX_DIMENSION_VALUES) return null
  const fallback = values[0]
  const defaultValue = values.includes(dimension.default) ? dimension.default : fallback
  return { name: dimension.name, units: dimension.units || '', default: defaultValue, values }
}

/** Every named layer, depth first (layers can nest inside group layers). */
function namedLayers(layers, found = []) {
  for (const layer of layers || []) {
    if (layer.Name) found.push(layer)
    namedLayers(layer.Layer, found)
  }
  return found
}

/** Parse one GetCapabilities document into catalog entries for `sourceId`. */
export function parseCapabilities(xml, sourceId) {
  const capability = parser.parse(xml).WMS_Capabilities?.Capability
  if (!capability) throw Error('Not a WMS 1.3.0 capabilities document')

  const entries = []
  for (const layer of namedLayers(capability.Layer)) {
    const styles = (layer.Style || []).map(styleEntry).filter((s) => s.name)
    if (sourceId === 'rasdaman' && !styles.length) continue // renders raw values; see top of file

    const name = text(layer.Name)
    // Rasdaman styles fix the slice, so its dimension parameters have no effect.
    const dims = sourceId === 'rasdaman' ? [] : (layer.Dimension || []).map(dimensionEntry).filter(Boolean)
    const title = text(layer.Title)
    const crs = [layer.CRS].flat().filter(Boolean).map(text)

    entries.push({
      id: sourceId + ':' + name,
      source: sourceId,
      name,
      title: title && title !== name ? title : name.replace(/_/g, ' '),
      abstract: cleanAbstract(layer.Abstract).slice(0, 400),
      crs: crs.filter((code) => code.startsWith('EPSG:')),
      styles,
      dims,
    })
  }
  return entries
}

// ---------------------------------------------------------------------------
// Readable Zeus titles, from WCS DescribeCoverage
// ---------------------------------------------------------------------------

// CMIP6 variable codes that appear in Zeus titles.
const TERMS = { pr: 'precipitation', tasmax: 'maximum temperature', tasmin: 'minimum temperature' }
// CF unit strings, as people write them.
const UNIT_NAMES = {
  degC: '°C',
  degree_C: '°C',
  'degree C': '°C',
  d: 'days',
  'm s-1': 'm/s',
  'mm d-1': 'mm/day',
  'kg m-2': 'kg/m²',
  degree: '°',
}

const decodeXml = (s) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1)

/** "'Downscaled CMIP6 pr WMS'" -> "Downscaled CMIP6 precipitation". */
function tidyTitle(raw) {
  return decodeXml(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'(.*)'$/, '$1')
    .replace(/\s+WMS$/i, '')
    .replace(/\b(pr|tasmax|tasmin)\b/g, (code) => TERMS[code])
    .replace(/^number of days per year/i, 'Days per year')
    .replace(/ (°[FC]⋅days)$/, ' ($1)') // "Air Thawing Index °F⋅days" -> "… (°F⋅days)"
}

/** "cmip6_wrf_4km_hurs_daily_wms_crstephenson" -> "Cmip6 wrf 4km hurs daily". */
const humanizeName = (name) => capitalize(name.replace(/_(wms|crstephenson)(?=_|$)/g, '').replace(/_/g, ' '))

/**
 * Title and units from a DescribeCoverage document (null where it has none).
 * The title is the first of: the coverage's own ras:Title; for a one-band
 * coverage, that band's long_name; the CF global "title" attribute.
 */
export function coverageDetails(xml) {
  const tag = (name, within = xml) => new RegExp(`<ras:${name}>([^<]*)</ras:${name}>`).exec(within)?.[1]
  const bands = [...xml.matchAll(/<swe:field name="([^"]+)"/g)].map((match) => match[1])
  // A lone band's own metadata block: <ras:tmax><ras:long_name>…</ras:long_name><ras:units>…</ras:tmax>
  const band =
    bands.length === 1
      ? new RegExp(`<ras:${escapeRegExp(bands[0])}>([\\s\\S]*?)</ras:${escapeRegExp(bands[0])}>`).exec(xml)?.[1]
      : null

  const rasTitle = tag('Title')
  const longName = band && tag('long_name', band)
  const cfTitle = tag('title')?.split(', from ')[0] // drop the "…, from downscaled CMIP6 data" provenance
  const title = rasTitle
    ? tidyTitle(rasTitle)
    : longName
      ? capitalize(tidyTitle(longName))
      : cfTitle
        ? tidyTitle(cfTitle)
        : null

  // Units: the band's CF units ("1" means unitless), else a short trailing "(mm)" in the title.
  const cfUnits = band && tag('units', band)
  const units =
    cfUnits && cfUnits !== '1'
      ? (UNIT_NAMES[cfUnits] ?? decodeXml(cfUnits))
      : /\(([^()\s:,]{1,12})\)$/.exec(title ?? '')?.[1]
  return { title: title || null, units: units || null }
}

/**
 * Give each Rasdaman entry its readable title and units. Entries that would
 * share a title get the parts of their coverage names that differ, e.g.
 * "CMIP6 CFFDRS Data for the North American Boreal Region (BUI)".
 */
export function applyCoverageDetails(entries, detailsByName) {
  for (const entry of entries) {
    const details = detailsByName.get(entry.name)
    entry.title = details?.title || humanizeName(entry.name)
    if (details?.units) entry.units = details.units
  }

  for (const group of Map.groupBy(entries, (entry) => entry.title.toLowerCase()).values()) {
    if (group.length < 2) continue
    const tokens = group.map((entry) => entry.name.split('_'))
    const shared = tokens[0].filter((token) => tokens.every((list) => list.includes(token)))
    group.forEach((entry, i) => {
      const own = tokens[i]
        .filter((token) => !shared.includes(token))
        .map((token) => (/^[a-z]{2,4}$/.test(token) ? token.toUpperCase() : token)) // index codes: bui -> BUI
      if (own.length) entry.title += ` (${own.join(', ')})`
    })
  }
  return entries
}

/** DescribeCoverage details for each coverage; a coverage that fails is left out. */
async function describeCoverages(names) {
  const details = new Map()
  const queue = [...names]
  const worker = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      try {
        const url = `${sources.rasdaman.url}?SERVICE=WCS&VERSION=2.0.1&REQUEST=DescribeCoverage&COVERAGEID=${encodeURIComponent(name)}`
        const response = await fetch(url, { signal: AbortSignal.timeout(DESCRIBE_TIMEOUT_MS) })
        if (response.ok) details.set(name, coverageDetails(await response.text()))
      } catch {
        // Keep the fallback title.
      }
    }
  }
  await Promise.all(Array.from({ length: DESCRIBE_CONCURRENCY }, worker))
  return details
}

// ---------------------------------------------------------------------------
// Fetching and caching
// ---------------------------------------------------------------------------

async function fetchCapabilities(sourceId) {
  const url = sources[sourceId].url + '?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities'
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!response.ok) throw Error(`${sources[sourceId].label} returned HTTP ${response.status}`)
  const entries = parseCapabilities(await response.text(), sourceId)
  if (sourceId === 'rasdaman')
    applyCoverageDetails(entries, await describeCoverages(entries.map((entry) => entry.name)))
  return entries
}

function readCache() {
  if (!existsSync(CACHE_FILE)) return null
  try {
    const catalog = JSON.parse(readFileSync(CACHE_FILE, 'utf8'))
    return catalog.version === CATALOG_VERSION ? catalog : null
  } catch {
    return null
  }
}

/**
 * Fetch both servers. A source that fails keeps its layers from `previous`
 * (if any), so one server being down doesn't empty the catalog.
 */
async function buildCatalog(previous) {
  const ids = Object.keys(sources)
  const results = await Promise.allSettled(ids.map(fetchCapabilities))
  const layers = []
  const errors = {}

  results.forEach((result, i) => {
    const id = ids[i]
    if (result.status === 'fulfilled') {
      layers.push(...result.value)
    } else {
      errors[id] = result.reason.message
      layers.push(...(previous?.layers || []).filter((l) => l.source === id))
    }
  })

  const catalog = { version: CATALOG_VERSION, fetchedAt: new Date().toISOString(), errors, layers }
  if (!Object.keys(errors).length || !previous) {
    mkdirSync('.cache', { recursive: true })
    writeFileSync(CACHE_FILE, JSON.stringify(catalog))
  }
  return catalog
}

let current = null // the catalog in memory
let loading = null // the pending build, if any

/** The catalog, loading or refreshing it when missing or older than a day. */
export async function getCatalog() {
  current ??= readCache()
  const stale = !current || Date.now() - Date.parse(current.fetchedAt) > CACHE_TTL_MS
  if (stale && !loading) {
    loading = buildCatalog(current).finally(() => (loading = null))
    loading.then((catalog) => (current = catalog)).catch(() => {})
  }
  // Serve a stale catalog immediately; only wait when there is nothing yet.
  return current || loading
}

/**
 * Work-in-progress layers, hidden from search and from Claude unless asked for:
 * GeoServer's playground workspace, and "test", "testing" or "tmp" as a whole
 * word in the name or title (so "annual_mean_temp" is not caught).
 */
export function isExperimental(entry) {
  return (
    entry.name.startsWith('playground:') ||
    /(^|[^a-z0-9])(test|testing|tmp)([^a-z0-9]|$)/i.test(entry.name + ' ' + entry.title)
  )
}

// ---------------------------------------------------------------------------
// Era styles: Zeus styles that show one period of a layer (e.g. 2040–2069)
// ---------------------------------------------------------------------------

// Words that name an era in a style name; removing them leaves the style's family.
const ERA_WORDS = new Set([
  'historical',
  'early',
  'mid',
  'late',
  'earlycentury',
  'nearcentury',
  'midcentury',
  'latecentury',
  'future',
  'projected',
  'era',
])

/** [from, to] when a style states its years, in its name ("_2040_2069") or text ("2040-2069"). */
function styleYears(style) {
  const match =
    /(?:^|_)((?:19|20)\d\d)_((?:19|20|21)\d\d)(?:_|$)/.exec(style.name) ||
    /\b((?:19|20)\d\d)\s*[-–]\s*((?:19|20|21)\d\d)\b/.exec(style.title + ' ' + style.description)
  const years = match && [Number(match[1]), Number(match[2])]
  return years && years[0] < years[1] ? years : null
}

/** Style name without era words or years: "ardac_freezing_index_midcentury_era" -> "ardac_freezing_index". */
const styleFamily = (name) =>
  name
    .split('_')
    .filter((token) => !ERA_WORDS.has(token.toLowerCase()) && !/^(19|20|21)\d\d$/.test(token))
    .join('_')

/**
 * Era info per style name, for styles with stated years that have at least one
 * sibling era in the same layer: {name: {years, family}}. The map switches
 * between siblings as its year slider moves.
 */
export function eraStyles(styles) {
  const dated = styles
    .map((style) => ({ name: style.name, years: styleYears(style), family: styleFamily(style.name) }))
    .filter((style) => style.years)
  const families = Map.groupBy(dated, (style) => style.family)
  return Object.fromEntries(
    dated.filter((style) => families.get(style.family).length > 1).map(({ name, ...era }) => [name, era]),
  )
}

/** Shape sent to the browser. */
export function publicCatalog(catalog) {
  return {
    sources,
    maxLayers: MAX_LAYERS,
    defaultOpacity: DEFAULT_OPACITY,
    fetchedAt: catalog.fetchedAt,
    errors: catalog.errors,
    // The browser doesn't need WCPS expressions or CRS lists.
    layers: catalog.layers.map(({ crs, ...entry }) => {
      const eras = eraStyles(entry.styles)
      return {
        ...entry,
        experimental: isExperimental(entry),
        styles: entry.styles.map(({ wcps, ...style }) => ({
          ...style,
          pointValues: Boolean(wcps) || entry.source !== 'rasdaman',
          ...(eras[style.name] && { era: eras[style.name] }),
        })),
      }
    }),
  }
}

// ---------------------------------------------------------------------------
// Validating a selection's map layers
// ---------------------------------------------------------------------------

/**
 * Check `layers` ([{id, style, dims, opacity}]) against the catalog and
 * return a clean copy with defaults filled in. Throws a user-facing Error.
 */
export function validateLayers(layers, catalog) {
  if (layers === undefined || layers === null) return []
  if (!Array.isArray(layers) || layers.length > MAX_LAYERS) {
    throw Error(`Choose up to ${MAX_LAYERS} map layers.`)
  }

  const byId = new Map(catalog.layers.map((entry) => [entry.id, entry]))
  const seen = new Set()

  return layers.map((layer) => {
    const entry = byId.get(layer?.id)
    if (!entry) throw Error(`Unknown map layer "${String(layer?.id).slice(0, 120)}". Use the layer search on the map.`)
    if (seen.has(entry.id)) throw Error('Each map layer can only be added once.')
    seen.add(entry.id)

    const style = layer.style || entry.styles[0]?.name || ''
    if (style && !entry.styles.some((s) => s.name === style)) {
      throw Error(`Layer "${entry.title}" has no style "${String(style).slice(0, 120)}".`)
    }

    const dims = {}
    for (const dim of entry.dims) {
      const value = layer.dims?.[dim.name] === undefined ? dim.default : String(layer.dims[dim.name])
      if (!dim.values.includes(value)) {
        throw Error(`Layer "${entry.title}" has no ${dim.name} "${value.slice(0, 60)}".`)
      }
      dims[dim.name] = value
    }

    const opacity = Number.isFinite(layer.opacity) ? Math.min(1, Math.max(0.1, layer.opacity)) : DEFAULT_OPACITY
    return { id: entry.id, style, dims, opacity }
  })
}

// ---------------------------------------------------------------------------
// Compact index for Claude's system prompt
// ---------------------------------------------------------------------------

/** One line per layer (experimental ones left out): id, title, then its styles or dimension values. */
export function promptIndex(catalog) {
  return catalog.layers
    .filter((entry) => !isExperimental(entry))
    .map((entry) => {
      let line = entry.id + ' | ' + entry.title
      if (entry.source === 'rasdaman') {
        const styles = entry.styles.map((s) => (s.description ? `${s.name} (${s.description.slice(0, 70)})` : s.name))
        line += ' | styles: ' + styles.join('; ')
      }
      for (const dim of entry.dims) {
        const values = dim.values.length > 12 ? [dim.values[0], '…', dim.values.at(-1)] : dim.values
        line += ` | ${dim.name}: ${values.join(', ')}`
      }
      return line
    })
    .join('\n')
}
