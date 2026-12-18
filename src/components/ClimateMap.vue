<!--
  Leaflet map of the selected communities with their value for one year
  (chosen with the slider), plus an optional Zeus precipitation raster.
-->
<script setup>
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import L from 'leaflet'
import alaska from '../../data/alaska.json'
import places from '../../data/places.json'
import { variables } from '../../climate.mjs'
import { months, palette } from '../constants.js'

const props = defineProps({
  rows: { type: Array, required: true },
  selection: { type: Object, required: true },
})

// Lat/lon corners of the EPSG:3857 BBOX requested in raster.mjs.
const RASTER_BOUNDS = [
  [55.196005, -176.069796],
  [72.129504, -128.459086],
]
const SLIDER_DEBOUNCE_MS = 400

// Stadia Maps "Alidade Smooth": a light, low-contrast basemap. Stadia serves it
// without an API key to pages on localhost/127.0.0.1; any other host needs the
// domain registered (or an API key) at https://client.stadiamaps.com/.
// ({r} requests @2x tiles on high-DPI screens.)
const BASEMAP_URL = 'https://tiles.stadiamaps.com/tiles/alidade_smooth/{z}/{x}/{y}{r}.png'
const BASEMAP_ATTRIBUTION =
  '© <a href="https://stadiamaps.com/">Stadia Maps</a> © <a href="https://openmaptiles.org/">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

const mapElement = ref()
const year = ref(props.selection.end)
const showRaster = ref(!!props.selection.overlay)
const rasterScenario = ref(props.selection.scenarios[0])
const rasterStatus = ref('')
const basemapStatus = ref('')

let map, markers, rasterLayer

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

function drawRaster() {
  rasterLayer?.remove()
  rasterLayer = null
  rasterStatus.value = ''
  if (!showRaster.value) return

  const historical = rasterScenario.value === 'historical'
  if (historical !== year.value < 2015 || year.value < 1965) {
    rasterStatus.value = 'Choose a compatible year and scenario (1965–2014 historical, 2015+ SSP).'
    return
  }

  // Annual selections (month 0) use July.
  const date = year.value + '-' + String(props.selection.month || 7).padStart(2, '0') + '-01'
  rasterStatus.value = 'Loading Zeus raster…'

  const layer = L.imageOverlay('/raster?date=' + date + '&scenario=' + rasterScenario.value, RASTER_BOUNDS, {
    opacity: 0.64,
  })
  rasterLayer = layer
  // Ignore events from a layer that has since been replaced.
  layer
    .on('error', () => {
      if (layer === rasterLayer) rasterStatus.value = 'Zeus did not return a PNG. Community values remain available.'
    })
    .on('load', () => {
      if (layer === rasterLayer) rasterStatus.value = 'Zeus · ' + date + ' · native WMS styling'
    })
    .addTo(map)
}

function draw() {
  drawMarkers()
  drawRaster()
}

onMounted(() => {
  map = L.map(mapElement.value, { scrollWheelZoom: false, attributionControl: true }).setView([63, -150], 5)

  // Plain Alaska outline until the first basemap tile arrives (offline fallback).
  const outline = L.geoJSON(alaska, {
    interactive: false,
    style: { fillColor: '#f6f6ed', color: '#97b4b3', weight: 1, fillOpacity: 1 },
  }).addTo(map)

  L.tileLayer(BASEMAP_URL, { attribution: BASEMAP_ATTRIBUTION, maxZoom: 15 })
    .on('tileload', () => outline.remove())
    .on('tileerror', () => (basemapStatus.value = 'Some map tiles unavailable'))
    .addTo(map)

  markers = L.layerGroup().addTo(map)
  map.fitBounds(
    props.selection.places.map((place) => places[place]),
    { padding: [65, 55], maxZoom: 6 },
  )
  draw()
})

watch([rasterScenario, showRaster], draw)

// Debounce the slider so dragging doesn't request a raster per step.
let sliderTimer
watch(year, () => {
  clearTimeout(sliderTimer)
  sliderTimer = setTimeout(draw, SLIDER_DEBOUNCE_MS)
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

  <label class="overlay">
    <input type="checkbox" v-model="showRaster" />
    Zeus · Daily precipitation overlay (7-model average)
  </label>

  <div v-if="showRaster" class="note">
    First day of {{ months[selection.month || 7] }} · mm/day · separate 4 km dataset ·
    <select aria-label="Raster scenario" v-model="rasterScenario">
      <option v-for="s in selection.scenarios" :key="s">{{ s }}</option>
    </select>
    {{ rasterStatus }}
  </div>
</template>
