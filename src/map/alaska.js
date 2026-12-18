// Alaska Albers (EPSG:3338) map setup: the CRS and SNAP's basemap.
//
// The map uses EPSG:3338 rather than Web Mercator because SNAP's Rasdaman
// server renders EPSG:3857 incorrectly (transposed), and Albers is the usual
// equal-area projection for Alaska. Every layer is drawn as WMS in this CRS.

import L from 'leaflet'
import 'proj4leaflet'

export const crs = new L.Proj.CRS(
  'EPSG:3338',
  '+proj=aea +lat_0=50 +lon_0=-154 +lat_1=55 +lat_2=65 +x_0=0 +y_0=0 +datum=NAD83 +units=m +no_defs',
  {
    // Metres per pixel at each zoom level; zoom 0 shows the whole North Pacific.
    resolutions: [8192, 4096, 2048, 1024, 512, 256, 128, 64, 32, 16],
    origin: [-5_000_000, 6_000_000],
  },
)

export const GEOSERVER_WMS = 'https://gs.earthmaps.io/geoserver/wms'

/**
 * SNAP's OpenStreetMap-based Alaska basemap, served by GeoServer in EPSG:3338.
 * The "_retina" variant has labels sized for double-density tiles, so it is
 * used (with detectRetina, which requests 2x images) only on HiDPI screens.
 */
export function basemapLayer() {
  return L.tileLayer.wms(GEOSERVER_WMS, {
    layers: L.Browser.retina ? 'atlas_mapproxy:alaska_osm_retina' : 'atlas_mapproxy:alaska_osm',
    detectRetina: true,
    format: 'image/png',
    version: '1.3.0',
    attribution: 'Basemap © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SNAP',
  })
}
