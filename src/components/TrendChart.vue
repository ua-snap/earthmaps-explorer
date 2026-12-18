<!-- Line chart of every series across the selected years. -->
<script setup>
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import Chart from 'chart.js/auto'
import { variables } from '../../climate.mjs'
import { palette } from '../constants.js'

const props = defineProps({
  rows: { type: Array, required: true },
  selection: { type: Object, required: true },
  years: { type: Array, required: true },
})

// Canvas text doesn't inherit CSS fonts; match the page's Lexend.
Chart.defaults.font.family = 'Lexend, system-ui, sans-serif'
Chart.defaults.color = '#6b6b6b'

const canvas = ref()
let chart

/** Chart.js datasets for the current rows. Arrays are copied: Chart.js patches the arrays it is given. */
function datasets() {
  return props.rows.map((row, i) => ({
    label: row.label,
    data: [...row.values],
    borderColor: palette[i],
    backgroundColor: palette[i],
    pointRadius: props.years.length > 35 ? 1 : 3,
    borderWidth: 2.5,
  }))
}

const unitLabel = () => variables[props.selection.variable][1]

onMounted(() => {
  chart = new Chart(canvas.value, {
    type: 'line',
    data: { labels: [...props.years], datasets: datasets() },
    options: {
      animation: false,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false } }, // the stat cards above act as the legend
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 7 } },
        y: { title: { display: true, text: unitLabel() }, grid: { color: '#ededed' } },
      },
    },
  })
})

// A new view arrived: update the existing chart in place.
watch(
  () => [props.rows, props.years, props.selection],
  () => {
    chart.data.labels = [...props.years]
    chart.data.datasets = datasets()
    chart.options.scales.y.title.text = unitLabel()
    chart.update()
  },
)

onBeforeUnmount(() => chart.destroy())
</script>

<template>
  <div class="plot">
    <canvas ref="canvas" aria-label="CMIP6 time series"></canvas>
  </div>
</template>
