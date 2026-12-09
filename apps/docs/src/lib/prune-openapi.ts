const HTTP_METHODS = new Set([
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
])

type RecordObject = Record<string, unknown>

function isRecord(value: unknown): value is RecordObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function unescapeJsonPointer(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~')
}

function collectRefs(
  value: unknown,
  refs: Set<string>,
): { hasUnsupportedInternalRef: boolean } {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (collectRefs(item, refs).hasUnsupportedInternalRef) {
        return { hasUnsupportedInternalRef: true }
      }
    }
    return { hasUnsupportedInternalRef: false }
  }

  if (!isRecord(value)) {
    return { hasUnsupportedInternalRef: false }
  }

  if (typeof value.$ref === 'string' && value.$ref.startsWith('#/')) {
    if (!value.$ref.startsWith('#/components/')) {
      return { hasUnsupportedInternalRef: true }
    }
    refs.add(value.$ref)
  }

  if (isRecord(value.discriminator) && isRecord(value.discriminator.mapping)) {
    for (const target of Object.values(value.discriminator.mapping)) {
      if (typeof target === 'string' && target.startsWith('#/')) {
        if (!target.startsWith('#/components/')) {
          return { hasUnsupportedInternalRef: true }
        }
        refs.add(target)
      }
    }
  }

  for (const child of Object.values(value)) {
    if (collectRefs(child, refs).hasUnsupportedInternalRef) {
      return { hasUnsupportedInternalRef: true }
    }
  }

  return { hasUnsupportedInternalRef: false }
}

function pickMethods(
  container: RecordObject,
  entries: Array<{ key: string; method: string }>,
): RecordObject {
  const picked: RecordObject = {}

  for (const { key, method } of entries) {
    const sourceItem = container[key]
    if (!isRecord(sourceItem)) continue

    const existing = picked[key]
    let targetItem: RecordObject
    if (isRecord(existing)) {
      targetItem = existing
    } else {
      targetItem = {}
      for (const [field, fieldValue] of Object.entries(sourceItem)) {
        if (!HTTP_METHODS.has(field.toLowerCase())) {
          targetItem[field] = fieldValue
        }
      }
      picked[key] = targetItem
    }

    if (method in sourceItem) {
      targetItem[method] = sourceItem[method]
    }
  }

  return picked
}

/**
 * Returns a copy of a bundled OpenAPI document narrowed to only the operations
 * and webhooks rendered on the current page, plus transitively referenced
 * `#/components/*` entries and `components.securitySchemes`.
 *
 * Without pruning, Astro serializes the full bundled spec (~900 kB) into every
 * generated API page's client island props.
 */
export function pruneOpenAPIDocument<T>(
  document: T,
  operations?: Array<{ method: string; path: string }>,
  webhooks?: Array<{ method: string; name: string }>,
): T {
  if (!isRecord(document)) return document

  const hasOperations = Array.isArray(operations) && operations.length > 0
  const hasWebhooks = Array.isArray(webhooks) && webhooks.length > 0
  if (!hasOperations && !hasWebhooks) return document

  const pruned: RecordObject = {}
  for (const [key, value] of Object.entries(document)) {
    if (key === 'paths' || key === 'webhooks' || key === 'components') continue
    pruned[key] = value
  }

  if (hasOperations && isRecord(document.paths)) {
    pruned.paths = pickMethods(
      document.paths,
      operations.map((item) => ({ key: item.path, method: item.method })),
    )
  }

  if (hasWebhooks && isRecord(document.webhooks)) {
    pruned.webhooks = pickMethods(
      document.webhooks,
      webhooks.map((item) => ({ key: item.name, method: item.method })),
    )
  }

  const queue: string[] = []
  const seen = new Set<string>()
  const initialRefs = new Set<string>()

  if (collectRefs(pruned, initialRefs).hasUnsupportedInternalRef) {
    return document
  }
  for (const ref of initialRefs) {
    queue.push(ref)
  }

  const sourceComponents = isRecord(document.components)
    ? document.components
    : undefined
  const prunedComponents: RecordObject = {}

  if (sourceComponents && 'securitySchemes' in sourceComponents) {
    prunedComponents.securitySchemes = sourceComponents.securitySchemes
  }

  while (queue.length > 0) {
    const ref = queue.pop()!
    if (seen.has(ref)) continue
    seen.add(ref)

    const parts = ref.slice('#/components/'.length).split('/')
    if (parts.length < 2 || !sourceComponents) continue

    const section = unescapeJsonPointer(parts[0])
    const name = unescapeJsonPointer(parts[1])
    const sourceSection = sourceComponents[section]
    if (!isRecord(sourceSection) || !(name in sourceSection)) continue

    const existingSection = prunedComponents[section]
    let targetSection: RecordObject
    if (isRecord(existingSection)) {
      targetSection = existingSection
    } else {
      targetSection = {}
      prunedComponents[section] = targetSection
    }

    if (!(name in targetSection)) {
      const entry = sourceSection[name]
      targetSection[name] = entry
      const nestedRefs = new Set<string>()
      if (collectRefs(entry, nestedRefs).hasUnsupportedInternalRef) {
        return document
      }
      for (const nested of nestedRefs) {
        if (!seen.has(nested)) queue.push(nested)
      }
    }
  }

  if (Object.keys(prunedComponents).length > 0) {
    pruned.components = prunedComponents
  }

  return pruned as T
}
