<!--
  WMS layer controls under the map: search the catalog, add layers, and set
  each layer's style, dimensions and opacity. Edits `layers` in place; the
  map (ClimateMap) draws whatever is in it.
-->
<script setup>
import { ref, reactive, computed, watch } from 'vue'
import { searchCatalog } from '../wms.js'

const layers = defineModel('layers', { required: true })
const props = defineProps({
  catalog: Object, // from loadCatalog(); null while loading
  catalogError: String,
  status: { type: Object, required: true }, // layer id -> loading/error text
  pinned: { type: Set, required: true }, // era layers that don't follow the year slider
})
// toggle-follow: the checkbox; pick-style: the user chose a style, which stops that layer following the slider.
defineEmits(['toggle-follow', 'pick-style'])

const query = ref('')
const message = ref('')

// Test and playground layers stay out of search unless asked for; the choice is remembered.
const SHOW_ALL_KEY = 'earthmaps-explorer:show-experimental-layers'
const showAll = ref(localStorage.getItem(SHOW_ALL_KEY) === '1')
watch(showAll, (value) => localStorage.setItem(SHOW_ALL_KEY, value ? '1' : '0'))

const experimentalCount = computed(() => props.catalog?.layers.filter((entry) => entry.experimental).length ?? 0)
const searchableCount = computed(
  () => (props.catalog?.layers.length ?? 0) - (showAll.value ? 0 : experimentalCount.value),
)
const results = computed(() =>
  props.catalog ? searchCatalog(props.catalog, query.value, { includeExperimental: showAll.value }) : [],
)
// How many hidden test layers the current search would find, to say so when it finds nothing else.
const hiddenMatches = computed(() =>
  props.catalog && !showAll.value && !results.value.length
    ? searchCatalog(props.catalog, query.value, { includeExperimental: true }).length
    : 0,
)
const full = computed(() => props.catalog && layers.value.length >= props.catalog.maxLayers)

const entryOf = (layer) => props.catalog?.byId.get(layer.id)
const styleOf = (layer) => entryOf(layer)?.styles.find((s) => s.name === layer.style)
const sourceLabel = (entry) => props.catalog.sources[entry.source].label
const styleLabel = (style) => style.description || (style.title !== style.name ? style.title : '') || style.name

function add(entry) {
  message.value = ''
  if (layers.value.some((layer) => layer.id === entry.id)) {
    message.value = 'That layer is already on the map.'
    return
  }
  if (full.value) {
    message.value = `Up to ${props.catalog.maxLayers} layers. Remove one first.`
    return
  }
  layers.value.push({
    id: entry.id,
    style: entry.styles[0]?.name || '',
    dims: Object.fromEntries(entry.dims.map((dim) => [dim.name, dim.default])),
    opacity: props.catalog.defaultOpacity,
  })
  query.value = ''
}

// Some GeoServer raster styles return an unlabelled colour ramp thousands of
// pixels tall. Once one is detected, ask for the horizontal layout instead and
// show it as a slim bar. Keyed by layer and style.
const rampLegends = reactive({})
const legendKey = (layer) => layer.id + '|' + layer.style

function legendSrc(layer) {
  const url = styleOf(layer).legendUrl
  return rampLegends[legendKey(layer)] ? url + '&LEGEND_OPTIONS=layout:horizontal' : url
}

function checkLegend(layer, event) {
  const { naturalWidth: width, naturalHeight: height } = event.target
  if (height > 600 && height > 10 * width) rampLegends[legendKey(layer)] = true
}

function remove(index) {
  layers.value.splice(index, 1)
}
</script>

<template>
  <section class="layers">
    <h4>Map layers</h4>
    <p v-if="catalogError" class="note">Layer catalog unavailable: {{ catalogError }}</p>
    <p v-else-if="!catalog" class="note">Loading layer catalog from GeoServer and Rasdaman…</p>

    <ol v-if="layers.length" class="layer-list">
      <li v-for="(layer, i) in layers" :key="layer.id">
        <div class="layer-head">
          <strong
            >{{ entryOf(layer)?.title || layer.id }}
            <span v-if="entryOf(layer)?.experimental" class="tag">Test</span></strong
          >
          <small v-if="entryOf(layer)">{{ sourceLabel(entryOf(layer)) }}</small>
          <button class="icon" :aria-label="'Remove ' + layer.id" @click="remove(i)">×</button>
        </div>

        <template v-if="entryOf(layer)">
          <label v-if="entryOf(layer).styles.length > 1">
            Style
            <select v-model="layer.style" @change="$emit('pick-style', layer.id)">
              <option v-for="s in entryOf(layer).styles" :key="s.name" :value="s.name">{{ styleLabel(s) }}</option>
            </select>
          </label>
          <small v-else-if="styleOf(layer)?.description" class="note">{{ styleOf(layer).description }}</small>
          <label v-if="styleOf(layer)?.era" class="follow">
            <input type="checkbox" :checked="!pinned.has(layer.id)" @change="$emit('toggle-follow', layer.id)" />
            Match the year slider
            <small>showing {{ styleOf(layer).era.years.join('–') }}</small>
          </label>

          <label v-for="dim in entryOf(layer).dims" :key="dim.name">
            {{ dim.name }}
            <select v-model="layer.dims[dim.name]">
              <option v-for="v in dim.values" :key="v">{{ v }}</option>
            </select>
          </label>

          <label>
            Opacity
            <input type="range" min="0.1" max="1" step="0.05" v-model.number="layer.opacity" />
          </label>

          <div v-if="styleOf(layer)?.colorTable" class="swatches" aria-label="Legend">
            <span v-for="item in styleOf(layer).colorTable.entries" :key="item.value">
              <i :style="{ background: item.color }"></i>{{ item.value }}
            </span>
          </div>
          <img
            v-else-if="styleOf(layer)?.legendUrl"
            class="legend"
            :class="{ ramp: rampLegends[legendKey(layer)] }"
            :src="legendSrc(layer)"
            alt="Legend"
            @load="checkLegend(layer, $event)"
          />
        </template>

        <small class="note" role="status">{{ status[layer.id] }}</small>
      </li>
    </ol>

    <div v-if="catalog" class="layer-search">
      <input
        v-model="query"
        :disabled="full"
        :placeholder="full ? 'Layer limit reached' : `Search ${searchableCount} WMS layers…`"
        aria-label="Search WMS layers"
      />
      <ul v-if="results.length">
        <li v-for="entry in results" :key="entry.id">
          <button @click="add(entry)">
            {{ entry.title }} <span v-if="entry.experimental" class="tag">Test</span>
            <small>{{ sourceLabel(entry) }} · {{ entry.name }}</small>
          </button>
        </li>
      </ul>
      <small v-else-if="hiddenMatches" class="note">
        Only test or playground layers match. Tick the box below to include them.
      </small>
      <small v-else-if="query.trim()" class="note">No matching layers.</small>
      <label v-if="experimentalCount" class="show-all">
        <input type="checkbox" v-model="showAll" />
        Include {{ experimentalCount }} test and playground layers
      </label>
    </div>
    <p v-if="message" class="note">{{ message }}</p>
  </section>
</template>
