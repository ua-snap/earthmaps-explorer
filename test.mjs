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
import { normalizeName, placeIndex, searchPlaces, resolvePlace } from './places.mjs'
import {
  permafrostSection,
  wildfireSection,
  hydrologySection,
  beetleSection,
  parseEarthMapsJson,
  reportSection,
  reportSections,
} from './report.mjs'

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

test('the place report binds to the list of places, not the series', () => {
  const [, data, layout] = messages(
    { ...initial, views: ['TrendChart', 'PlaceReport'] },
    {
      series: [],
      reports: [{ place: 'Fairbanks', label: 'Fairbanks' }],
    },
  )
  const report = layout.updateComponents.components.find((c) => c.component === 'PlaceReport')
  assert.deepEqual(report.reports, { '@path': '/climate/reports' })
  assert.equal(data.updateDataModel.value.reports[0].place, 'Fairbanks')
  const chart = layout.updateComponents.components.find((c) => c.component === 'TrendChart')
  assert.deepEqual(chart.series, { '@path': '/climate/series' })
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

// ---------------------------------------------------------------------------
// Place reports (small fixtures shaped like the EarthMaps responses)
// ---------------------------------------------------------------------------

test('permafrost report: years without permafrost show as none, units convert', () => {
  const gipl = {}
  for (let year = 2021; year <= 2100; year++) {
    const thawed = year > 2060 // permafrostbase 0 marks a year without permafrost
    const layer = {
      magt1m: year > 2060 ? 2 : -1,
      permafrosttop: thawed ? 0 : 1,
      permafrostbase: thawed ? 0 : 20,
      talikthickness: 0,
    }
    gipl[year] = { 'RCP 4.5': layer, 'RCP 8.5': layer }
  }
  const raw = { jorg: { pfx: 'Discontinuous', ice: 'Low' }, gipl_1km: { '5ModelAvg': gipl } }
  const report = permafrostSection(raw, 'metric')
  assert.match(report.lead, /^Discontinuous permafrost, low ground ice/)
  assert.match(report.lead, /-1\.0 °C in 2021–2050 and 2\.0 °C in 2071–2100, above freezing/)
  assert.match(report.lead, /no permafrost here by 2071–2100/)
  const row = (era) => report.table.rows.find((r) => r[0] === era && r[1] === 'RCP 8.5')
  assert.equal(row('2021–2050')[3], '1.0 m')
  assert.equal(row('2041–2070')[3], '1.0 m (20 of 30 years)')
  assert.equal(row('2071–2100')[3], 'none')

  const us = permafrostSection(raw, 'us')
  assert.equal(us.table.rows.find((r) => r[0] === '2021–2050')[2], '30.2 °F')
  assert.equal(us.table.rows.find((r) => r[0] === '2021–2050')[3], '3.3 ft')

  const noProjections = permafrostSection({ jorg: { pfx: 'Continuous', ice: 'High' } }, 'metric')
  assert.match(noProjections.lead, /projections are not available/)
  assert.equal(noProjections.table, false)
  assert.ok(permafrostSection(null, 'metric').none)
})

test('wildfire report: chance of burning, return interval and recorded fires', () => {
  const flammability = {
    huc_id: 190803071306,
    '1950-1979': { 'MODEL-SPINUP': { historical: 0.004 } },
    '1980-2008': { 'MODEL-SPINUP': { historical: 0.005 } },
    '2070-2099': { '5modelAvg': { rcp45: 0.006, rcp85: 0.01 } },
  }
  const fire = { hist_fire: { Old: '1990', Newer: '2004' }, lc: { type: 'Evergreen forest' } }
  const report = wildfireSection(flammability, fire)
  assert.match(
    report.lead,
    /0\.50% \(about once every 200 years\) chance .* in 1980–2008, and 1\.00% \(about once every 100 years\)/,
  )
  assert.match(report.lead, /Recorded fires at this point: Old \(1990\), Newer \(2004\)\./)
  assert.deepEqual(report.facts[0], ['Land cover', 'Evergreen forest'])
  assert.deepEqual(report.table.rows.at(-1), ['2070–2099', '', '0.60%', '1.00%'])

  const none = wildfireSection({
    '1980-2008': { 'MODEL-SPINUP': { historical: 0 } },
    '2070-2099': { '5modelAvg': { rcp85: 0 } },
  })
  assert.match(none.lead, /simulates no burning/)
  assert.ok(wildfireSection(null, null).none)

  // Outside the ALFRESCO domain EarthMaps sends bare NaN, which JSON.parse rejects
  const glacier = parseEarthMapsJson('{"huc_id":1,"1980-2008":{"MODEL-SPINUP":{"historical":NaN}},"x":[NaN, "NaN"]}')
  assert.deepEqual(glacier.x, [null, 'NaN'])
  assert.ok(wildfireSection(glacier, { hist_fire: {} }).none)
  assert.equal(
    permafrostSection({ jorg: { pfx: 'Glacial', ice: 'Glacier' } }, 'metric').lead.split('.')[0],
    'Mapped as glacier (Jorgenson et al',
  )
})

test('hydrology report: annual sums and peak snow, skipping incomplete years', () => {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const decades = ['1980-1989', '1990-1999', '2000-2009', '2070-2079', '2080-2089', '2090-2099']
  const model = (pcp) => {
    const scenario = {}
    for (const [i, month] of months.entries()) {
      scenario[month] = {}
      for (const decade of decades) {
        const late = decade >= '2070'
        scenario[month][decade] = { pcp: String(pcp * (late ? 2 : 1)), swe: String(i === 2 ? 100 : 10) }
      }
    }
    return { rcp45: scenario, rcp85: scenario }
  }
  const gaps = model(10)
  gaps.rcp85.jan['1980-1989'].pcp = 'None' // one missing month drops that year, not the model
  const report = hydrologySection({ A: model(10), B: gaps }, 'metric') // a partial year would pull 120 mm down
  assert.match(report.lead, /is 120 mm for 1980–2009 and 240 mm for 2070–2099 under RCP 8\.5/)
  assert.match(report.lead, /peak snow water equivalent goes from 100 mm to 100 mm/)
  assert.match(hydrologySection({ A: model(10) }, 'us').lead, /is 4\.7 in for 1980–2009/)
  assert.ok(hydrologySection(null, 'metric').none)
})

test('spruce beetle report: consensus across models, ties shown as mixed', () => {
  const era = (levels) =>
    Object.fromEntries(
      levels.map((level, i) => [
        'M' + i,
        {
          rcp45: { low: { 'climate-protection': 'high' }, medium: { 'climate-protection': 'high' } },
          rcp85: { low: { 'climate-protection': level }, medium: { 'climate-protection': level } },
        },
      ]),
    )
  const raw = {
    '1988-2017': {
      Daymet: { Historical: { low: { 'climate-protection': 'high' }, medium: { 'climate-protection': 'minimal' } } },
    },
    '2010-2039': era(['high', 'high', 'high', 'high']),
    '2040-2069': era(['high', 'high', 'high', 'none']),
    '2070-2099': era(['high', 'high', 'none', 'none']),
  }
  const report = beetleSection(raw)
  assert.match(
    report.lead,
    /is minimal for 1988–2017 \(medium snowpack\)\. By 2070–2099 under RCP 8\.5 it is mixed \(2 high, 2 none\)\./,
  )
  const row = report.table.rows.find((r) => r[0] === 'RCP 8.5, low snowpack')
  assert.deepEqual(row, ['RCP 8.5, low snowpack', 'high', 'high (3 of 4 models)', 'mixed (2 high, 2 none)'])
  assert.deepEqual(report.facts[1], ['1988–2017, medium snowpack (Daymet)', 'minimal'])
  assert.ok(beetleSection(null).none)
})

test('report sections are requested by name, and only known names', async () => {
  assert.deepEqual(reportSections, ['permafrost', 'wildfire', 'hydrology', 'beetles'])
  for (const name of ['nope', 'toString', '__proto__', undefined]) {
    assert.throws(() => reportSection(name, [64.84, -147.72], 'metric'), /Unknown report section/)
  }
})

// ---------------------------------------------------------------------------
// Community search
// ---------------------------------------------------------------------------

const placeData = loadData('places')
const placeNames = loadData('place-names')
const searchIndex = placeIndex(placeData, placeNames)

test('community list: every place has a region, and all lie inside the CMIP6 domain', () => {
  assert.deepEqual(Object.keys(placeNames).sort(), Object.keys(placeData).sort())
  for (const [key, [lat, lon]] of Object.entries(placeData)) {
    assert.ok(lat >= 49.95, key) // CMIP6 point data starts at 49.9476°N
    assert.doesNotThrow(() => checkPoint(lat, lon), key)
  }
  assert.deepEqual(placeData.Fairbanks, [64.84, -147.72]) // the bundled demo responses are for this point
  assert.ok(placeData['Whitehorse, YT'] && placeData['Inuvik, NT'] && placeData['Atlin, BC'])
})

test('community search ignores case, accents and punctuation, and knows other names', () => {
  assert.equal(normalizeName('Łutselkʼe'), 'lutselke')
  assert.equal(normalizeName('Whitehorse, YT'), 'whitehorse yt')
  const keys = (text) => searchPlaces(searchIndex, text).map((r) => r.key)
  assert.equal(keys('fair')[0], 'Fairbanks')
  assert.equal(keys('utqiagvik')[0], 'Utqiaġvik')
  assert.deepEqual(searchPlaces(searchIndex, 'barrow')[0], {
    key: 'Utqiaġvik',
    name: 'Utqiaġvik',
    region: 'Alaska',
    via: 'Barrow',
  })
  assert.deepEqual(keys('minto').slice(0, 2), ['Minto', 'Minto, YT']) // same name on both sides of the border
  assert.ok(keys('whitehorse yt').includes('Whitehorse, YT'))
  assert.equal(keys('fort').length, 8) // capped
  assert.deepEqual(keys('   '), [])
  assert.deepEqual(keys('seattle'), [])
})

test('place names from Claude resolve to one community, or none', () => {
  const resolve = (text) => resolvePlace(searchIndex, text)
  assert.equal(resolve('Fairbanks'), 'Fairbanks')
  assert.equal(resolve('barrow'), 'Utqiaġvik')
  assert.equal(resolve('Whitehorse'), 'Whitehorse, YT')
  assert.equal(resolve('Behchoko'), 'Behchokǫ̀, NT')
  assert.equal(resolve('minto'), 'Minto') // the Alaska key matches exactly; "Minto, YT" needs its territory
  assert.equal(resolve('Minto, YT'), 'Minto, YT')
  assert.equal(resolve('Seattle'), null)
  assert.equal(resolve(''), null)
})
