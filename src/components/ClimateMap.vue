<!--
  Leaflet map in Alaska Albers (EPSG:3338): the selected communities with
  their value for one year (chosen with the slider), plus any WMS layers from
  SNAP's GeoServer and Rasdaman, managed in the LayerPanel below the map.
-->
<script setup>
import { ref, reactive, watch, onMounted, onBeforeUnmount } from 'vue'
import L from 'leaflet'
import alaska from '../../data/alaska.json'
import places from '../../data/places.json'
import { variables } from '../../climate.mjs'
import { palette } from '../constants.js'
import { crs, basemapLayer } from '../map/alaska.js'
import { loadCatalog, createWmsLayer, wmsOptions } from '../wms.js'
import LayerPanel from './LayerPanel.vue'

const props = defineProps({
  rows: { type: Array, required: true },
  selection: { type: Object, required: true },
})
// The editable selection's WMS layers ([{id, style, dims, opacity}]), bottom to top.
const layers = defineModel('layers', { type: Array, default: () => [] })

const SLIDER_DEBOUNCE_MS = 400
const FIT_PADDING = [65, 55] // px kept clear around the communities (x, y)
const FIT_MAX_ZOOM = 4
const START_ZOOM_OFFSET = -1 // open one level wider than the tight fit, to show more of Alaska

const mapElement = ref()
const year = ref(props.selection.end)
const basemapStatus = ref('')
const catalog = ref(null)
const catalogError = ref('')
const layerStatus = reactive({}) // layer id -> loading/error text

let map, markers
const drawn = new Map() // layer id -> {leaflet, paramsKey}

/** Tooltip text: "Fairbanks · SSP585 · 16.3 °C / SSP245 · 15.1 °C". */
function markerLabel(place) {
  const { start, variable } = props.selection
  const unit = variables[variable][1]
  const values = props.rows
    .filter((row) => row.place === place)
    .map((row) => row.scenario.toUpperCase() + ' · ' + (row.values[year.value - start] ?? '—') + ' ' + unit)
  return place + ' · ' + values.join(' / ')
}

function drawMarkers() {
  markers.clearLayers()
  props.selection.places.forEach((place, i) => {
    // Use the colour of this place's first series (series are place-major).
    const color = palette[i * props.selection.scenarios.length]
    const label = document.createElement('div')
    label.textContent = markerLabel(place) // textContent, never HTML

    L.circleMarker(places[place], { radius: 8, color: 'white', weight: 3, fillColor: color, fillOpacity: 1 })
      .bindTooltip(label, { permanent: true, direction: 'top', offset: [0, -8] })
      .addTo(markers)
  })
}

/** Bring the Leaflet WMS layers in line with `layers`: add, update, reorder, remove. */
function syncWmsLayers() {
  if (!map || !catalog.value) return
  const wanted = new Set(layers.value.map((layer) => layer.id))

  for (const [id, { leaflet }] of drawn) {
    if (!wanted.has(id)) {
      leaflet.remove()
      drawn.delete(id)
      delete layerStatus[id]
    }
  }

  layers.value.forEach((layer, index) => {
    const entry = catalog.value.byId.get(layer.id)
    if (!entry) return
    const paramsKey = JSON.stringify([layer.style, layer.dims])
    let item = drawn.get(layer.id)

    if (!item) {
      const leaflet = createWmsLayer(layer, entry, catalog.value)
      leaflet
        .on('loading', () => (layerStatus[layer.id] = 'Loading tiles…'))
        .on('load', () => (layerStatus[layer.id] = ''))
        .on('tileerror', () => (layerStatus[layer.id] = 'Some tiles failed to load from the WMS server.'))
        .addTo(map)
      item = { leaflet, paramsKey }
      drawn.set(layer.id, item)
    } else if (item.paramsKey !== paramsKey) {
      const { styles, ...rest } = wmsOptions(layer, entry)
      item.leaflet.setParams({ styles, ...dimensionParams(rest) })
      item.paramsKey = paramsKey
    }

    item.leaflet.setOpacity(layer.opacity)
    item.leaflet.setZIndex(index + 1) // list order = drawing order, last on top
  })
}

/** Only the DIM_/TIME/ELEVATION entries of a WMS options object. */
function dimensionParams(options) {
  return Object.fromEntries(Object.entries(options).filter(([key]) => /^(DIM_|TIME$|ELEVATION$)/.test(key)))
}

/** Centre on the communities, at the zoom that fits them plus START_ZOOM_OFFSET. */
function setStartView() {
  const bounds = L.latLngBounds(props.selection.places.map((place) => places[place]))
  const padding = L.point(FIT_PADDING).multiplyBy(2) // getBoundsZoom takes the total of both sides
  const fitZoom = Math.min(map.getBoundsZoom(bounds, false, padding), FIT_MAX_ZOOM)
  map.setView(bounds.getCenter(), Math.max(0, fitZoom + START_ZOOM_OFFSET))
}

onMounted(() => {
  map = L.map(mapElement.value, { crs, scrollWheelZoom: false, attributionControl: true })
  setStartView()

  // Plain Alaska outline until the first basemap tile arrives (offline fallback).
  const outline = L.geoJSON(alaska, {
    interactive: false,
    style: { fillColor: '#f6f6ed', color: '#97b4b3', weight: 1, fillOpacity: 1 },
  }).addTo(map)

  basemapLayer()
    .on('tileload', () => outline.remove())
    .on('tileerror', () => (basemapStatus.value = 'Some basemap tiles unavailable'))
    .addTo(map)

  markers = L.layerGroup().addTo(map)
  drawMarkers()

  loadCatalog().then(
    (data) => {
      catalog.value = data
      syncWmsLayers()
    },
    (e) => (catalogError.value = e.message),
  )
})

watch(layers, syncWmsLayers, { deep: true })

// Debounce the slider so dragging doesn't redraw on every step.
let sliderTimer
watch(year, () => {
  clearTimeout(sliderTimer)
  sliderTimer = setTimeout(drawMarkers, SLIDER_DEBOUNCE_MS)
})

onBeforeUnmount(() => {
  clearTimeout(sliderTimer)
  map.remove()
})
</script>

<template>
  <div class="map" ref="mapElement"></div>

  <div class="maptools">
    <strong>{{ year }}</strong>
    <input aria-label="Map year" type="range" v-model.number="year" :min="selection.start" :max="selection.end" />
    <small>{{ basemapStatus }}</small>
  </div>

  <LayerPanel v-model:layers="layers" :catalog="catalog" :catalog-error="catalogError" :status="layerStatus" />
</template>
