import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { initial, series, validate, messages, pointPlace, parsePointPlace, placeLabel } from './climate.mjs'
import {
  parseCapabilities,
  validateLayers,
  promptIndex,
  coverageDetails,
  applyCoverageDetails,
  isExperimental,
} from './wms.mjs'
import { checkPoint, nearestPlace } from './point.mjs'

const loadData = (name) => JSON.parse(readFileSync('data/' + name + '.json'))

test('real July values from the saved responses', () => {
  const expectedJuly2050 = { Fairbanks: 16.3, Anchorage: 15.6 }
  for (const [place, value] of Object.entries(expectedJuly2050)) {
    const row = series(loadData(place), initial, place, 'ssp585')
    assert.equal(row.values.at(-1), value)
  }
})

test('incomplete years stay missing', () => {
  const onlyJanuary = { Ensemble: { ssp585: { '2030-01': { tas: 0 } } } }
  const annual = { ...initial, month: 0 }
  assert.equal(series(onlyJanuary, annual, 'A', 'ssp585').values[0], null)
})

test('only supported selections pass', () => {
  const places = loadData('places')
  assert.deepEqual(validate(initial, places), initial)

  const invalid = [
    { views: ['script'] },
    { places: ['__proto__'] },
    { start: 1900 },
    { month: 13 },
    { scenarios: ['historical'] }, // initial years are 2030–2050
    { variable: 'bogus' },
  ]
  for (const change of invalid) {
    assert.throws(() => validate({ ...initial, ...change }, places), undefined, JSON.stringify(change))
  }
})

test('A2UI layout follows the requested components', () => {
  const [, , layout] = messages({ ...initial, views: ['DataTable'] }, {})
  const root = layout.updateComponents.components[0]
  assert.deepEqual(root.children, ['DataTable'])
})

// ---------------------------------------------------------------------------
// WMS catalog
// ---------------------------------------------------------------------------

const capabilities = (layers) => `<?xml version="1.0"?>
<WMS_Capabilities version="1.3.0" xmlns="http://www.opengis.net/wms" xmlns:xlink="http://www.w3.org/1999/xlink">
  <Capability><Layer><Title>Root</Title>${layers}</Layer></Capability>
</WMS_Capabilities>`

const geoserverXml = capabilities(`
  <Layer><Name>fire:lightning</Name><Title>Monthly lightning</Title><Abstract>Strikes per month</Abstract>
    <Dimension name="time" units="ISO8601" default="2015-06-01T00:00:00Z">2015-05-01T00:00:00.000Z,2015-06-01T00:00:00.000Z</Dimension>
    <Style><Name>lightning</Name><Title>Lightning</Title>
      <LegendURL><OnlineResource xlink:href="https://gs.example/legend.png"/></LegendURL></Style>
  </Layer>
  <Layer><Title>Group</Title><Layer><Name>nested:permafrost</Name><Title>Permafrost</Title></Layer></Layer>`)

const rasdamanXml = capabilities(`
  <Layer><Name>freezing_index</Name><Title>freezing_index</Title>
    <Abstract>&lt;ows:AdditionalParameters&gt;&lt;ows:Name&gt;size&lt;/ows:Name&gt;&lt;/ows:AdditionalParameters&gt;</Abstract>
    <Dimension name="year">1950,1951</Dimension>
    <Style><Name>midcentury</Name><Title>midcentury</Title>
      <Abstract>Mid-Century 2040-2069 &lt;rasdaman&gt;&lt;ColorTableDefinition&gt;{"type": "intervals", "colorTable": {"-9999": [0,0,0,0], "1000": [10,20,30,255], "0": [1,2,3,255]}}&lt;/ColorTableDefinition&gt;&lt;/rasdaman&gt;</Abstract></Style>
    <Style><Name>historical</Name><Title>historical</Title><Abstract>Historical 1980-2009</Abstract></Style>
  </Layer>
  <Layer><Name>daily_raw</Name><Title>daily_raw</Title><Dimension name="time">"2015-01-01T12:00:00.000Z"</Dimension></Layer>`)

const catalog = {
  layers: [...parseCapabilities(geoserverXml, 'geoserver'), ...parseCapabilities(rasdamanXml, 'rasdaman')],
}
const layer = (id) => catalog.layers.find((entry) => entry.id === id)

test('capabilities: GeoServer layers keep dimensions, legends and nested layers', () => {
  assert.deepEqual(
    catalog.layers.map((entry) => entry.id),
    ['geoserver:fire:lightning', 'geoserver:nested:permafrost', 'rasdaman:freezing_index'],
  )
  const lightning = layer('geoserver:fire:lightning')
  assert.equal(lightning.title, 'Monthly lightning')
  assert.equal(lightning.styles[0].legendUrl, 'https://gs.example/legend.png')
  assert.deepEqual(lightning.dims[0].values, ['2015-05-01T00:00:00.000Z', '2015-06-01T00:00:00.000Z'])
  assert.equal(lightning.dims[0].default, '2015-05-01T00:00:00.000Z') // advertised default isn't a listed value
})

test('capabilities: Rasdaman keeps only styled layers, with readable styles and legends', () => {
  const freezing = layer('rasdaman:freezing_index')
  assert.equal(freezing.title, 'freezing index')
  assert.equal(freezing.abstract, '') // OWS metadata stripped
  assert.deepEqual(freezing.dims, []) // styles fix the slice
  assert.equal(freezing.styles[0].description, 'Mid-Century 2040-2069')
  assert.deepEqual(
    freezing.styles[0].colorTable.entries.map((e) => e.value),
    ['0', '1000'], // sorted numerically, transparent no-data dropped
  )
  assert.equal(freezing.styles[1].colorTable, null)
})

test('layer selections are checked against the catalog', () => {
  assert.deepEqual(validateLayers(undefined, catalog), [])
  assert.deepEqual(validateLayers([{ id: 'rasdaman:freezing_index' }], catalog), [
    { id: 'rasdaman:freezing_index', style: 'midcentury', dims: {}, opacity: 0.75 },
  ])
  assert.deepEqual(
    validateLayers(
      [{ id: 'geoserver:fire:lightning', dims: { time: '2015-06-01T00:00:00.000Z' }, opacity: 5 }],
      catalog,
    ),
    [{ id: 'geoserver:fire:lightning', style: 'lightning', dims: { time: '2015-06-01T00:00:00.000Z' }, opacity: 1 }],
  )

  const invalid = [
    'not a list',
    [{ id: 'rasdaman:daily_raw' }], // excluded from the catalog
    [{ id: 'rasdaman:freezing_index', style: 'bogus' }],
    [{ id: 'geoserver:fire:lightning', dims: { time: '1999-01-01' } }],
    [{ id: 'geoserver:fire:lightning' }, { id: 'geoserver:fire:lightning' }],
    Array.from({ length: 5 }, (_, i) => ({ id: 'x' + i })),
  ]
  for (const layers of invalid) assert.throws(() => validateLayers(layers, catalog), undefined, JSON.stringify(layers))
})

test('prompt index lists ids with styles or dimension values', () => {
  const lines = promptIndex(catalog).split('\n')
  assert.equal(lines.length, 3)
  assert.match(lines[0], /^geoserver:fire:lightning \| Monthly lightning \| time: 2015-05-01/)
  assert.match(lines[2], /styles: midcentury \(Mid-Century 2040-2069\); historical/)
})

// ---------------------------------------------------------------------------
// Explore a point
// ---------------------------------------------------------------------------

test('clicked points must be in Alaska or northwestern Canada', () => {
  assert.deepEqual(checkPoint(64.84123456, -147.72), { lat: 64.8412, lon: -147.72 })
  assert.deepEqual(checkPoint(52.9, 173.1), { lat: 52.9, lon: 173.1 }) // Attu, west of the antimeridian
  for (const [lat, lon] of [
    [30, -147],
    [64, 0],
    [NaN, -147],
  ]) {
    assert.throws(() => checkPoint(lat, lon))
  }
})

test('nearest community', () => {
  const places = loadData('places')
  assert.deepEqual(nearestPlace({ lat: 64.84, lon: -147.72 }, places), { name: 'Fairbanks', km: 0 })
  assert.equal(nearestPlace({ lat: 61.3, lon: -149.9 }, places).km < 15, true)
})

test('map points can be places in the comparison', () => {
  const places = loadData('places')
  const point = pointPlace(64.68304, -148.53789)
  assert.equal(point, '64.6830,-148.5379')
  assert.deepEqual(parsePointPlace(point), { lat: 64.683, lon: -148.5379 })
  assert.equal(placeLabel(point), '64.683°N 148.538°W')
  assert.equal(placeLabel('Fairbanks'), 'Fairbanks')

  const withPoint = validate({ ...initial, places: ['Fairbanks', point] }, places)
  assert.deepEqual(withPoint.places, ['Fairbanks', point])
  assert.equal(series({}, initial, point, 'ssp585').label, '64.683°N 148.538°W · SSP585')

  for (const bad of ['64.68,-148.53', '30.0000,-148.0000', '64.6830,-148.5379; drop', '__proto__']) {
    assert.throws(() => validate({ ...initial, places: [bad] }, places), undefined, bad)
  }
})

test('Zeus titles and units come from DescribeCoverage metadata', () => {
  // Trimmed from real Zeus DescribeCoverage responses.
  const rasTitle = `<swe:field name="air_freezing_index_Fdays"/><ras:Title>'Air Freezing Index (°F⋅days)'</ras:Title>`
  const oneBand = `<ras:title>Climatologies of downscaled, bias-adjusted CMIP6 data for Alaska</ras:title>
    <swe:field name="days_above"/><ras:days_above><ras:long_name>number of days per year with daily
    maximum temperature above threshold</ras:long_name><ras:units>d</ras:units></ras:days_above>`
  const cfTitle = `<ras:title>CMIP6 Monthly Data on a Common Grid, from 13 models</ras:title>
    <swe:field name="clt"/><swe:field name="tas"/>`

  assert.deepEqual(coverageDetails(rasTitle), { title: 'Air Freezing Index (°F⋅days)', units: '°F⋅days' })
  assert.deepEqual(coverageDetails(oneBand), {
    title: 'Days per year with daily maximum temperature above threshold',
    units: 'days',
  })
  assert.deepEqual(coverageDetails(cfTitle), { title: 'CMIP6 Monthly Data on a Common Grid', units: null })
  assert.deepEqual(coverageDetails('<nothing/>'), { title: null, units: null })

  const shared = { title: 'CMIP6 CFFDRS Data', units: null }
  const details = new Map([
    ['cmip6_bui', shared],
    ['cmip6_fwi', shared],
    ['tmax_daily', { title: 'Daily maximum temperature', units: '°C' }],
    ['tmax_daily_patch31d', { title: 'Daily maximum temperature', units: '°C' }],
  ])
  const names = [...details.keys(), 'piak_collab_wms']
  const entries = applyCoverageDetails(
    names.map((name) => ({ name, title: name })),
    details,
  )
  assert.deepEqual(
    entries.map((entry) => [entry.title, entry.units]),
    [
      ['CMIP6 CFFDRS Data (BUI)', undefined],
      ['CMIP6 CFFDRS Data (FWI)', undefined],
      ['Daily maximum temperature', '°C'],
      ['Daily maximum temperature (patch31d)', '°C'],
      ['Piak collab', undefined], // no metadata: the name, tidied
    ],
  )
})

test('test and playground layers are flagged and left out of the prompt index', () => {
  const entry = (name, title = name) => ({ id: 'geoserver:' + name, name, title, styles: [], dims: [] })
  const hidden = [
    entry('playground:fire_points', 'fires'),
    entry('test_places_over_data', 'Test Layer Composition'),
    entry('all_boundaries:Testing', 'new_all_areas'),
    entry('all_boundaries:all_areas_temp', '(Temporary) All Areas with HUC12s for Testing'),
    entry('environmental_hazard_index_test', 'Environmental Hazard Index (TEST: not final)'),
  ]
  const shown = [
    entry('annual_mean_temp', 'Mean Annual Temperature'),
    entry('alaska_wildfires:latest_fires', 'Latest fires'),
    entry('contest_areas', 'Contested areas'),
  ]
  assert.deepEqual(hidden.filter(isExperimental), hidden)
  assert.deepEqual(shown.filter(isExperimental), [])

  const index = promptIndex({ layers: [...hidden, ...shown] })
  assert.deepEqual(
    index.split('\n').map((line) => line.split(' | ')[0]),
    shown.map((e) => e.id),
  )
})

test('summaries: numbers computed in code, Claude wording accepted only with those numbers', async () => {
  const { summaryFacts, summaryText, checkedSummary } = await import('./summary.mjs')
  const p = { ...initial, start: 2030, end: 2037, month: 7 } // 8 years: compare 2-year windows
  const rows = [
    { place: 'Fairbanks', scenario: 'ssp585', values: [14, 14.2, 14.4, 14.6, 14.8, 15, 15.2, 15.44] },
    { place: '64.6830,-148.5380', scenario: 'ssp585', values: [10, 10, null, 10, 10, 10, 10.02, 10] },
  ]
  const facts = summaryFacts(rows, p)
  const [rising, flat] = facts.series

  assert.equal(facts.measure, 'July mean air temperature')
  assert.deepEqual(rising.early, { years: '2030–2031', average: '14.1 °C' })
  assert.deepEqual(rising.late, { years: '2036–2037', average: '15.3 °C' })
  assert.equal(rising.change, '+1.2 °C') // 15.3 - 14.1, from the averages as shown
  assert.equal(rising.trendPerDecade, null) // fewer than 10 years
  assert.deepEqual(rising.highest, { year: 2037, value: '15.4 °C' })
  assert.equal(flat.direction, 'flat')

  const text = summaryText(facts)
  assert.match(text, /^In Fairbanks under SSP585, July mean air temperature is projected to rise by 1\.2 °C/)
  assert.match(
    text,
    /At 64\.683°N 148\.538°W under SSP585, July mean air temperature is projected to stay near 10\.0 °C/,
  )
  assert.match(text, /Over 2030–2037, the average is Fairbanks 14\.7 °C and 64\.683°N 148\.538°W 10\.0 °C\./)

  const good = 'Fairbanks warms by 1.2 °C under SSP585, from 14.1 °C in 2030–2031 to 15.3 °C in 2036–2037.'
  assert.equal(checkedSummary(good, facts), good)
  assert.equal(checkedSummary('Fairbanks warms by about 1 °C by 2037.', facts), null) // "1" is not a computed number
  assert.equal(checkedSummary('Fairbanks may warm 3.5 °C by 2100.', facts), null)
  assert.equal(checkedSummary('**Fairbanks** warms by 1.2 °C.', facts), null) // markdown
  assert.equal(checkedSummary('', facts), null)
})

test('the Ensemble series carries the range across individual models', () => {
  const july = (value) => ({ '2030-07': { tas: value } })
  const raw = {
    Ensemble: { ssp585: july(15) },
    A: { ssp585: july(12) },
    B: { ssp585: july(18.5) },
    C: { ssp585: july(14) },
    D: { ssp245: july(30) }, // other scenario only: not part of the SSP585 range
  }
  const p = { ...initial, start: 2030, end: 2030, month: 7 }

  assert.deepEqual(series(raw, p, 'Fairbanks', 'ssp585').spread, { models: 3, low: [12], high: [18.5] })
  // A single chosen model has no range; nor does a scenario with fewer than three models.
  assert.equal(series(raw, { ...p, model: 'A' }, 'Fairbanks', 'ssp585').spread, undefined)
  assert.equal(series(raw, p, 'Fairbanks', 'ssp245').spread, undefined)

  // From the saved Fairbanks response: 12 models, and the ensemble stays inside their range.
  const real = series(loadData('Fairbanks'), initial, 'Fairbanks', 'ssp585')
  assert.equal(real.spread.models, 12)
  assert.ok(real.values.every((v, i) => real.spread.low[i] <= v && v <= real.spread.high[i]))
})

test('units and change from the 1981–2010 baseline', async () => {
  const { summaryFacts, summaryText } = await import('./summary.mjs')
  const { displayUnit, formatValue } = await import('./climate.mjs')
  const july = (year, value) => ({ [`${year}-07`]: { tas: value } })
  const baselineYears = (value) => Object.assign({}, ...Array.from({ length: 30 }, (_, i) => july(1981 + i, value)))
  const raw = {
    Ensemble: { ssp585: july(2050, 15) },
    A: { ssp585: july(2050, 13) },
    B: { ssp585: july(2050, 20) },
    C: { ssp585: july(2050, 16) },
  }
  // Model B runs warm overall: measured from its own baseline, its change is ordinary.
  const baselineRaw = {
    Ensemble: { historical: baselineYears(12) },
    A: { historical: baselineYears(11) },
    B: { historical: baselineYears(18) },
    C: { historical: baselineYears(12.5) },
  }
  const p = { ...initial, start: 2050, end: 2050, month: 7 }
  const row = (options) => series(raw, { ...p, ...options }, 'Fairbanks', 'ssp585', baselineRaw)

  assert.deepEqual(row({ units: 'us' }).values, [59]) // 15 °C
  assert.deepEqual(row({ baseline: true }), {
    ...row({ baseline: true }),
    values: [3],
    baseline: 12,
    spread: { models: 3, low: [2], high: [3.5] }, // per-model changes: 2, 2, 3.5
  })
  const usChange = row({ units: 'us', baseline: true })
  assert.deepEqual([usChange.values, usChange.baseline], [[5.4], 53.6]) // a change has no +32 offset
  assert.equal(displayUnit({ ...p, units: 'us' }), '°F')
  assert.equal(displayUnit({ ...p, variable: 'clt', units: 'us' }), '%') // no US unit: unchanged
  assert.equal(formatValue(5.4, { baseline: true }), '+5.4')
  assert.equal(formatValue(-0.04, { baseline: true }), '0.0') // no "-0.0"
  assert.equal(formatValue(0.04, { baseline: true }), '0.0') // no "+0.0"

  // Too few baseline years: no baseline, so the server reports it rather than showing values.
  const shortBaseline = { Ensemble: { historical: july(1990, 12) } }
  assert.equal(series(raw, { ...p, baseline: true }, 'Fairbanks', 'ssp585', shortBaseline).baseline, null)

  assert.throws(() => validate({ ...initial, units: 'imperial' }, loadData('places')), /Unsupported selection/)
  assert.throws(() => validate({ ...initial, baseline: 'yes' }, loadData('places')), /Unsupported selection/)

  const changeText = summaryText(summaryFacts([usChange], { ...p, units: 'us', baseline: true }))
  assert.match(
    changeText,
    /projected to average \+5\.4 °F in 2050 and \+5\.4 °F in 2050 compared with its 1981–2010 average of 53\.6 °F/,
  )
})

test('era styles: siblings found from stated years, and the slider year picks one', async () => {
  const { eraStyles } = await import('./wms.mjs')
  const { eraStyleFor } = await import('./src/eras.js')
  const style = (name, description = '') => ({ name, title: name, description })
  const styles = [
    style('ardac_freezing_index_historical_era', 'Historical 1980-2009 Freezing Index'),
    style('ardac_freezing_index_midcentury_era', 'Mid-Century 2040-2069 Freezing Index'),
    style('ardac_freezing_index_latecentury_era', 'Late-Century 2070-2099 Freezing Index'),
    style('magt1m_2021_2039'), // years in the name, but no sibling: not an era style
    style('ardac_indicator_su_midcentury_era', 'Mid-Century Summer Days'), // no stated years
  ]
  const eras = eraStyles(styles)
  assert.deepEqual(
    Object.keys(eras),
    styles.slice(0, 3).map((s) => s.name),
  )
  assert.deepEqual(eras.ardac_freezing_index_midcentury_era, { years: [2040, 2069], family: 'ardac_freezing_index' })

  const entry = { styles: styles.map((s) => ({ ...s, ...(eras[s.name] && { era: eras[s.name] }) })) }
  const pick = (current, year) => eraStyleFor(entry, current, year)
  assert.equal(pick('ardac_freezing_index_historical_era', 2045), 'ardac_freezing_index_midcentury_era')
  assert.equal(pick('ardac_freezing_index_historical_era', 2005), 'ardac_freezing_index_historical_era')
  assert.equal(pick('ardac_freezing_index_historical_era', 2030), null) // between eras: keep the current style
  assert.equal(pick('ardac_indicator_su_midcentury_era', 2045), null) // not an era style
})
