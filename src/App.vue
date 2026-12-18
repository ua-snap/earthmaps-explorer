<!--
  Top-level page. Two pieces of state matter:
    - `selection`: what the manual controls are editing (sent with every request)
    - `surface`:   what is currently displayed, unpacked from the server's A2UI messages
-->
<script setup>
import { ref, computed, onMounted } from 'vue'
import places from '../data/places.json'
import {
  initial,
  variables,
  pointPlace,
  placeCoords,
  placeLabel,
  MAX_PLACES,
  displayUnit,
  unitLabel,
  formatValue,
  hasUsUnit,
  unitSystems,
  baselineLabel,
} from '../climate.mjs'
import { unpack } from './a2ui.js'
import { months, palette, panelTitles, yearsOf } from './constants.js'
import ManualControls from './components/ManualControls.vue'
import TrendChart from './components/TrendChart.vue'
import ClimateMap from './components/ClimateMap.vue'
import DataTable from './components/DataTable.vue'
import PlaceReport from './components/PlaceReport.vue'
import PlaceSearch from './components/PlaceSearch.vue'

const panelComponents = { TrendChart, ClimateMap, DataTable, PlaceReport }

const suggestions = [
  'Compare July temperatures in Fairbanks and Juneau',
  'Add SSP245 to the chart',
  'Show only a map and table',
  'Add the mid-century air freezing index map layer',
]

const question = ref('')
const asked = ref('') // the question behind the current view
const busy = ref(false)
const error = ref('')
const selection = ref(structuredClone(initial))
const surface = ref()
const mapYear = ref(initial.end) // the map's slider year, also marked on the chart
const wire = ref([]) // raw A2UI messages, shown in the "Inspect" panel

/** The selection actually shown (may differ from `selection` while editing). */
const shown = computed(() => surface.value?.selection || initial)
const years = computed(() => yearsOf(shown.value))
const unit = computed(() => displayUnit(shown.value))

/** Period mean (or mean change from the baseline) per series, for the stat cards. */
const summary = computed(() =>
  surface.value?.series.map((row) => {
    const present = row.values.filter(Number.isFinite)
    const mean = present.length ? present.reduce((a, b) => a + b) / present.length : null
    return { ...row, mean: formatValue(mean, shown.value), count: present.length }
  }),
)

/** Switch units or change mode for what is on screen (also applies pending manual edits). */
function setDisplay(change) {
  if (Object.entries(change).every(([key, value]) => shown.value[key] === value)) return
  Object.assign(selection.value, change)
  load()
}

// The plain-language summary: computed text first, then Claude's checked wording if it arrives.
const summaryText = ref('')
const summaryState = ref('') // 'rewording' | 'claude' | 'computed'
const summaryNotes = {
  rewording: 'Computed from the data. Claude is rewording it…',
  claude: 'Worded by Claude from values computed in code; every number was checked against the data.',
  computed: 'Computed from the data.',
}
let summaryRequest = 0 // ignore answers for views that have since been replaced

async function rewordSummary({ id, text }) {
  const request = ++summaryRequest
  summaryText.value = text
  summaryState.value = 'rewording'
  try {
    const response = await fetch('/summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    const data = await response.json()
    if (request !== summaryRequest) return
    if (response.ok) summaryText.value = data.text
    summaryState.value = response.ok ? 'claude' : 'computed'
  } catch {
    if (request === summaryRequest) summaryState.value = 'computed'
  }
}

/** Ask the server for a new view. With no question, the manual selection is used as-is. */
async function load(text = '', saved = false) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const response = await fetch('/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selection: selection.value, question: text, saved }),
    })
    const data = await response.json()
    if (!response.ok) throw Error(data.error)

    surface.value = unpack(data)
    wire.value = data
    // Sync the controls to what was shown. JSON copy: structuredClone rejects reactive proxies.
    selection.value = JSON.parse(JSON.stringify(shown.value))
    asked.value = text
    question.value = ''
    if (surface.value.summary) rewordSummary(surface.value.summary)
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

/** Props for one panel. The map also edits the WMS layers of the editable selection. */
function panelProps(panel) {
  const props = { rows: panel.rows, selection: shown.value }
  if (panel.name === 'ClimateMap') {
    props.year = mapYear.value
    props['onUpdate:year'] = (year) => (mapYear.value = year)
    props.layers = selection.value.layers
    props['onUpdate:layers'] = (layers) => (selection.value.layers = layers)
    props.busy = busy.value
    props.onAddPoint = addPoint
  } else {
    props.years = years.value
  }
  if (panel.name === 'TrendChart' && surface.value.panels.some((p) => p.name === 'ClimateMap')) {
    props.year = mapYear.value // only meaningful while the map (and its slider) is shown
  }
  return props
}

/** Add a clicked map point as a place in the comparison and rebuild the view. */
function addPoint(lat, lon) {
  const place = pointPlace(lat, lon)
  const list = selection.value.places
  if (list.includes(place) || list.length >= MAX_PLACES) return // the button explains why
  list.push(place)
  load()
}

/** Change the places shown (from the place bar) and rebuild the view. */
function setPlaces(list) {
  selection.value.places = list
  load()
}

function resetDemo() {
  selection.value = structuredClone(initial)
  load('', true)
}

function downloadCsv() {
  const { month, model, variable } = shown.value
  const rows = surface.value.series
  const header = ['Year', ...rows.map((r) => `${r.label} ${months[month]} ${model} ${unitLabel(shown.value)}`)]
  const body = years.value.map((year, i) => [year, ...rows.map((r) => r.values[i] ?? '')])
  const quote = (cell) => '"' + String(cell).replaceAll('"', '""') + '"'
  const text = [header, ...body].map((row) => row.map(quote).join(',')).join('\n')

  const link = document.createElement('a')
  link.download = 'earthmaps-' + variable + '.csv'
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 500)
}

onMounted(resetDemo)
</script>

<template>
  <div class="uaf-banner">
    University of Alaska Fairbanks <span aria-hidden="true">|</span> Scenarios Network for Alaska + Arctic Planning
  </div>

  <header class="masthead">
    <nav>
      <span class="active">Explorer</span>
      <button class="nav-button" @click="resetDemo" :disabled="busy">Reset demo</button>
    </nav>
    <h1>EarthMaps <span>Explorer</span></h1>
    <p class="tagline">Alaska climate futures <span>in</span> charts, maps, <span>and</span> data</p>
  </header>

  <div class="blurb">
    <span class="blurb-icon" aria-hidden="true"></span>
    <p>
      Ask about Alaska communities, climate variables and emissions scenarios.<br />
      Explore CMIP6 projections and SNAP map layers in plain language.
    </p>
  </div>

  <main>
    <section class="intro">
      <p class="callout">
        Type a question, or pick an example below. Claude turns it into a chart, map and table built from
        <a href="https://earthmaps.io/">SNAP EarthMaps</a> data. You can also adjust everything manually.
      </p>

      <h3>Ask about a place</h3>
      <form class="ask" @submit.prevent="load(question.trim())">
        <input
          required
          maxlength="600"
          aria-label="Ask Claude"
          v-model="question"
          placeholder="e.g. Compare Fairbanks and Bethel July temperatures under SSP245 and SSP585"
        />
        <button class="primary" :disabled="busy || !question.trim()">Ask Claude</button>
      </form>
      <div class="suggest">
        <span>Try</span>
        <button v-for="s in suggestions" :key="s" @click="question = s">{{ s }}</button>
      </div>
    </section>

    <p class="status" role="status" v-if="busy">Preparing your climate view…</p>
    <p class="error" role="alert" v-if="error">{{ error }}</p>

    <ManualControls v-model:selection="selection" :busy="busy" @apply="load()" />

    <section v-if="surface" class="results">
      <p v-if="asked" class="asked">“{{ asked }}”</p>

      <div class="headline">
        <div>
          <h2>
            {{ variables[shown.variable][0] }} <span>in {{ months[shown.month] }}</span>
          </h2>
          <p class="note">{{ shown.model }} model · {{ shown.start }}–{{ shown.end }} · {{ unitLabel(shown) }}</p>
        </div>
        <div class="view-switches">
          <div v-if="hasUsUnit(shown.variable)" class="segmented" role="group" aria-label="Units">
            <button
              v-for="system in unitSystems"
              :key="system"
              :aria-pressed="shown.units === system"
              :disabled="busy"
              @click="setDisplay({ units: system })"
            >
              {{ displayUnit({ ...shown, units: system }) }}
            </button>
          </div>
          <div class="segmented" role="group" aria-label="Values or change from the baseline">
            <button :aria-pressed="!shown.baseline" :disabled="busy" @click="setDisplay({ baseline: false })">
              Values
            </button>
            <button :aria-pressed="shown.baseline" :disabled="busy" @click="setDisplay({ baseline: true })">
              Change from {{ baselineLabel }}
            </button>
          </div>
          <button class="light" @click="downloadCsv">Download CSV</button>
        </div>
      </div>

      <div class="place-bar" role="group" aria-label="Places in the comparison">
        <span v-for="place in shown.places" :key="place" class="place-chip">
          {{ placeLabel(place) }}
          <button
            v-if="shown.places.length > 1"
            :aria-label="`Remove ${placeLabel(place)}`"
            :disabled="busy"
            @click="setPlaces(shown.places.filter((p) => p !== place))"
          >
            ×
          </button>
        </span>
        <PlaceSearch
          v-if="shown.places.length < MAX_PLACES"
          :exclude="shown.places"
          :disabled="busy"
          placeholder="Add a community"
          @pick="setPlaces([...shown.places, $event])"
        />
        <small v-else class="note">Up to {{ MAX_PLACES }} places: remove one to add another.</small>
      </div>

      <section v-if="summaryText" class="summary" aria-live="polite">
        <p>{{ summaryText }}</p>
        <small class="note">{{ summaryNotes[summaryState] }}</small>
      </section>

      <div class="stats">
        <div v-for="(row, i) in summary" :key="row.label" :style="{ '--series': palette[i] }">
          <b>{{ row.label }}</b>
          <strong
            >{{ row.mean }}<small> {{ unit }}</small></strong
          >
          <span v-if="shown.baseline">
            Mean change from {{ baselineLabel }} average of {{ row.baseline.toFixed(1) }} {{ unit }} ·
            {{ row.count }} of {{ years.length }} years
          </span>
          <span v-else>Period mean · {{ row.count }} of {{ years.length }} years</span>
        </div>
      </div>

      <!-- Panels stay mounted between answers (keyed by name), so the map keeps its view. -->
      <div class="panels">
        <article v-for="panel in surface.panels" :class="panel.name" :key="panel.name">
          <h3>{{ panelTitles[panel.name] }}</h3>
          <component :is="panelComponents[panel.name]" v-bind="panelProps(panel)" />
        </article>
      </div>

      <section class="sources">
        <h3>Sources & method</h3>
        <p v-for="(source, i) in surface.sources" :key="i">
          <a :href="source.url" target="_blank" rel="noreferrer">{{ source.source }}</a>
          · {{ placeLabel(shown.places[i]) }} ({{ placeCoords(shown.places[i], places).join(', ') }})
          <template v-if="source.baselineUrl">
            · <a :href="source.baselineUrl" target="_blank" rel="noreferrer">{{ baselineLabel }} baseline</a>
          </template>
        </p>
        <p v-if="shown.baseline">
          Change mode subtracts each series' own {{ baselineLabel }} average from the modelled historical run (same
          model, month and place, at least 20 complete years). The model range measures each model from its own
          baseline.
        </p>
        <p>
          <a href="https://earthmaps.io/cmip6/">CMIP6 documentation</a> ·
          <a href="https://earthmaps.io/cmip6_downscaled/">Downscaled data</a>. Annual values use equally weighted
          months with complete data. Missing values appear as gaps. Period means use available years. Projections are
          model outputs.
        </p>
        <details>
          <summary>Inspect A2UI messages</summary>
          <pre>{{ JSON.stringify(wire, null, 2) }}</pre>
        </details>
      </section>
    </section>
  </main>

  <footer class="site-footer">
    <p>
      Data and map services from the
      <a href="https://uaf-snap.org/">Scenarios Network for Alaska + Arctic Planning</a>, International Arctic Research
      Center, University of Alaska Fairbanks.
    </p>
    <p>Basemap © OpenStreetMap contributors. CMIP6 data CC BY 4.0 unless otherwise noted.</p>
  </footer>
</template>
