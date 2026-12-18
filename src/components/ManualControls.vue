<!-- The "Adjust data and views manually" panel. Edits the selection in place. -->
<script setup>
import { ref } from 'vue'
import places from '../../data/places.json'
import { variables, models, scenarios, views, placeLabel, MAX_PLACES } from '../../climate.mjs'
import { months, panelTitles } from '../constants.js'

const selection = defineModel('selection', { required: true })
defineProps({ busy: Boolean })
const emit = defineEmits(['apply', 'error'])

const newPlace = ref('')

function addPlace() {
  const name = newPlace.value
  const list = selection.value.places
  if (Object.hasOwn(places, name) && list.length < MAX_PLACES && !list.includes(name)) {
    list.push(name)
    newPlace.value = ''
  } else {
    emit('error', 'Choose an exact community name. Maximum three distinct places.')
  }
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
      <input placeholder="Alaska community" list="places" v-model="newPlace" />
      <datalist id="places">
        <option v-for="(_, name) in places" :key="name" :value="name" />
      </datalist>
      <button @click="addPlace">Add</button>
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
