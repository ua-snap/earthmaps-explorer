<!-- One row per year, one column per series. Missing values show as "—". -->
<script setup>
defineOptions({ inheritAttrs: false }) // ignore panel props meant for other components
defineProps({
  rows: { type: Array, required: true },
  years: { type: Array, required: true },
})
</script>

<template>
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
          <td v-for="row in rows" :key="row.label">{{ row.values[i] ?? '—' }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
