// "Explore a point": values at one clicked location for everything the map shows.
//
//  - The selected CMIP6 variable as a yearly series from the EarthMaps point API
//    (same model, scenarios, years and month as the charts).
//  - Each WMS layer's value there:
//      GeoServer: WMS GetFeatureInfo (JSON).
//      Rasdaman:  Zeus has no GetFeatureInfo, so we run the style's own WCPS
//                 expression (the one that draws the map) sliced at the point,
//                 through WCS ProcessCoverages.
//  - The nearest community from data/places.json.

import proj4 from 'proj4'
import { series, checkPoint, BASELINE, baselineLabel } from './climate.mjs'

export { checkPoint } // re-exported for server.mjs
import { sources } from './wms.mjs'

const EARTHMAPS_TIMEOUT_MS = 30_000
const LAYER_TIMEOUT_MS = 12_000 // keep a slow layer from holding up the whole panel
const CACHE_LIMIT = 50

// Projections used by the WMS coverages (EPSG:4326 is built into proj4).
proj4.defs(
  'EPSG:3338',
  '+proj=aea +lat_0=50 +lon_0=-154 +lat_1=55 +lat_2=65 +x_0=0 +y_0=0 +datum=NAD83 +units=m +no_defs',
)
proj4.defs('EPSG:3572', '+proj=laea +lat_0=90 +lon_0=-150 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs')

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const cache = new Map()

/** fetch() with a timeout and a small FIFO cache of successful bodies. */
async function cachedFetch(url, parse, timeout = LAYER_TIMEOUT_MS) {
  if (cache.has(url)) return cache.get(url)
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout) })
  if (!response.ok) throw Error('HTTP ' + response.status)
  const value = await parse(response)
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value)
  cache.set(url, value)
  return value
}

/** Missing-data markers used by these services. */
const isNoData = (v) => typeof v !== 'number' || !Number.isFinite(v) || v === -9999 || v < -1e30 || v > 1e30

/** Great-circle distance in km. */
function distanceKm([lat1, lon1], [lat2, lon2]) {
  const rad = Math.PI / 180
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(a))
}

export function nearestPlace(point, places) {
  let best = null
  for (const [name, coords] of Object.entries(places)) {
    const km = distanceKm([point.lat, point.lon], coords)
    if (!best || km < best.km) best = { name, km }
  }
  return best && { name: best.name, km: Math.round(best.km) }
}

// ---------------------------------------------------------------------------
// CMIP6 series from EarthMaps
// ---------------------------------------------------------------------------

const cmip6Url = (point, p, start, end) =>
  `https://earthmaps.io/cmip6/point/${point.lat}/${point.lon}/${start}/${end}?vars=${p.variable}`

async function cmip6AtPoint(point, p) {
  const url = cmip6Url(point, p, p.start, p.end)
  try {
    const fetchJson = (address) => cachedFetch(address, (r) => r.json(), EARTHMAPS_TIMEOUT_MS)
    const [raw, baselineRaw] = await Promise.all([
      fetchJson(url),
      p.baseline ? fetchJson(cmip6Url(point, p, BASELINE.start, BASELINE.end)) : null,
    ])
    const rows = p.scenarios.map((s) => series(raw, p, 'Point', s, baselineRaw))
    if (p.baseline && rows.some((row) => row.baseline === null)) {
      return { url, rows: [], error: `No ${baselineLabel} baseline for this model here.` }
    }
    if (!rows.some((row) => row.values.some((v) => v !== null))) {
      return { url, rows: [], error: 'No CMIP6 values for this selection here.' }
    }
    return { url, rows }
  } catch {
    return { url, rows: [], error: 'EarthMaps has no CMIP6 data at this point.' }
  }
}

// ---------------------------------------------------------------------------
// GeoServer: GetFeatureInfo
// ---------------------------------------------------------------------------

const HALF_PIXEL_BOX_M = 150 // query a 3×3 image 300 m across, centred on the point

/** WMS 1.3.0 parameter name for a dimension (matches src/wms.js). */
function dimensionParam(name) {
  const upper = name.toUpperCase()
  return upper === 'TIME' || upper === 'ELEVATION' ? upper : 'DIM_' + upper
}

async function geoserverValue(point, layer, entry) {
  const [x, y] = proj4('EPSG:4326', 'EPSG:3338', [point.lon, point.lat])
  const r = HALF_PIXEL_BOX_M
  const params = new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.3.0',
    REQUEST: 'GetFeatureInfo',
    LAYERS: entry.name,
    QUERY_LAYERS: entry.name,
    STYLES: layer.style,
    CRS: 'EPSG:3338',
    BBOX: [x - r, y - r, x + r, y + r].join(','),
    WIDTH: '3',
    HEIGHT: '3',
    I: '1',
    J: '1',
    INFO_FORMAT: 'application/json',
    FEATURE_COUNT: '1',
  })
  for (const [name, value] of Object.entries(layer.dims)) params.set(dimensionParam(name), value)

  const json = await cachedFetch(sources.geoserver.url + '?' + params, (res) => res.json())
  const properties = json.features?.[0]?.properties
  if (!properties) return { value: null }

  // Rasters report a single band (e.g. GRAY_INDEX); vectors report attributes.
  const entries = Object.entries(properties).filter(([, v]) => v !== null && typeof v !== 'object')
  if (entries.length === 1 && typeof entries[0][1] === 'number') {
    return { value: isNoData(entries[0][1]) ? null : entries[0][1] }
  }
  return { value: null, properties: Object.fromEntries(entries.slice(0, 8)) }
}

// ---------------------------------------------------------------------------
// Rasdaman: the style's WCPS expression, sliced at the point
// ---------------------------------------------------------------------------

const coverageInfo = new Map() // coverage id -> {crs, axes: [first, second]}

/** Spatial CRS and spatial axis labels from WCS DescribeCoverage (cached). */
async function describeCoverage(name) {
  if (coverageInfo.has(name)) return coverageInfo.get(name)
  const url = `${sources.rasdaman.url}?SERVICE=WCS&VERSION=2.0.1&REQUEST=DescribeCoverage&COVERAGEID=${encodeURIComponent(name)}`
  const xml = await cachedFetch(url, (r) => r.text())

  const envelope = /<gml:Envelope[^>]*srsName="([^"]+)"[^>]*axisLabels="([^"]+)"/.exec(xml)
  if (!envelope) throw Error('No coverage envelope')
  const epsg = [...envelope[1].matchAll(/EPSG\/0\/(\d+)/g)].at(-1)?.[1]
  const labels = envelope[2].trim().split(/\s+/)

  const info = { crs: 'EPSG:' + epsg, axes: labels.slice(-2) } // spatial axes come last
  coverageInfo.set(name, info)
  return info
}

/** The two spatial slice expressions, e.g. ["X(297000)", "Y(1667000)"]. */
function spatialSlices(point, { crs, axes }) {
  if (crs === 'EPSG:4326') {
    return axes.map((axis) => `${axis}(${/^lat/i.test(axis) ? point.lat : point.lon})`)
  }
  if (!proj4.defs(crs)) throw Error('Unsupported coverage CRS ' + crs)
  const [x, y] = proj4('EPSG:4326', crs, [point.lon, point.lat])
  return [`${axes[0]}(${x.toFixed(1)})`, `${axes[1]}(${y.toFixed(1)})`]
}

async function rasdamanValue(point, layer, entry) {
  const style = entry.styles.find((s) => s.name === layer.style)
  if (!style?.wcps) return { value: null, error: 'Point values are not available for this style.' }

  const info = await describeCoverage(entry.name)
  const query = `for $c in (${entry.name}) return encode((${style.wcps})[${spatialSlices(point, info).join(', ')}], "json")`
  // Rasdaman doesn't decode "+" as a space, so encode spaces as %20 (encodeURIComponent).
  const url = `${sources.rasdaman.url}?SERVICE=WCS&VERSION=2.0.1&REQUEST=ProcessCoverages&QUERY=${encodeURIComponent(query)}`

  const result = JSON.parse(await cachedFetch(url, (r) => r.text()))
  // A style that doesn't fix every non-spatial axis yields a series, not one value.
  if (Array.isArray(result)) return { value: null, error: 'This style returns a series here, not a single value.' }
  const value = Number(result)
  return { value: isNoData(value) ? null : value, units: entry.units } // units from the catalog, if known
}

// ---------------------------------------------------------------------------
// Everything at once
// ---------------------------------------------------------------------------

/**
 * @param point     {lat, lon} from checkPoint()
 * @param selection a validated selection, including validated `layers`
 */
export async function explorePoint(point, selection, catalog, places) {
  const byId = new Map((catalog?.layers || []).map((entry) => [entry.id, entry]))

  const cmip6 = cmip6AtPoint(point, selection) // runs alongside the layer queries
  const layerResults = await Promise.all(
    selection.layers.map(async (layer) => {
      const entry = byId.get(layer.id)
      const base = { id: layer.id, title: entry.title, source: entry.source, style: layer.style }
      try {
        const read = entry.source === 'rasdaman' ? rasdamanValue : geoserverValue
        return { ...base, ...(await read(point, layer, entry)) }
      } catch (e) {
        const timedOut = e.name === 'TimeoutError'
        return {
          ...base,
          value: null,
          error: timedOut ? 'The server took too long to answer.' : 'No value returned here.',
        }
      }
    }),
  )

  return {
    ...point,
    nearest: nearestPlace(point, places),
    cmip6: await cmip6,
    layers: layerResults,
  }
}
