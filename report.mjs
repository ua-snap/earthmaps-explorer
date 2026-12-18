// Place reports: permafrost, wildfire, hydrology and spruce beetle data from
// the EarthMaps API for one location, reduced to small tables and a computed
// lead sentence per topic (in the spirit of Northern Climate Reports).
//
// These datasets come from CMIP5-era projections (RCP 4.5 / 8.5), not the
// CMIP6 SSPs used by the rest of the app, and say so in their tables.
// Every number is computed here; nothing is written by Claude.

import { convertUnits } from './climate.mjs'

const API = 'https://earthmaps.io'
const TIMEOUT_MS = 20_000
const CACHE_LIMIT = 60

// ---------------------------------------------------------------------------
// Fetching (cached by URL; EarthMaps answers 404 where a dataset has no data)
// ---------------------------------------------------------------------------

const cache = new Map() // url -> Promise of parsed JSON, or null for "no data here"

/** JSON.parse, reading the bare NaN some EarthMaps endpoints send (outside the data) as null. */
export const parseEarthMapsJson = (text) => JSON.parse(text.replace(/(?<=[[:,]\s*)NaN(?=\s*[,\]}])/g, 'null'))

function getJson(url) {
  if (!cache.has(url)) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value)
    const pending = fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) }).then((response) => {
      if (response.status === 404) return null
      if (!response.ok) throw Error(`EarthMaps returned HTTP ${response.status}`)
      return response.text().then(parseEarthMapsJson)
    })
    pending.catch(() => cache.delete(url)) // don't keep failures
    cache.set(url, pending)
  }
  return cache.get(url)
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

// Values may be numbers or numeric strings; null, undefined and '' are missing (Number(null) would be 0).
const finite = (values) =>
  values
    .filter((v) => v !== null && v !== undefined && v !== '')
    .map(Number)
    .filter(Number.isFinite)
const mean = (values) => {
  const present = finite(values)
  return present.length ? present.reduce((a, b) => a + b, 0) / present.length : null
}
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1)

/** "−0.3 °C" style text in the chosen units; "—" if missing. */
function measure(value, unit, units, digits = 1) {
  if (value === null || !Number.isFinite(value)) return '—'
  const converted = convertUnits(value, unit, units)
  const text = converted.value.toFixed(converted.unit === 'in' ? Math.max(digits, 1) : digits) // whole inches are too coarse
  return `${Number(text) === 0 ? (0).toFixed(digits) : text} ${converted.unit}`
}

const SCENARIOS = [
  ['rcp45', 'RCP 4.5'],
  ['rcp85', 'RCP 8.5'],
]

// ---------------------------------------------------------------------------
// Permafrost: /permafrost/point (GIPL 2.0 1 km, Jorgenson 2008, Obu 2018)
// ---------------------------------------------------------------------------

const GIPL_ERAS = [
  [2021, 2050],
  [2041, 2070],
  [2071, 2100],
]

/** "x.x m", "none" when no year of the era has permafrost, or "x.x m (12 of 30 years)" when only some do. */
function permafrostDepth(value, years, of, units) {
  if (!years) return 'none'
  return measure(value, 'm', units) + (years < of ? ` (${years} of ${of} years)` : '')
}

export function permafrostSection(raw, units) {
  if (!raw) return { none: 'No permafrost data at this location.' }
  const extent = raw.jorg?.pfx || raw.obupfx?.pfx || null
  const groundIce = raw.jorg?.ice || null
  const gipl = raw.gipl_1km?.['5ModelAvg']

  // GIPL marks a year without permafrost with permafrostbase 0: depth and talik
  // are averaged over the years that have permafrost only.
  const eraStats = ([from, to], scenario) => {
    const years = []
    for (let year = from; year <= to; year++) years.push(gipl?.[year]?.[scenario])
    const present = years.filter(Boolean)
    const frozen = present.filter((y) => y.permafrostbase > 0)
    return {
      era: `${from}–${to}`,
      scenario,
      of: present.length,
      frozenYears: frozen.length,
      ground1m: mean(present.map((y) => y.magt1m)),
      top: mean(frozen.map((y) => y.permafrosttop)),
      talik: mean(frozen.map((y) => y.talikthickness)),
    }
  }
  const rows = GIPL_ERAS.flatMap((era) => ['RCP 4.5', 'RCP 8.5'].map((scenario) => eraStats(era, scenario)))
  const projected = rows.some((r) => r.of)

  const sentences = []
  if (/^glaci/i.test(extent)) {
    sentences.push('Mapped as glacier (Jorgenson et al. 2008).')
  } else if (extent) {
    const ice = groundIce ? `, ${groundIce.toLowerCase()} ground ice` : ''
    sentences.push(`${capitalize(extent.toLowerCase())} permafrost${ice} (Jorgenson et al. 2008).`)
  }
  const early = rows.find((r) => r.era === '2021–2050' && r.scenario === 'RCP 8.5')
  const late = rows.find((r) => r.era === '2071–2100' && r.scenario === 'RCP 8.5')
  if (early.ground1m !== null && late.ground1m !== null) {
    const thawed = late.ground1m > 0 ? ', above freezing' : ''
    sentences.push(
      `Under RCP 8.5, ground temperature at 1 m depth averages ${measure(early.ground1m, '°C', units)} in 2021–2050 and ${measure(late.ground1m, '°C', units)} in 2071–2100${thawed}.`,
    )
    if (early.frozenYears && !late.frozenYears) {
      sentences.push(`The model has no permafrost here by 2071–2100.`)
    } else if (late.talik > 0.05) {
      sentences.push(
        `By 2071–2100 a thawed layer (talik) about ${measure(late.talik, 'm', units)} thick sits above the permafrost.`,
      )
    }
  } else if (sentences.length) {
    sentences.push('GIPL permafrost projections are not available at this point.')
  }
  if (!sentences.length) return { none: 'No permafrost data at this location.' }

  return {
    lead: sentences.join(' '),
    facts: [
      extent && ['Permafrost extent', extent],
      groundIce && ['Ground ice volume', groundIce],
      Number.isFinite(raw.obu_magt?.temp) && [
        `Top-of-permafrost temperature, ${String(raw.obu_magt.year).replace('-', '–')} (Obu et al. 2018)`,
        measure(raw.obu_magt.temp, '°C', units),
      ],
    ].filter(Boolean),
    table: projected && {
      caption: 'GIPL 2.0 permafrost model, 5-model average',
      columns: ['Era', 'Scenario', 'Ground temperature at 1 m', 'Depth to permafrost', 'Talik thickness'],
      rows: rows.map((r) => [
        r.era,
        r.scenario,
        measure(r.ground1m, '°C', units),
        permafrostDepth(r.top, r.frozenYears, r.of, units),
        permafrostDepth(r.talik, r.frozenYears, r.of, units),
      ]),
    },
  }
}

// ---------------------------------------------------------------------------
// Wildfire: ALFRESCO flammability (HUC-12 mean) and /fire/point
// ---------------------------------------------------------------------------

/** 0.0051 -> "0.51%": the simulated chance that a given spot burns in a year. */
const percent = (value) => (Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : '—')
/** 0.0051 -> "about once every 196 years". */
const returnInterval = (value) => `about once every ${Math.round(1 / value)} years`

export function wildfireSection(flammability, fire) {
  const history = ['1950-1979', '1980-2008'].map((era) => [era, flammability?.[era]?.['MODEL-SPINUP']?.historical])
  const projected = ['2010-2039', '2040-2069', '2070-2099'].map((era) => [era, flammability?.[era]?.['5modelAvg']])
  const simulated = [...history.map(([, value]) => value), ...projected.flatMap(([, v]) => [v?.rcp45, v?.rcp85])].some(
    Number.isFinite,
  ) // outside the ALFRESCO domain (glaciers, open water) every value is NaN
  const fires = Object.entries(fire?.hist_fire || {})
    .map(([name, year]) => ({ name, year: Number(year) }))
    .sort((a, b) => a.year - b.year)
  if (!simulated && !fires.length && !fire?.lc?.type) return { none: 'No wildfire data at this location.' }

  const sentences = []
  const recent = history[1][1]
  const late = projected[2][1]?.rcp85
  if (recent === 0 && late === 0) {
    sentences.push('ALFRESCO simulates no burning in this watershed, historically or by 2070–2099 under RCP 8.5.')
  } else if (Number.isFinite(recent) && Number.isFinite(late)) {
    const chance = (value) => (value > 0 ? `${percent(value)} (${returnInterval(value)})` : '0%')
    sentences.push(
      `ALFRESCO simulates a ${chance(recent)} chance a year that a given spot in this watershed burns in 1980–2008, and ${chance(late)} in 2070–2099 under RCP 8.5.`,
    )
  }
  if (fires.length) {
    const named = fires.slice(-3).map((f) => `${f.name} (${f.year})`)
    const more = fires.length > 3 ? ` and ${fires.length - 3} earlier` : ''
    sentences.push(`Recorded fires at this point: ${named.join(', ')}${more}.`)
  }

  return {
    lead: sentences.join(' ') || 'No flammability simulation for this area.',
    facts: [
      fire?.lc?.type && ['Land cover', fire.lc.type],
      simulated && flammability.huc_id && ['Area summarised', `HUC-12 watershed ${flammability.huc_id}`],
    ].filter(Boolean),
    table: simulated && {
      caption: 'ALFRESCO chance of burning in a year: historical, then 5-model average',
      columns: ['Era', 'Historical', 'RCP 4.5', 'RCP 8.5'],
      rows: [
        ...history.map(([era, value]) => [era.replace('-', '–'), percent(value), '', '']),
        ...projected.map(([era, values]) => [
          era.replace('-', '–'),
          '',
          percent(values?.rcp45),
          percent(values?.rcp85),
        ]),
      ],
    },
    fires,
  }
}

// ---------------------------------------------------------------------------
// Hydrology: /hydrology/point (decadal monthly values, 10 CMIP5 models)
// ---------------------------------------------------------------------------

const HYDRO_ERAS = {
  '1980–2009': ['1980-1989', '1990-1999', '2000-2009'],
  '2040–2069': ['2040-2049', '2050-2059', '2060-2069'],
  '2070–2099': ['2070-2079', '2080-2089', '2090-2099'],
}
// [variable, label, how a year is made from 12 monthly values]
const HYDRO_ROWS = [
  ['pcp', 'Precipitation', 'sum'],
  ['runoff', 'Runoff', 'sum'],
  ['evap', 'Evapotranspiration', 'sum'],
  ['snow_melt', 'Snowmelt', 'sum'],
  ['swe', 'Peak snow water equivalent', 'max'],
]
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Mean over models, decades (and the given scenarios) of each year's sum or maximum. */
function hydroValue(raw, variable, how, decades, scenarioKeys) {
  const years = []
  for (const model of Object.values(raw)) {
    for (const scenario of scenarioKeys) {
      for (const decade of decades) {
        const monthly = finite(MONTHS.map((m) => model?.[scenario]?.[m]?.[decade]?.[variable]))
        if (monthly.length === 12) years.push(how === 'sum' ? monthly.reduce((a, b) => a + b) : Math.max(...monthly))
      }
    }
  }
  return mean(years)
}

export function hydrologySection(raw, units) {
  if (!raw) return { none: 'No hydrology data at this location.' }
  const columns = [
    ['1980–2009', ['rcp45', 'rcp85']], // both runs share the historical period; average them
    ...['2040–2069', '2070–2099'].flatMap((era) => SCENARIOS.map(([key, label]) => [`${era} ${label}`, [key], era])),
  ]
  const values = HYDRO_ROWS.map(([variable, label, how]) => ({
    variable,
    label,
    values: columns.map(([title, keys, era]) => hydroValue(raw, variable, how, HYDRO_ERAS[era || title], keys)),
  }))

  const [pcp, , , , swe] = values
  const last = columns.length - 1 // 2070–2099 RCP 8.5
  const lead =
    `Annual precipitation (model mean) is ${measure(pcp.values[0], 'mm', units, 0)} for 1980–2009 and ` +
    `${measure(pcp.values[last], 'mm', units, 0)} for 2070–2099 under RCP 8.5; peak snow water equivalent goes from ` +
    `${measure(swe.values[0], 'mm', units, 0)} to ${measure(swe.values[last], 'mm', units, 0)}.`

  return {
    lead,
    table: {
      caption:
        'Annual totals (peak for snow water equivalent), mean of 10 models (years with missing months are left out)',
      columns: ['', ...columns.map(([title]) => title)],
      rows: values.map((row) => [row.label, ...row.values.map((v) => measure(v, 'mm', units, 0))]),
    },
  }
}

// ---------------------------------------------------------------------------
// Spruce beetles: /beetles/point (climate protection level by era)
// ---------------------------------------------------------------------------

const BEETLE_ERAS = ['2010-2039', '2040-2069', '2070-2099']
const SNOWPACKS = ['low', 'medium']

/** Most common protection level across models: {level, count, of}, or {tie: [[level, n], …]} when two lead. */
function consensus(levels) {
  const present = levels.filter(Boolean)
  if (!present.length) return null
  const ranked = [...Map.groupBy(present, (level) => level)].map(([level, list]) => [level, list.length])
  ranked.sort((a, b) => b[1] - a[1])
  if (ranked[1] && ranked[1][1] === ranked[0][1]) return { tie: ranked, of: present.length }
  return { level: ranked[0][0], count: ranked[0][1], of: present.length }
}

/** "high", "minimal (3 of 4 models)" or "mixed (2 high, 2 none)". */
function levelText(c) {
  if (!c) return '—'
  if (c.tie) return `mixed (${c.tie.map(([level, n]) => `${n} ${level}`).join(', ')})`
  return c.count === c.of ? c.level : `${c.level} (${c.count} of ${c.of} models)`
}

export function beetleSection(raw) {
  if (!raw) return { none: 'No spruce beetle data here (outside the modelled spruce forest).' }
  const historical = raw['1988-2017']?.Daymet?.Historical
  const cell = (era, scenario, snowpack) =>
    consensus(Object.values(raw[era] || {}).map((model) => model?.[scenario]?.[snowpack]?.['climate-protection']))

  const rows = SCENARIOS.flatMap(([key, label]) =>
    SNOWPACKS.map((snowpack) => [
      `${label}, ${snowpack} snowpack`,
      ...BEETLE_ERAS.map((era) => levelText(cell(era, key, snowpack))),
    ]),
  )
  const then = historical?.medium?.['climate-protection']
  const late = cell('2070-2099', 'rcp85', 'medium')
  const sentences = []
  if (then)
    sentences.push(`Climate protection from spruce beetle outbreaks is ${then} for 1988–2017 (medium snowpack).`)
  if (late) sentences.push(`By 2070–2099 under RCP 8.5 it is ${levelText(late)}.`)

  return {
    lead: sentences.join(' '),
    facts: historical
      ? [
          ['1988–2017, low snowpack (Daymet)', historical.low?.['climate-protection'] ?? '—'],
          ['1988–2017, medium snowpack (Daymet)', then ?? '—'],
        ]
      : [],
    table: {
      caption: 'Climate protection from outbreaks (high, minimal or none): most common level across 4 models',
      columns: ['Scenario', ...BEETLE_ERAS.map((era) => era.replace('-', '–'))],
      rows,
    },
  }
}

// ---------------------------------------------------------------------------
// Whole report
// ---------------------------------------------------------------------------

/** Run one section; a failed request becomes {error} instead of failing the report. */
async function section(urls, build) {
  try {
    const raws = await Promise.all(urls.map(getJson))
    return { ...build(...raws), sources: urls }
  } catch {
    return { error: 'EarthMaps did not answer for this dataset. Try again later.', sources: urls }
  }
}

// Each section is requested on its own (POST /report with a section name), so
// the browser can show one as soon as it is ready instead of waiting for the slowest.
const SECTIONS = {
  permafrost: (at, units) => section([`${API}/permafrost/point/${at}`], (raw) => permafrostSection(raw, units)),
  wildfire: (at) => section([`${API}/alfresco/flammability/local/${at}`, `${API}/fire/point/${at}`], wildfireSection),
  hydrology: (at, units) => section([`${API}/hydrology/point/${at}`], (raw) => hydrologySection(raw, units)),
  beetles: (at) => section([`${API}/beetles/point/${at}`], beetleSection),
}
export const reportSections = Object.keys(SECTIONS)

/** One report section for a location [lat, lon], in the given unit system. */
export function reportSection(name, [lat, lon], units = 'metric') {
  if (!Object.hasOwn(SECTIONS, name)) throw Error('Unknown report section')
  return SECTIONS[name](`${lat}/${lon}`, units)
}
