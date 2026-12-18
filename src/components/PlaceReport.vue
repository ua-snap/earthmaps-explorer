<!--
  Place report: permafrost, wildfire, hydrology and spruce beetle data for each
  place in the comparison, one tab per place. Each report loads from
  POST /report (see report.mjs) when its tab is first shown, and again when
  the units change. All text and numbers are computed on the server.
-->
<script setup>
import { ref, reactive, computed, watchEffect } from 'vue'

defineOptions({ inheritAttrs: false }) // ignore panel props meant for other components
const props = defineProps({
  rows: { type: Array, required: true }, // [{place, label}]
  selection: { type: Object, required: true },
})

const TOPICS = [
  ['permafrost', 'Permafrost'],
  ['wildfire', 'Wildfire'],
  ['hydrology', 'Hydrology'],
  ['beetles', 'Spruce beetles'],
]

const active = ref(0)
const current = computed(() => props.rows[Math.min(active.value, props.rows.length - 1)])
const reports = reactive({}) // "place|units" -> {loading} | {data} | {error}
const keyOf = (place, units) => place + '|' + units
const state = computed(() => (current.value ? reports[keyOf(current.value.place, props.selection.units)] : null))

async function load(place, units) {
  const key = keyOf(place, units)
  if (reports[key]) return
  reports[key] = { loading: true }
  try {
    const response = await fetch('/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ place, units }),
    })
    const data = await response.json()
    reports[key] = response.ok ? { data } : { error: data.error || 'The report could not be made.' }
  } catch {
    reports[key] = { error: 'Could not reach the server.' }
  }
}

function retry() {
  delete reports[keyOf(current.value.place, props.selection.units)]
}

watchEffect(() => {
  if (current.value) load(current.value.place, props.selection.units)
})

/** "https://earthmaps.io/permafrost/point/64.84/-147.72" -> "EarthMaps permafrost". */
const sourceLabel = (url) => 'EarthMaps ' + new URL(url).pathname.split('/')[1].replace('_', ' ')
</script>

<template>
  <div class="report">
    <div v-if="rows.length > 1" class="report-tabs" role="tablist" aria-label="Places">
      <button v-for="(row, i) in rows" :key="row.place" role="tab" :aria-selected="current === row" @click="active = i">
        {{ row.label }}
      </button>
    </div>

    <p v-if="!state || state.loading" class="note" role="status">
      Loading the {{ current?.label }} report from EarthMaps…
    </p>
    <p v-else-if="state.error" class="error" role="alert">
      {{ state.error }} <button class="light" @click="retry">Try again</button>
    </p>

    <template v-else>
      <section v-for="[key, title] in TOPICS" :key="key" class="report-section">
        <h4>{{ title }}</h4>
        <p v-if="state.data[key].none || state.data[key].error" class="note">
          {{ state.data[key].none || state.data[key].error }}
        </p>
        <template v-else>
          <p class="lead">{{ state.data[key].lead }}</p>
          <dl v-if="state.data[key].facts?.length" class="report-facts">
            <div v-for="[label, value] in state.data[key].facts" :key="label">
              <dt>{{ label }}</dt>
              <dd>{{ value }}</dd>
            </div>
          </dl>
          <div v-if="state.data[key].table" class="scroll">
            <table>
              <caption>
                {{
                  state.data[key].table.caption
                }}
              </caption>
              <thead>
                <tr>
                  <th v-for="column in state.data[key].table.columns" :key="column">{{ column }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, i) in state.data[key].table.rows" :key="i">
                  <td v-for="(cell, j) in row" :key="j">{{ cell }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
        <small class="note">
          Source:
          <template v-for="(url, i) in state.data[key].sources" :key="url">
            <template v-if="i">, </template><a :href="url" target="_blank" rel="noreferrer">{{ sourceLabel(url) }}</a>
          </template>
        </small>
      </section>
      <p class="note">
        These datasets come from earlier (CMIP5) projections, so they use the RCP 4.5 and RCP 8.5 scenarios rather than
        the SSPs above. Values are for the point or its surrounding area, as each source notes.
      </p>
    </template>
  </div>
</template>
