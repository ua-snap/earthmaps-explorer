import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { initial, series, validate, messages } from './climate.mjs'
import { mapUrl } from './raster.mjs'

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

test('WMS parameters constrained', () => {
  assert.match(mapUrl(new URLSearchParams('date=2050-07-01&scenario=ssp585')), /7ModelAvg_ssp585/)
  assert.throws(() => mapUrl(new URLSearchParams('date=2050-07-01&scenario=foo')))
})

test('A2UI layout follows the requested components', () => {
  const [, , layout] = messages({ ...initial, views: ['DataTable'] }, {})
  const root = layout.updateComponents.components[0]
  assert.deepEqual(root.children, ['DataTable'])
})
