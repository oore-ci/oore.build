import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { pruneOpenAPIDocument } from '../src/lib/prune-openapi'

const specPath = path.resolve(import.meta.dir, '../public/openapi.json')
const fullSpec = JSON.parse(readFileSync(specPath, 'utf8')) as {
  paths: Record<string, Record<string, unknown>>
  components?: {
    schemas?: Record<string, unknown>
    securitySchemes?: Record<string, unknown>
  }
}

function allRefs(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) allRefs(item, out)
  } else if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (typeof obj.$ref === 'string') out.add(obj.$ref)
    for (const child of Object.values(obj)) allRefs(child, out)
  }
  return out
}

describe('pruneOpenAPIDocument', () => {
  test('narrows a single operation page to its own path and reachable schemas', () => {
    const pruned = pruneOpenAPIDocument(fullSpec, [
      { method: 'get', path: '/v1/users/me' },
    ])

    expect(Object.keys(pruned.paths)).toEqual(['/v1/users/me'])
    expect(Object.keys(pruned.paths['/v1/users/me'])).toEqual(['get'])
    expect(pruned.components?.securitySchemes).toEqual(
      fullSpec.components?.securitySchemes,
    )

    const fullSize = JSON.stringify(fullSpec).length
    const prunedSize = JSON.stringify(pruned).length
    expect(prunedSize).toBeLessThan(fullSize / 10)
  })

  test('preserves every transitively referenced schema for every operation in openapi.json', () => {
    const methods = new Set([
      'get',
      'put',
      'post',
      'delete',
      'options',
      'head',
      'patch',
      'trace',
    ])

    let checked = 0
    for (const [routePath, pathItem] of Object.entries(fullSpec.paths)) {
      for (const method of Object.keys(pathItem)) {
        if (!methods.has(method)) continue
        const pruned = pruneOpenAPIDocument(fullSpec, [
          { method, path: routePath },
        ])
        const schemas = pruned.components?.schemas ?? {}

        for (const ref of allRefs(pruned)) {
          expect(ref.startsWith('#/components/schemas/')).toBe(true)
          const name = ref.slice('#/components/schemas/'.length)
          expect(name in schemas).toBe(true)
        }
        checked += 1
      }
    }

    expect(checked).toBeGreaterThan(200)
  })

  test('handles cyclic schema references without infinite loops', () => {
    const cyclic = {
      openapi: '3.1.0',
      paths: {
        '/v1/tree': {
          get: {
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Node' },
                  },
                },
              },
            },
          },
        },
        '/v1/unused': { get: {} },
      },
      components: {
        schemas: {
          Node: {
            type: 'object',
            properties: {
              next: { $ref: '#/components/schemas/Node' },
            },
          },
          Unused: { type: 'string' },
        },
      },
    }

    const pruned = pruneOpenAPIDocument(cyclic, [
      { method: 'get', path: '/v1/tree' },
    ])

    expect(Object.keys(pruned.paths)).toEqual(['/v1/tree'])
    expect(Object.keys(pruned.components.schemas)).toEqual(['Node'])
  })
})
