<!-- One row per year, one column per series. Missing values show as "—". -->
<script setup>
import { unitLabel } from '../../climate.mjs'

defineOptions({ inheritAttrs: false }) // ignore panel props meant for other components
const props = defineProps({
  rows: { type: Array, required: true },
  years: { type: Array, required: true },
  selection: { type: Object, required: true },
})

/** Full stored precision; a leading "+" for increases in change mode. */
const cell = (value) => (value === null ? '—' : (props.selection.baseline && value > 0 ? '+' : '') + value)
</script>

<template>
  <p class="table-unit">{{ unitLabel(selection) }}</p>
  <div class="scroll">
    <table>
      <thead>
        <tr>
          <th>Year</th>
          <th v-for="row in rows" :key="row.label">{{ row.label }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(year, i) in years" :key="year">
          <td>{{ year }}</td>
          <td v-for="row in rows" :key="row.label">{{ cell(row.values[i]) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
