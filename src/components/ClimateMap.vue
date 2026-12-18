<!--
  Leaflet map in Alaska Albers (EPSG:3338): the selected communities with
  their value for one year (chosen with the slider), plus any WMS layers from
  SNAP's GeoServer and Rasdaman. The sidebar holds the PointPanel (values at
  a clicked point) and the LayerPanel (add and configure WMS layers).
-->
<script setup>
import { ref, reactive, watch, onMounted, onBeforeUnmount } from 'vue'
import L from 'leaflet'
import alaska from '../../data/alaska.json'
import places from '../../data/places.json'
import { placeCoords, placeLabel, displayUnit, formatValue } from '../../climate.mjs'
import { palette } from '../constants.js'
import { crs, basemapLayer } from '../map/alaska.js'
import { loadCatalog, createWmsLayer, wmsOptions } from '../wms.js'
import { eraStyleFor } from '../eras.js'
import LayerPanel from './LayerPanel.vue'
import PointPanel from './PointPanel.vue'

const props = defineProps({
  rows: { type: Array, required: true },
  selection: { type: Object, required: true },
  busy: Boolean,
})
defineEmits(['add-point'])
// The editable selection's WMS layers ([{id, style, dims, opacity}]), bottom to top.
const layers = defineModel('layers', { type: Array, default: () => [] })

const SLIDER_DEBOUNCE_MS = 400
const PLAY_STEP_MS = 800 // one year per step while playing
const FIT_PADDING = [65, 55] // px kept clear around the communities (x, y)
const FIT_MAX_ZOOM = 4
const START_ZOOM_OFFSET = -1 // open one level wider than the tight fit, to show more of Alaska

const mapElement = ref()
// The year on the slider; shared with the page so the chart can mark it too.
const year = defineModel('year', { type: Number, required: true })
const basemapStatus = ref('')
const catalog = ref(null)
const catalogError = ref('')
const layerStatus = reactive({}) // layer id -> loading/error text
const point = ref(null) // {lat, lon, loading, error, data} for the clicked point
const pinned = reactive(new Set()) // ids of era layers that should not follow the slider
const playing = ref(false)

let map, markers, resizeObserver, pointMarker
const drawn = new Map() // layer id -> {leaflet, paramsKey}

/** Tooltip text: "Fairbanks · SSP585 · 16.3 °C / SSP245 · 15.1 °C". */
function markerLabel(place) {
  const p = props.selection
  const unit = displayUnit(p)
  const values = props.rows
    .filter((row) => row.place === place)
    .map((row) => row.scenario.toUpperCase() + ' · ' + formatValue(row.values[year.value - p.start], p) + ' ' + unit)
  return placeLabel(place) + ' · ' + values.join(' / ')
}

function drawMarkers() {
  markers.clearLayers()
  props.selection.places.forEach((place, i) => {
    // Use the colour of this place's first series (series are place-major).
    const color = palette[i * props.selection.scenarios.length]
    const label = document.createElement('div')
    label.textContent = markerLabel(place) // textContent, never HTML

    L.circleMarker(placeCoords(place, places), {
      radius: 8,
      color: 'white',
      weight: 3,
      fillColor: color,
      fillOpacity: 1,
    })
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

/** Fit the view again only if a place is outside it (so a new place is never hidden). */
function keepPlacesInView() {
  const view = map.getBounds()
  const outside = props.selection.places.some((place) => !view.contains(placeCoords(place, places)))
  if (outside) setStartView()
}

/** Centre on the communities, at the zoom that fits them plus START_ZOOM_OFFSET. */
function setStartView() {
  const bounds = L.latLngBounds(props.selection.places.map((place) => placeCoords(place, places)))
  const padding = L.point(FIT_PADDING).multiplyBy(2) // getBoundsZoom takes the total of both sides
  const fitZoom = Math.min(map.getBoundsZoom(bounds, false, padding), FIT_MAX_ZOOM)
  map.setView(bounds.getCenter(), Math.max(0, fitZoom + START_ZOOM_OFFSET))
}

// ---------------------------------------------------------------------------
// Explore a clicked point (values come from POST /point)
// ---------------------------------------------------------------------------

let pointRequest = 0 // ignore answers to superseded clicks

/** Longitude in -180..180 (points west of the antimeridian can come back as < -180). */
const wrapLon = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180

async function explorePoint(lat, lon) {
  const request = ++pointRequest
  point.value = { lat, lon, loading: true }
  try {
    const response = await fetch('/point', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lon, selection: { ...props.selection, layers: layers.value } }),
    })
    const data = await response.json()
    if (request !== pointRequest) return
    point.value = response.ok ? { lat, lon, data } : { lat, lon, error: data.error || 'Could not read values here.' }
  } catch {
    if (request === pointRequest) point.value = { lat, lon, error: 'Could not reach the server.' }
  }
}

function onMapClick(event) {
  const lat = event.latlng.lat
  const lon = wrapLon(event.latlng.lng)
  pointMarker?.remove()
  pointMarker = L.circleMarker(event.latlng, {
    radius: 7,
    color: '#6e2ff5',
    weight: 3,
    fillColor: 'white',
    fillOpacity: 1,
  }).addTo(map)
  explorePoint(lat, lon)
}

function clearPoint() {
  pointRequest++
  pointMarker?.remove()
  pointMarker = null
  point.value = null
}

// Layers changed (added, removed, new style or time): re-read the point.
let pointTimer
watch(
  layers,
  () => {
    if (!point.value) return
    clearTimeout(pointTimer)
    pointTimer = setTimeout(() => explorePoint(point.value.lat, point.value.lon), 500)
  },
  { deep: true },
)

// ---------------------------------------------------------------------------
// Time: era layers follow the slider; Play steps through the years
// ---------------------------------------------------------------------------

/** Switch each following era layer to the style whose years include the slider year. */
function matchEras() {
  if (!catalog.value) return
  for (const layer of layers.value) {
    if (pinned.has(layer.id)) continue
    const style = eraStyleFor(catalog.value.byId.get(layer.id), layer.style, year.value)
    if (style && style !== layer.style) layer.style = style
  }
}

function toggleFollow(id) {
  if (pinned.has(id)) {
    pinned.delete(id)
    matchEras()
  } else {
    pinned.add(id)
  }
}

let playTimer
function play() {
  if (year.value >= props.selection.end) year.value = props.selection.start // replay from the start
  playing.value = true
  playTimer = setInterval(() => {
    if (year.value >= props.selection.end) stop()
    else year.value++
  }, PLAY_STEP_MS)
}

function stop() {
  playing.value = false
  clearInterval(playTimer)
}

// A new view arrived. The map stays mounted, so zoom, layers and the clicked
// point survive; refresh what depends on the selection.
watch(
  () => [props.selection, props.rows],
  () => {
    stop()
    const { start, end } = props.selection
    if (year.value < start || year.value > end) year.value = end // keep the year if still in range
    drawMarkers()
    keepPlacesInView()
    if (point.value) explorePoint(point.value.lat, point.value.lon) // variable or scenarios may have changed
  },
)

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
  map.on('click', onMapClick)

  // Leaflet measures its container once; re-measure when layout or fonts change its size.
  resizeObserver = new ResizeObserver(() => map.invalidateSize())
  resizeObserver.observe(mapElement.value)

  loadCatalog().then(
    (data) => {
      catalog.value = data
      matchEras()
      syncWmsLayers()
    },
    (e) => (catalogError.value = e.message),
  )
})

watch(
  layers,
  () => {
    matchEras() // a newly added era layer starts at the slider's era
    syncWmsLayers()
  },
  { deep: true },
)

// While playing, redraw the markers every step; while dragging, debounce.
let sliderTimer
watch(year, () => {
  matchEras()
  clearTimeout(sliderTimer)
  if (playing.value) drawMarkers()
  else sliderTimer = setTimeout(drawMarkers, SLIDER_DEBOUNCE_MS)
})

onBeforeUnmount(() => {
  stop()
  clearTimeout(sliderTimer)
  clearTimeout(pointTimer)
  resizeObserver.disconnect()
  map.remove()
})
</script>

<template>
  <div class="map-layout">
    <div class="map-main">
      <div class="map" ref="mapElement"></div>
      <div class="maptools">
        <button
          class="play"
          :aria-label="playing ? 'Pause' : 'Play through the years'"
          :aria-pressed="playing"
          @click="playing ? stop() : play()"
        >
          <span aria-hidden="true">{{ playing ? '❚❚' : '▶' }}</span>
        </button>
        <strong>{{ year }}</strong>
        <input
          aria-label="Map year"
          type="range"
          v-model.number="year"
          :min="selection.start"
          :max="selection.end"
          @input="stop"
        />
        <small>{{ basemapStatus }}</small>
      </div>
    </div>

    <aside class="map-side">
      <PointPanel
        :point="point"
        :selection="selection"
        :year="year"
        :busy="busy"
        @close="clearPoint"
        @add-point="(lat, lon) => $emit('add-point', lat, lon)"
      />
      <LayerPanel
        v-model:layers="layers"
        :catalog="catalog"
        :catalog-error="catalogError"
        :status="layerStatus"
        :pinned="pinned"
        @toggle-follow="toggleFollow"
        @pick-style="(id) => pinned.add(id)"
      />
    </aside>
  </div>
</template>
