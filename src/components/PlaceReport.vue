<!--
  Place report: permafrost, wildfire, hydrology and spruce beetle data for each
  place in the comparison, one tab per place. Each section loads on its own
  from POST /report (see report.mjs) when its tab is first shown, and appears
  as soon as it arrives; sections load again when the units change. All text
  and numbers are computed on the server.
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

// "place|units|section" -> {loading} | {data} | {error}. A section's data can
// itself carry {none} (no data at this point) or {error} (EarthMaps failed).
const sections = reactive({})
const keyOf = (name) => [current.value.place, props.selection.units, name].join('|')
const stateOf = (name) => sections[keyOf(name)] || { loading: true }

async function load(place, units, name) {
  const key = [place, units, name].join('|')
  if (sections[key]) return
  sections[key] = { loading: true }
  try {
    const response = await fetch('/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ place, units, section: name }),
    })
    const data = await response.json()
    sections[key] = response.ok ? { data } : { error: data.error || 'This section could not be made.' }
  } catch {
    sections[key] = { error: 'Could not reach the server.' }
  }
}

/** Forget a failed section; the watcher below then requests it again. */
const retry = (name) => delete sections[keyOf(name)]

watchEffect(() => {
  if (current.value) for (const [name] of TOPICS) load(current.value.place, props.selection.units, name)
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

    <section v-for="[key, title] in TOPICS" :key="key" class="report-section" :aria-busy="!!stateOf(key).loading">
      <h4>{{ title }}</h4>
      <p v-if="stateOf(key).loading" class="note report-loading">Loading from EarthMaps…</p>
      <p v-else-if="stateOf(key).error || stateOf(key).data.error" class="error" role="alert">
        {{ stateOf(key).error || stateOf(key).data.error }}
        <button class="light" @click="retry(key)">Try again</button>
      </p>
      <p v-else-if="stateOf(key).data.none" class="note">{{ stateOf(key).data.none }}</p>
      <template v-else>
        <p class="lead">{{ stateOf(key).data.lead }}</p>
        <dl v-if="stateOf(key).data.facts?.length" class="report-facts">
          <div v-for="[label, value] in stateOf(key).data.facts" :key="label">
            <dt>{{ label }}</dt>
            <dd>{{ value }}</dd>
          </div>
        </dl>
        <div v-if="stateOf(key).data.table" class="scroll">
          <table>
            <caption>
              {{
                stateOf(key).data.table.caption
              }}
            </caption>
            <thead>
              <tr>
                <th v-for="column in stateOf(key).data.table.columns" :key="column">{{ column }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, i) in stateOf(key).data.table.rows" :key="i">
                <td v-for="(cell, j) in row" :key="j">{{ cell }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
      <small v-if="stateOf(key).data?.sources" class="note">
        Source:
        <template v-for="(url, i) in stateOf(key).data.sources" :key="url">
          <template v-if="i">, </template><a :href="url" target="_blank" rel="noreferrer">{{ sourceLabel(url) }}</a>
        </template>
      </small>
    </section>
    <p class="note">
      These datasets come from earlier (CMIP5) projections, so they use the RCP 4.5 and RCP 8.5 scenarios rather than
      the SSPs above. Values are for the point or its surrounding area, as each source notes.
    </p>
  </div>
</template>
