// Shared climate rules used by both the Node server and the Vue front end:
// supported options, validation of a "selection", reduction of raw EarthMaps
// responses to yearly series, and compilation into A2UI messages.

/** Variable code -> [human label, unit]. Codes match the EarthMaps `vars` parameter. */
export const variables = {
  tas: ['Mean air temperature', '°C'],
  tasmax: ['Maximum air temperature', '°C'],
  tasmin: ['Minimum air temperature', '°C'],
  sfcWind: ['Wind speed', 'm/s'],
  clt: ['Cloud cover', '%'],
  snw: ['Snow water equivalent', 'mm'],
  siconc: ['Sea ice concentration', '%'],
}

export const models = ['Ensemble', 'GFDL-ESM4', 'MIROC6', 'EC-Earth3-Veg', 'CESM2', 'MRI-ESM2-0']

export const scenarios = ['historical', 'ssp126', 'ssp245', 'ssp370', 'ssp585']

/** Panel components the renderer knows how to draw. */
export const views = ['ClimateMap', 'TrendChart', 'DataTable']

/** Default selection: the saved July 2030–2050 temperature comparison. */
export const initial = {
  places: ['Fairbanks', 'Anchorage'],
  variable: 'tas',
  model: 'Ensemble',
  scenarios: ['ssp585'],
  start: 2030,
  end: 2050,
  month: 7, // 1–12, or 0 for the mean of all twelve months
  views: [...views],
  layers: [], // WMS map layers [{id, style, dims, opacity}], checked by wms.mjs validateLayers()
}

const MAX_PLACES = 3
const MAX_SCENARIOS = 3
const MAX_SPAN_YEARS = 60 // end - start, i.e. at most 61 years inclusive
const HISTORICAL_END = 2014
const PROJECTION_START = 2015
const MISSING = -9999 // EarthMaps fill value

/** True when `value` is a non-empty array of at most `max` distinct items, all in `allowed`. */
function isSubsetList(value, allowed, max) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= max &&
    new Set(value).size === value.length &&
    value.every((item) => allowed.includes(item))
  )
}

/**
 * Check a selection (from Claude or the manual controls) and return a clean
 * copy containing only the known keys. Throws a user-facing Error otherwise.
 * A `{clarify: "..."}` object from Claude is surfaced as that message.
 */
export function validate(selection, places) {
  if (selection?.clarify) throw Error(String(selection.clarify).slice(0, 350))

  const p = selection
  const valid =
    p &&
    isSubsetList(p.places, Object.keys(places), MAX_PLACES) &&
    isSubsetList(p.views, views, views.length) &&
    isSubsetList(p.scenarios, scenarios, MAX_SCENARIOS) &&
    models.includes(p.model) &&
    Object.keys(variables).includes(p.variable)
  if (!valid) {
    throw Error('Unsupported selection. Try one to three Alaska communities and a CMIP6 temperature series.')
  }

  const integers = [p.start, p.end, p.month].every(Number.isInteger)
  const yearsOk = p.start >= 1950 && p.end <= 2100 && p.end >= p.start && p.end - p.start <= MAX_SPAN_YEARS
  const monthOk = p.month >= 0 && p.month <= 12
  if (!integers || !yearsOk || !monthOk) {
    throw Error('Choose a time span of 1–61 years between 1950 and 2100.')
  }

  const scenarioOutOfRange = (s) => (s === 'historical' ? p.start > HISTORICAL_END : p.end < PROJECTION_START)
  if (p.scenarios.some(scenarioOutOfRange)) {
    throw Error('Historical data end in 2014. SSP projections start in 2015.')
  }

  // Map layers are checked against the WMS catalog by the server (wms.mjs);
  // here we only make sure the field has the right shape.
  if (p.layers !== undefined && !Array.isArray(p.layers)) throw Error('Map layers must be a list.')

  return Object.fromEntries(Object.keys(initial).map((key) => [key, p[key] ?? initial[key]]))
}

/**
 * Reduce a raw EarthMaps response ({model: {scenario: {"YYYY-MM": {var: value}}}})
 * to one value per year for a place and scenario. A year is null unless every
 * month it needs is present. Month 0 averages the twelve months equally.
 */
export function series(raw, p, place, scenario) {
  const byMonth = raw[p.model]?.[scenario] || {}
  const months = p.month ? [p.month] : Array.from({ length: 12 }, (_, i) => i + 1)
  const values = []

  for (let year = p.start; year <= p.end; year++) {
    const monthly = months.map((m) => byMonth[year + '-' + String(m).padStart(2, '0')]?.[p.variable])
    const complete = monthly.every((v) => Number.isFinite(v) && v !== MISSING)
    const mean = monthly.reduce((sum, v) => sum + v, 0) / months.length
    values.push(complete ? Number(mean.toFixed(2)) : null)
  }

  return { place, scenario, values, label: place + ' · ' + scenario.toUpperCase() }
}

/** Local identifier for our custom component catalog (not a real URL). */
export const catalog = 'https://example.org/earthmaps/catalog/v1'

/**
 * Build the three A2UI 1.0 messages for one surface: create it, put the data
 * at /climate, then declare a root Column whose children are the chosen views,
 * each bound to /climate/series.
 */
export function messages(p, data) {
  const surfaceId = 'earthmaps'
  const version = '1.0'
  const panels = p.views.map((component) => ({ id: component, component, series: { '@path': '/climate/series' } }))

  return [
    { version, createSurface: { surfaceId, catalogId: catalog } },
    { version, updateDataModel: { surfaceId, path: '/climate', value: data } },
    {
      version,
      updateComponents: { surfaceId, components: [{ id: 'root', component: 'Column', children: p.views }, ...panels] },
    },
  ]
}
