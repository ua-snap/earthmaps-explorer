<!--
  Top-level page. Two pieces of state matter:
    - `selection`: what the manual controls are editing (sent with every request)
    - `surface`:   what is currently displayed, unpacked from the server's A2UI messages
-->
<script setup>
import { ref, computed, onMounted } from 'vue'
import places from '../data/places.json'
import { initial, variables } from '../climate.mjs'
import { unpack } from './a2ui.js'
import { months, palette, panelTitles, yearsOf } from './constants.js'
import ManualControls from './components/ManualControls.vue'
import TrendChart from './components/TrendChart.vue'
import ClimateMap from './components/ClimateMap.vue'
import DataTable from './components/DataTable.vue'

const panelComponents = { TrendChart, ClimateMap, DataTable }

const suggestions = [
  'Compare July temperatures in Fairbanks and Juneau',
  'Add SSP245 to the chart',
  'Show only a map and table',
]

const question = ref('')
const asked = ref('') // the question behind the current view
const busy = ref(false)
const error = ref('')
const selection = ref(structuredClone(initial))
const surface = ref()
const wire = ref([]) // raw A2UI messages, shown in the "Inspect" panel
const revision = ref(0) // bumped per response to remount the panels

/** The selection actually shown (may differ from `selection` while editing). */
const shown = computed(() => surface.value?.selection || initial)
const years = computed(() => yearsOf(shown.value))
const unit = computed(() => variables[shown.value.variable][1])

/** Period mean per series, for the stat cards. */
const summary = computed(() =>
  surface.value?.series.map((row) => {
    const present = row.values.filter(Number.isFinite)
    const mean = present.length ? (present.reduce((a, b) => a + b) / present.length).toFixed(1) : '—'
    return { ...row, mean, count: present.length }
  }),
)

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
    revision.value++
    asked.value = text
    question.value = ''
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
    props.layers = selection.value.layers
    props['onUpdate:layers'] = (layers) => (selection.value.layers = layers)
  } else {
    props.years = years.value
  }
  return props
}

function resetDemo() {
  selection.value = structuredClone(initial)
  load('', true)
}

function downloadCsv() {
  const { month, model, variable } = shown.value
  const rows = surface.value.series
  const header = ['Year', ...rows.map((r) => `${r.label} ${months[month]} ${model} ${unit.value}`)]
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
  <header>
    <div>
      <b class="brand">◒ EarthMaps <span>Explorer</span></b>
      <button @click="resetDemo" :disabled="busy">Reset demo</button>
    </div>
  </header>

  <main>
    <section class="intro">
      <small>ALASKA &nbsp; / &nbsp; CMIP6</small>
      <h1>Explore Alaska’s climate</h1>
      <form class="ask" @submit.prevent="load(question.trim())">
        <input
          required
          maxlength="600"
          aria-label="Ask Claude"
          v-model="question"
          placeholder="Ask about a place, climate variable or scenario…"
        />
        <button class="primary" :disabled="busy || !question.trim()">Ask Claude ↗</button>
      </form>
      <div class="suggest">
        <button v-for="s in suggestions" :key="s" @click="question = s">{{ s }}</button>
      </div>
    </section>

    <p role="status" v-if="busy">Preparing your climate view…</p>
    <p class="error" role="alert" v-if="error">{{ error }}</p>

    <ManualControls v-model:selection="selection" :busy="busy" @apply="load()" @error="error = $event" />

    <section v-if="surface">
      <p v-if="asked">“{{ asked }}”</p>

      <div class="headline">
        <div>
          <h2>{{ variables[shown.variable][0] }} · {{ months[shown.month] }}</h2>
          <div class="note">{{ shown.model }} / {{ shown.start }}–{{ shown.end }} · {{ unit }}</div>
        </div>
        <button @click="downloadCsv">↓ CSV</button>
      </div>

      <div class="stats">
        <div v-for="(row, i) in summary" :key="row.label">
          <b :style="{ color: palette[i] }">● {{ row.label }}</b>
          <strong>{{ row.mean }} {{ unit }}</strong>
          <small>Period mean · {{ row.count }} of {{ years.length }} years</small>
        </div>
      </div>

      <div class="panels" :key="revision">
        <article v-for="panel in surface.panels" :class="panel.name" :key="panel.name">
          <h3>{{ panelTitles[panel.name] }}</h3>
          <component :is="panelComponents[panel.name]" v-bind="panelProps(panel)" />
        </article>
      </div>

      <footer>
        <strong>Sources & method</strong>
        <p v-for="(source, i) in surface.sources" :key="i">
          <a :href="source.url" target="_blank" rel="noreferrer">{{ source.source }} ↗</a>
          · {{ shown.places[i] }} ({{ places[shown.places[i]].join(', ') }})
        </p>
        <p>
          SNAP / University of Alaska Fairbanks ·
          <a href="https://earthmaps.io/cmip6/">CMIP6 documentation</a> ·
          <a href="https://earthmaps.io/cmip6_downscaled/">Downscaled raster</a>. Annual values use equally weighted
          months with complete data. Missing values appear as gaps. Period means use available years. Projections are
          model outputs.
        </p>
        <details>
          <summary>Inspect A2UI messages</summary>
          <pre>{{ JSON.stringify(wire, null, 2) }}</pre>
        </details>
      </footer>
    </section>
  </main>
</template>
