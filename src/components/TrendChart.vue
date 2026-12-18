<!-- Line chart of every series across the selected years. -->
<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import Chart from 'chart.js/auto'
import { displayUnit, unitLabel, formatValue } from '../../climate.mjs'
import { palette } from '../constants.js'

const props = defineProps({
  rows: { type: Array, required: true },
  selection: { type: Object, required: true },
  years: { type: Array, required: true },
  year: { type: Number, default: null }, // the map's slider year, marked with a line
})

// Canvas text doesn't inherit CSS fonts; match the page's Lexend.
Chart.defaults.font.family = 'Lexend, system-ui, sans-serif'
Chart.defaults.color = '#6b6b6b'

const BAND_ALPHA = '2e' // hex alpha (~18%) added to a series colour for its model-range band
const BAND_EDGE_ALPHA = '80' // ~50%: a thin outline keeps overlapping bands apart

// Whether to shade the range across individual models (Ensemble only); remembered.
const SHOW_RANGE_KEY = 'earthmaps-explorer:show-model-range'
const showRange = ref(localStorage.getItem(SHOW_RANGE_KEY) !== '0')
watch(showRange, (value) => localStorage.setItem(SHOW_RANGE_KEY, value ? '1' : '0'))

/** Number of individual models behind the bands (they can differ by scenario), or 0 if none. */
const modelCount = computed(() => Math.max(0, ...props.rows.map((row) => row.spread?.models ?? 0)))

const canvas = ref()
let chart

/**
 * Chart.js datasets: per series, an optional band (lowest model, then highest
 * model filled down to it) and the ensemble line on top. Arrays are copied:
 * Chart.js patches the arrays it is given.
 */
function datasets() {
  const bands = props.rows.flatMap((row, i) =>
    showRange.value && row.spread
      ? [
          { band: true, data: [...row.spread.low], fill: false, order: 2 },
          { band: true, data: [...row.spread.high], fill: '-1', backgroundColor: palette[i] + BAND_ALPHA, order: 2 },
        ].map((band) => ({
          ...band,
          label: row.label,
          borderColor: palette[i] + BAND_EDGE_ALPHA,
          borderWidth: 1,
          pointRadius: 0,
          pointHoverRadius: 0,
          pointHitRadius: 0,
        }))
      : [],
  )
  const lines = props.rows.map((row, i) => ({
    label: row.label,
    row: i,
    data: [...row.values],
    borderColor: palette[i],
    backgroundColor: palette[i],
    pointRadius: props.years.length > 35 ? 1 : 3,
    borderWidth: 2.5,
    order: 1, // lower order is drawn on top
  }))
  return [...bands, ...lines]
}

/** Tooltip line: "Fairbanks · SSP585: 15.7 °C (models 8.1–20.3)". */
function tooltipLabel(item) {
  const row = props.rows[item.dataset.row]
  const i = item.dataIndex
  const p = props.selection
  let text = `${item.dataset.label}: ${formatValue(item.raw, p)} ${displayUnit(p)}`
  if (showRange.value && row.spread && row.spread.low[i] !== null) {
    text += ` (models ${formatValue(row.spread.low[i], p)} to ${formatValue(row.spread.high[i], p)})`
  }
  return text
}

/** Draws a dashed vertical line at the slider year, behind the tooltip. */
const yearLine = {
  id: 'yearLine',
  afterDatasetsDraw({ ctx, chartArea, scales }) {
    const index = props.years.indexOf(props.year)
    if (index < 0) return
    const x = scales.x.getPixelForValue(index)
    ctx.save()
    ctx.strokeStyle = '#6e2ff5'
    ctx.lineWidth = 1.5
    ctx.setLineDash([4, 4])
    ctx.beginPath()
    ctx.moveTo(x, chartArea.top)
    ctx.lineTo(x, chartArea.bottom)
    ctx.stroke()
    ctx.restore()
  },
}

onMounted(() => {
  chart = new Chart(canvas.value, {
    plugins: [yearLine],
    type: 'line',
    data: { labels: [...props.years], datasets: datasets() },
    options: {
      animation: false,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false }, // the stat cards above act as the legend
        tooltip: { filter: (item) => !item.dataset.band, callbacks: { label: tooltipLabel } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 7 } },
        y: {
          title: { display: true, text: unitLabel(props.selection) },
          // In change mode, a darker line marks zero: no change from the baseline.
          grid: { color: (ctx) => (props.selection.baseline && ctx.tick?.value === 0 ? '#8a8a8a' : '#ededed') },
        },
      },
    },
  })
})

// A new view arrived, or the range was switched: update the existing chart in place.
watch(
  () => [props.rows, props.years, props.selection, showRange.value],
  () => {
    chart.data.labels = [...props.years]
    chart.data.datasets = datasets()
    chart.options.scales.y.title.text = unitLabel(props.selection)
    chart.update()
  },
)

// The slider moved: only the year line changes, so just redraw.
watch(
  () => props.year,
  () => chart.draw(),
)

onBeforeUnmount(() => chart.destroy())
</script>

<template>
  <div class="plot">
    <canvas ref="canvas" aria-label="CMIP6 time series"></canvas>
  </div>
  <p v-if="modelCount" class="chart-note">
    <label>
      <input type="checkbox" v-model="showRange" />
      Show model range
    </label>
    <span>
      Lines are the ensemble mean. Shading spans the lowest to highest of {{ modelCount }} individual CMIP6 models in
      each year.
    </span>
  </p>
</template>
