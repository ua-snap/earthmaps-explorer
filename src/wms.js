// Browser side of the WMS layer catalog: load it once from the server and
// turn a selection's layer entries into Leaflet WMS tile layers.

import L from 'leaflet'

let catalogPromise

/** The catalog from /wms/catalog ({sources, layers, errors}), fetched once per page. */
export function loadCatalog() {
  catalogPromise ??= fetch('/wms/catalog')
    .then(async (response) => {
      const data = await response.json()
      if (!response.ok) throw Error(data.error || 'Layer catalog unavailable')
      data.byId = new Map(data.layers.map((entry) => [entry.id, entry]))
      return data
    })
    .catch((e) => {
      catalogPromise = null // allow a retry later
      throw e
    })
  return catalogPromise
}

/** WMS 1.3.0 parameter name for a dimension: TIME, ELEVATION, or DIM_<NAME>. */
function dimensionParam(name) {
  const upper = name.toUpperCase()
  return upper === 'TIME' || upper === 'ELEVATION' ? upper : 'DIM_' + upper
}

/** Leaflet WMS options for one selected layer ({id, style, dims, opacity}). */
export function wmsOptions(layer, entry) {
  const options = {
    layers: entry.name,
    styles: layer.style || '',
    format: 'image/png',
    transparent: true,
    version: '1.3.0',
    opacity: layer.opacity,
    tileSize: 512, // fewer requests; Rasdaman renders each one from the full coverage
  }
  for (const [name, value] of Object.entries(layer.dims || {})) options[dimensionParam(name)] = value
  return options
}

export function createWmsLayer(layer, entry, catalog) {
  return L.tileLayer.wms(catalog.sources[entry.source].url, wmsOptions(layer, entry))
}

/**
 * Simple search: every word must appear in the id, title or abstract.
 * Test and playground layers are skipped unless `includeExperimental`.
 */
export function searchCatalog(catalog, query, { includeExperimental = false, limit = 12 } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return catalog.layers
    .filter((entry) => {
      if (entry.experimental && !includeExperimental) return false
      const haystack = (entry.id + ' ' + entry.title + ' ' + entry.abstract).toLowerCase()
      return words.every((word) => haystack.includes(word))
    })
    .slice(0, limit)
}
