<!--
  Community search box (an ARIA combobox). Matches names and alternative names
  while typing, ignoring case and accents (see places.mjs), and emits the
  chosen place key. Places already in the comparison are listed but disabled.
-->
<script setup>
import { ref, computed, useId } from 'vue'
import places from '../../data/places.json'
import names from '../../data/place-names.json'
import { placeIndex, searchPlaces } from '../../places.mjs'

const index = placeIndex(places, names)

const props = defineProps({
  exclude: { type: Array, default: () => [] }, // keys already chosen
  disabled: Boolean,
  placeholder: { type: String, default: 'Search communities' },
})
const emit = defineEmits(['pick'])

const id = useId()
const text = ref('')
const open = ref(false)
const active = ref(0)
const results = computed(() =>
  searchPlaces(index, text.value).map((r) => ({ ...r, chosen: props.exclude.includes(r.key) })),
)
const optionId = (i) => `${id}-option-${i}`

function type() {
  open.value = true
  active.value = Math.max(
    0,
    results.value.findIndex((r) => !r.chosen),
  )
}

function move(step) {
  if (!results.value.length) return
  open.value = true
  const n = results.value.length
  active.value = (active.value + step + n) % n
}

function pick(result) {
  if (!result || result.chosen) return
  emit('pick', result.key)
  text.value = ''
  open.value = false
}
</script>

<template>
  <div class="place-search">
    <input
      type="search"
      role="combobox"
      autocomplete="off"
      aria-autocomplete="list"
      :aria-label="placeholder"
      :aria-expanded="open && results.length > 0"
      :aria-controls="`${id}-list`"
      :aria-activedescendant="open && results.length ? optionId(active) : undefined"
      :placeholder="placeholder"
      :disabled="disabled"
      v-model="text"
      @input="type"
      @keydown.down.prevent="move(1)"
      @keydown.up.prevent="move(-1)"
      @keydown.enter.prevent="pick(results[active])"
      @keydown.esc="open = false"
      @blur="open = false"
    />
    <ul v-show="open && results.length" :id="`${id}-list`" role="listbox" class="place-options">
      <li
        v-for="(r, i) in results"
        :id="optionId(i)"
        :key="r.key"
        role="option"
        :aria-selected="i === active"
        :aria-disabled="r.chosen"
        @mousedown.prevent="pick(r)"
        @mousemove="active = i"
      >
        <strong>{{ r.name }}</strong>
        <span class="region">{{ r.region }}</span>
        <span v-if="r.via" class="via">also {{ r.via }}</span>
        <span v-if="r.chosen" class="via">in the comparison</span>
      </li>
    </ul>
    <p v-if="open && text.trim() && !results.length" class="place-options empty">No community matches “{{ text }}”.</p>
  </div>
</template>
