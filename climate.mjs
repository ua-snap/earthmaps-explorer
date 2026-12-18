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

/** Index 0 is the annual mean (selection.month === 0); 1–12 are calendar months. */
export const months = [
  'Annual mean',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export const models = ['Ensemble', 'GFDL-ESM4', 'MIROC6', 'EC-Earth3-Veg', 'CESM2', 'MRI-ESM2-0']

export const scenarios = ['historical', 'ssp126', 'ssp245', 'ssp370', 'ssp585']

/** Panel components the renderer knows how to draw. */
export const views = ['ClimateMap', 'TrendChart', 'DataTable', 'PlaceReport']

/** Each view's data binding in the A2UI data model: [component property, path]. */
export const viewBindings = {
  ClimateMap: ['series', '/climate/series'],
  TrendChart: ['series', '/climate/series'],
  DataTable: ['series', '/climate/series'],
  PlaceReport: ['reports', '/climate/reports'], // the places to report on; reports load via POST /report
}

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
  units: 'metric', // or 'us': °F, mph, inches
  baseline: false, // true: show change from each series' BASELINE average
}

/** Reference period for "change from baseline": modelled historical years, inclusive. */
export const BASELINE = { start: 1981, end: 2010 }
export const baselineLabel = `${BASELINE.start}–${BASELINE.end}`

export const unitSystems = ['metric', 'us']

// Metric unit -> [US unit, factor, offset]. The offset applies to absolute values only, not changes.
const usUnits = { '°C': ['°F', 9 / 5, 32], 'm/s': ['mph', 2.23694, 0], mm: ['in', 1 / 25.4, 0], m: ['ft', 3.28084, 0] }

/** A metric value in the chosen unit system: {value, unit}. Changes skip the offset (+32 for °F). */
export function convertUnits(value, unit, units, change = false) {
  const conversion = units === 'us' && usUnits[unit]
  if (!conversion || value === null || value === undefined) return { value, unit }
  const [usUnit, factor, offset] = conversion
  return { value: value * factor + (change ? 0 : offset), unit: usUnit }
}

/** The unit values are shown in, e.g. "°F" (variables without a US unit, like %, keep theirs). */
export function displayUnit(p) {
  const unit = variables[p.variable][1]
  return p.units === 'us' && usUnits[unit] ? usUnits[unit][0] : unit
}

/** Axis or column unit: "°F", or "°F change from 1981–2010" in change mode. */
export const unitLabel = (p) => displayUnit(p) + (p.baseline ? ` change from ${baselineLabel}` : '')

/** True if the variable has a different US unit (so a °C/°F style switch makes sense). */
export const hasUsUnit = (variable) => Boolean(usUnits[variables[variable][1]])

/** A metric value in display units; `change` values skip the offset (+32 for °F). */
function toDisplayUnits(value, p, change) {
  if (value === null) return null
  const conversion = p.units === 'us' && usUnits[variables[p.variable][1]]
  const [, factor, offset] = conversion || [null, 1, 0]
  return Number((value * factor + (change ? 0 : offset)).toFixed(2))
}

/** "16.3", or "+2.1" for a change from baseline; "—" when missing. */
export function formatValue(value, p, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const text = value.toFixed(digits)
  if (Number(text) === 0) return (0).toFixed(digits) // no "-0.0" or "+0.0"
  return p.baseline && value > 0 ? '+' + text : text
}

export const MAX_PLACES = 3
const MAX_SCENARIOS = 3
const MAX_SPAN_YEARS = 60 // end - start, i.e. at most 61 years inclusive
const HISTORICAL_END = 2014
const PROJECTION_START = 2015
const MISSING = -9999 // EarthMaps fill value

// ---------------------------------------------------------------------------
// Places: community names, or clicked map points written as "lat,lon"
// ---------------------------------------------------------------------------

const POINT_PLACE = /^(-?\d{1,2}\.\d{4}),(-?\d{1,3}\.\d{4})$/

/** Alaska, Yukon and the Aleutians across the antimeridian; returns 4-decimal coordinates. */
export function checkPoint(lat, lon) {
  const inLon = (lon >= -180 && lon <= -100) || (lon >= 160 && lon <= 180)
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 45 || lat > 85 || !inLon) {
    throw Error('Choose a point in Alaska or northwestern Canada.')
  }
  return { lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) }
}

/** The place string for a map point, e.g. "64.6830,-148.5380". */
export function pointPlace(lat, lon) {
  const point = checkPoint(lat, lon)
  return point.lat.toFixed(4) + ',' + point.lon.toFixed(4)
}

/** {lat, lon} for a "lat,lon" place string inside the supported region, else null. */
export function parsePointPlace(place) {
  const match = POINT_PLACE.exec(String(place))
  if (!match) return null
  try {
    return checkPoint(Number(match[1]), Number(match[2]))
  } catch {
    return null
  }
}

/** [lat, lon] of a community or point place. */
export function placeCoords(place, places) {
  const point = parsePointPlace(place)
  return point ? [point.lat, point.lon] : places[place]
}

/** Display name: the community, or "64.683°N 148.538°W" for a point. */
export function placeLabel(place) {
  const point = parsePointPlace(place)
  if (!point) return place
  const ns = point.lat >= 0 ? 'N' : 'S'
  const ew = point.lon >= 0 ? 'E' : 'W'
  return `${Math.abs(point.lat).toFixed(3)}°${ns} ${Math.abs(point.lon).toFixed(3)}°${ew}`
}

const isKnownPlace = (place, places) => Object.hasOwn(places, place) || parsePointPlace(place) !== null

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
    Array.isArray(p.places) &&
    p.places.length > 0 &&
    p.places.length <= MAX_PLACES &&
    new Set(p.places).size === p.places.length &&
    p.places.every((place) => isKnownPlace(place, places)) &&
    isSubsetList(p.views, views, views.length) &&
    isSubsetList(p.scenarios, scenarios, MAX_SCENARIOS) &&
    models.includes(p.model) &&
    Object.keys(variables).includes(p.variable) &&
    (p.units === undefined || unitSystems.includes(p.units)) &&
    (p.baseline === undefined || typeof p.baseline === 'boolean')
  if (!valid) {
    throw Error('Unsupported selection. Try one to three Alaska communities or map points and a CMIP6 series.')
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

/** One value per year from one model's {"YYYY-MM": {var: value}}; null unless every needed month is present. */
function yearlyValues(byMonth = {}, p) {
  const months = p.month ? [p.month] : Array.from({ length: 12 }, (_, i) => i + 1)
  const values = []
  for (let year = p.start; year <= p.end; year++) {
    const monthly = months.map((m) => byMonth[year + '-' + String(m).padStart(2, '0')]?.[p.variable])
    const complete = monthly.every((v) => Number.isFinite(v) && v !== MISSING)
    const mean = monthly.reduce((sum, v) => sum + v, 0) / months.length
    values.push(complete ? Number(mean.toFixed(2)) : null)
  }
  return values
}

const MIN_SPREAD_MODELS = 3 // fewer models in a year: no range shown for it
const MIN_BASELINE_YEARS = 20 // of the 30 baseline years, for a usable baseline average

/** A model's BASELINE average from a historical response, or null if too few years. */
function baselineMean(baselineRaw, model, p) {
  const values = yearlyValues(baselineRaw?.[model]?.historical, { ...p, ...BASELINE }).filter(Number.isFinite)
  return values.length >= MIN_BASELINE_YEARS ? values.reduce((a, b) => a + b, 0) / values.length : null
}

/**
 * One model's yearly values, as changes from its own baseline when p.baseline
 * (null throughout if it has no baseline). Still in metric units.
 */
function modelValues(raw, baselineRaw, model, p, scenario) {
  const values = yearlyValues(raw[model]?.[scenario], p)
  if (!p.baseline) return values
  const base = baselineMean(baselineRaw, model, p)
  return values.map((v) => (v === null || base === null ? null : v - base))
}

/**
 * Lowest and highest individual-model value per year, from every model in the
 * response except the Ensemble itself (EarthMaps returns all of them). In
 * change mode each model is measured from its own baseline, which removes
 * each model's overall warm or cold bias from the range.
 */
function modelSpread(raw, baselineRaw, p, scenario) {
  const members = Object.keys(raw)
    .filter((model) => model !== 'Ensemble')
    .map((model) => modelValues(raw, baselineRaw, model, p, scenario))
    .filter((values) => values.some(Number.isFinite))
  if (members.length < MIN_SPREAD_MODELS) return null

  const low = []
  const high = []
  for (let i = 0; i <= p.end - p.start; i++) {
    const present = members.map((values) => values[i]).filter(Number.isFinite)
    const enough = present.length >= MIN_SPREAD_MODELS
    low.push(enough ? toDisplayUnits(Math.min(...present), p, p.baseline) : null)
    high.push(enough ? toDisplayUnits(Math.max(...present), p, p.baseline) : null)
  }
  return { models: members.length, low, high }
}

/**
 * Reduce a raw EarthMaps response ({model: {scenario: {"YYYY-MM": {var: value}}}})
 * to one value per year for a place and scenario, in display units. A year is
 * null unless every month it needs is present. Month 0 averages the twelve
 * months equally. With p.baseline, values are changes from the model's
 * BASELINE average, read from `baselineRaw` (a BASELINE-years response), and
 * `baseline` gives that average. For the Ensemble, `spread` adds the range
 * across the individual models.
 */
export function series(raw, p, place, scenario, baselineRaw = null) {
  const row = {
    place,
    scenario,
    values: modelValues(raw, baselineRaw, p.model, p, scenario).map((v) => toDisplayUnits(v, p, p.baseline)),
    label: placeLabel(place) + ' · ' + scenario.toUpperCase(),
  }
  if (p.baseline) row.baseline = toDisplayUnits(baselineMean(baselineRaw, p.model, p), p, false)
  const spread = p.model === 'Ensemble' ? modelSpread(raw, baselineRaw, p, scenario) : null
  return spread ? { ...row, spread } : row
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
  const panels = p.views.map((component) => {
    const [property, path] = viewBindings[component]
    return { id: component, component, [property]: { '@path': path } }
  })

  return [
    { version, createSurface: { surfaceId, catalogId: catalog } },
    { version, updateDataModel: { surfaceId, path: '/climate', value: data } },
    {
      version,
      updateComponents: { surfaceId, components: [{ id: 'root', component: 'Column', children: p.views }, ...panels] },
    },
  ]
}
