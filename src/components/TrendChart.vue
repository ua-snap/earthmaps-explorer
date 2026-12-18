<!-- Line chart of every series across the selected years. -->
<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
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

onMounted(() => {
  const datasets = props.rows.map((row, i) => ({
    label: row.label,
    data: row.values,
    borderColor: palette[i],
    backgroundColor: palette[i],
    pointRadius: props.years.length > 35 ? 1 : 3,
    borderWidth: 2.5,
  }))

  chart = new Chart(canvas.value, {
    type: 'line',
    data: { labels: props.years, datasets },
    options: {
      animation: false,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false } }, // the stat cards above act as the legend
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 7 } },
        y: {
          title: { display: true, text: variables[props.selection.variable][1] },
          grid: { color: '#ededed' },
        },
      },
    },
  })
})

onBeforeUnmount(() => chart.destroy())
</script>

<template>
  <div class="plot">
    <canvas ref="canvas" aria-label="CMIP6 time series"></canvas>
  </div>
</template>
