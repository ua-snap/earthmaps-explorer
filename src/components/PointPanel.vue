<!--
  Values at the point last clicked on the map: the selected CMIP6 variable
  (a small trend line per scenario, with the slider year's value) and the
  value of each WMS layer shown on the map. Data comes from POST /point.
-->
<script setup>
import { computed } from 'vue'
import { variables, pointPlace, MAX_PLACES, displayUnit, formatValue } from '../../climate.mjs'

const props = defineProps({
  point: Object, // {lat, lon, loading, error, data} or null
  selection: { type: Object, required: true },
  year: { type: Number, required: true },
  busy: Boolean, // a new view is loading
})
const emit = defineEmits(['close', 'add-point'])

// Scenario colours for the point's own series (distinct from the community palette).
const POINT_COLORS = ['#6e2ff5', '#a3007d', '#5a4f72']
const SPARK_WIDTH = 200
const SPARK_HEIGHT = 44

/** Whether this point can join the comparison, and why not if it can't. */
const addState = computed(() => {
  const place = pointPlace(props.point.lat, props.point.lon)
  if (props.selection.places.includes(place)) return { ok: false, note: 'This point is already in the comparison.' }
  if (props.selection.places.length >= MAX_PLACES) {
    return {
      ok: false,
      note: `The comparison has ${MAX_PLACES} places. Remove one under “Adjust data and views manually”.`,
    }
  }
  return { ok: true }
})

const unit = computed(() => displayUnit(props.selection))
const yearIndex = computed(() => props.year - props.selection.start)
const rows = computed(() => props.point?.data?.cmip6.rows || [])

/** Shared y-range so the scenario lines are comparable. */
const range = computed(() => {
  const values = rows.value.flatMap((row) => row.values).filter(Number.isFinite)
  const min = Math.min(...values)
  const max = Math.max(...values)
  return { min, span: max - min || 1 }
})

function sparkPoints(values) {
  const step = SPARK_WIDTH / Math.max(1, values.length - 1)
  const { min, span } = range.value
  return values
    .map((v, i) =>
      Number.isFinite(v)
        ? `${(i * step).toFixed(1)},${(SPARK_HEIGHT - ((v - min) / span) * SPARK_HEIGHT).toFixed(1)}`
        : null,
    )
    .filter(Boolean)
    .join(' ')
}

const yearX = computed(() => (yearIndex.value / Math.max(1, rows.value[0]?.values.length - 1 || 1)) * SPARK_WIDTH)

/** Up to four significant digits, without trailing zeros. */
const format = (v) => (Number.isFinite(v) ? String(Number(v.toPrecision(4))) : '—')
const coords = (p) =>
  `${Math.abs(p.lat).toFixed(3)}°${p.lat >= 0 ? 'N' : 'S'}, ${Math.abs(p.lon).toFixed(3)}°${p.lon >= 0 ? 'E' : 'W'}`
</script>

<template>
  <section class="point-panel">
    <h4>Explore a point</h4>
    <p v-if="!point" class="note">Click anywhere on the map to see the values at that point.</p>

    <template v-else>
      <div class="point-head">
        <strong>{{ coords(point) }}</strong>
        <button class="icon" aria-label="Clear point" @click="$emit('close')">×</button>
      </div>
      <p v-if="point.loading" class="note" role="status">Reading values…</p>
      <p v-else-if="point.error" class="error">{{ point.error }}</p>

      <template v-else-if="point.data">
        <p v-if="point.data.nearest" class="note">
          Nearest community: {{ point.data.nearest.name }} ({{ point.data.nearest.km }} km)
        </p>

        <h5>{{ variables[selection.variable][0] }} · {{ selection.model }}</h5>
        <p v-if="point.data.cmip6.error" class="note">{{ point.data.cmip6.error }}</p>
        <template v-else>
          <svg
            class="spark"
            :viewBox="`-2 -2 ${SPARK_WIDTH + 4} ${SPARK_HEIGHT + 4}`"
            preserveAspectRatio="none"
            role="img"
            :aria-label="`${variables[selection.variable][0]} at this point, ${selection.start}–${selection.end}`"
          >
            <line :x1="yearX" :x2="yearX" y1="-2" :y2="SPARK_HEIGHT + 2" class="spark-year" />
            <polyline
              v-for="(row, i) in rows"
              :key="row.scenario"
              :points="sparkPoints(row.values)"
              :stroke="POINT_COLORS[i]"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <ul class="point-values">
            <li v-for="(row, i) in rows" :key="row.scenario">
              <span :style="{ color: POINT_COLORS[i] }">{{ row.scenario.toUpperCase() }}</span>
              <span>{{ formatValue(row.values[yearIndex], selection) }} {{ unit }} in {{ year }}</span>
            </li>
          </ul>
          <p class="note">
            From the CMIP6 grid cell containing this point.
            <a :href="point.data.cmip6.url" target="_blank" rel="noreferrer">Source</a>
          </p>
          <button
            class="primary add-point"
            :disabled="busy || !addState.ok"
            @click="emit('add-point', point.lat, point.lon)"
          >
            {{ busy ? 'Adding…' : 'Add this point to the comparison' }}
          </button>
          <p v-if="!addState.ok" class="note">{{ addState.note }}</p>
        </template>

        <template v-if="point.data.layers.length">
          <h5>Map layers</h5>
          <ul class="point-values">
            <li v-for="layer in point.data.layers" :key="layer.id">
              <span>{{ layer.title }}</span>
              <span v-if="layer.value !== null">{{ format(layer.value) }}</span>
              <span v-else-if="layer.properties" class="properties">
                <template v-for="(value, key) in layer.properties" :key="key">{{ key }}: {{ value }}<br /></template>
              </span>
              <span v-else class="note">{{ layer.error || 'No data here' }}</span>
              <small v-if="layer.units && layer.value !== null">{{ layer.units }}</small>
            </li>
          </ul>
        </template>
      </template>
    </template>
  </section>
</template>
