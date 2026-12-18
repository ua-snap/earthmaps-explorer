// Proxy for the optional Zeus (Rasdaman) WMS precipitation overlay.
// The browser asks /raster?date=YYYY-MM-01&scenario=...; we validate the
// parameters, fetch a fixed-extent PNG from Zeus and cache a few results.

import { scenarios } from './climate.mjs'

const WMS_ENDPOINT = 'https://zeus.snap.uaf.edu/rasdaman/ows'
const FIRST_YEAR = 1965
const PROJECTION_START = 2015
const TIMEOUT_MS = 40_000
const CACHE_LIMIT = 10
const PNG_SIGNATURE = 0x89504e47

const cache = new Map()

/** Build the WMS GetMap URL, rejecting anything outside the supported slices. */
export function mapUrl(params) {
  const date = params.get('date')
  const scenario = params.get('scenario')

  if (!scenarios.includes(scenario) || !/^\d{4}-(0[1-9]|1[0-2])-01$/.test(date)) {
    throw Error('Invalid slice')
  }

  // Historical runs cover 1965–2014; SSP projections start in 2015.
  const year = Number(date.slice(0, 4))
  const isHistoricalYear = year < PROJECTION_START
  if (year < FIRST_YEAR || year > 2100 || isHistoricalYear !== (scenario === 'historical')) {
    throw Error('Invalid year')
  }

  const query = new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.3.0',
    REQUEST: 'GetMap',
    LAYERS: 'cmip6_downscaled_pr_7ModelAvg_' + scenario + '_v2_wcs',
    STYLES: '', // server default style; colours are not calibrated
    CRS: 'EPSG:3857',
    BBOX: '-19600000,7400000,-14300000,11800000', // Alaska, matched by the map's image bounds
    WIDTH: '530',
    HEIGHT: '440',
    TIME: date + 'T12:00:00.000Z',
    FORMAT: 'image/png',
    TRANSPARENT: 'TRUE',
  })
  return WMS_ENDPOINT + '?' + query
}

/** Fetch (or reuse) the PNG for the requested slice. Returns a Buffer. */
export async function raster(params) {
  const url = mapUrl(params)
  if (cache.has(url)) return cache.get(url)

  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok || !response.headers.get('content-type')?.includes('image/png')) {
    throw Error('WMS failed')
  }

  const png = Buffer.from(await response.arrayBuffer())
  if (png.readUInt32BE(0) !== PNG_SIGNATURE) throw Error('Bad PNG')

  // Simple FIFO eviction: drop the oldest entry when full.
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value)
  cache.set(url, png)
  return png
}
