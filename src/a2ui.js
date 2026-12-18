// Turns the server's three A2UI messages into something the app can render.
// This is a deliberately narrow renderer: one surface, a root Column, and
// only our own catalog components, each bound to its path in viewBindings.

import { AgentToRendererMessageSchema, DataModel } from '@a2ui/web_core/v1_0'
import { catalog, viewBindings } from '../climate.mjs'

/**
 * @returns {{selection, series, sources, panels: {name, rows}[]}}
 */
export function unpack(wire) {
  const [create, update, layout] = wire.map((message) => AgentToRendererMessageSchema.parse(message))
  const { surfaceId, catalogId } = create.createSurface

  if (
    catalogId !== catalog ||
    surfaceId !== update.updateDataModel.surfaceId ||
    surfaceId !== layout.updateComponents.surfaceId
  ) {
    throw Error('Unknown A2UI surface')
  }

  const model = new DataModel({})
  model.set(update.updateDataModel.path, update.updateDataModel.value)

  const [root, ...components] = layout.updateComponents.components
  if (root.component !== 'Column' || root.id !== 'root') throw Error('Invalid root')

  const panels = root.children.map((id) => {
    const component = components.find((c) => c.id === id)
    const [property, path] = viewBindings[component?.component] || []
    if (!path || component[property]?.['@path'] !== path) throw Error('Unknown climate component')
    return { name: component.component, rows: model.get(path) }
  })

  return { ...model.get('/climate'), panels }
}
