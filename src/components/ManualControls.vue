<!-- The "Adjust data and views manually" panel. Edits the selection in place. -->
<script setup>
import PlaceSearch from './PlaceSearch.vue'
import { variables, models, scenarios, views, placeLabel, MAX_PLACES } from '../../climate.mjs'
import { months, panelTitles } from '../constants.js'

const selection = defineModel('selection', { required: true })
defineProps({ busy: Boolean })
const emit = defineEmits(['apply'])

function addPlace(key) {
  const list = selection.value.places
  if (list.length < MAX_PLACES && !list.includes(key)) list.push(key)
}

function removePlace(name) {
  const list = selection.value.places
  list.splice(list.indexOf(name), 1)
}
</script>

<template>
  <details class="filters">
    <summary>Adjust data and views manually</summary>

    <div class="controls">
      <label>
        Variable
        <select v-model="selection.variable">
          <option v-for="(info, code) in variables" :key="code" :value="code">{{ info[0] }}</option>
        </select>
      </label>
      <label>
        Model
        <select v-model="selection.model">
          <option v-for="m in models" :key="m">{{ m }}</option>
        </select>
      </label>
      <label>
        Month
        <select v-model="selection.month">
          <option v-for="(name, i) in months" :key="i" :value="i">{{ name }}</option>
        </select>
      </label>
      <label>Start year<input type="number" v-model.number="selection.start" /></label>
      <label>End year<input type="number" v-model.number="selection.end" /></label>
    </div>

    <div class="chips">
      <button v-for="place in selection.places" :key="place" @click="removePlace(place)">
        {{ placeLabel(place) }} ×
      </button>
      <PlaceSearch
        :exclude="selection.places"
        :disabled="selection.places.length >= MAX_PLACES"
        :placeholder="selection.places.length >= MAX_PLACES ? `Up to ${MAX_PLACES} places` : 'Add a community'"
        @pick="addPlace"
      />
    </div>

    <div class="chips">
      <label v-for="s in scenarios" :key="s"
        ><input type="checkbox" v-model="selection.scenarios" :value="s" />{{ s }}</label
      >
    </div>

    <div class="chips">
      <label v-for="v in views" :key="v"
        ><input type="checkbox" v-model="selection.views" :value="v" />{{ panelTitles[v] }}</label
      >
      <button class="primary" @click="emit('apply')" :disabled="busy">Apply</button>
    </div>
  </details>
</template>
