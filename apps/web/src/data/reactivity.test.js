import assert from 'node:assert/strict'
import { afterEach, beforeAll, test } from 'bun:test'
import { createEffect, createRoot, flush } from 'solid-js'
import { nowSeconds, thisSecond } from './time'

function memoryStorage() {
  const store = new Map()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    key(index) {
      return [...store.keys()][index] ?? null
    },
    getItem(key) {
      return store.get(String(key)) ?? null
    },
    setItem(key, value) {
      store.set(String(key), String(value))
    },
    removeItem(key) {
      store.delete(String(key))
    },
  }
}

let sessionEditMod
let sessionMod
let setupSessionMod
let setupLinkMod
let refreshMod
let cacheMod

beforeAll(async () => {
  if (!('localStorage' in globalThis)) {
    Object.defineProperty(globalThis, 'localStorage', {
      value: memoryStorage(),
      configurable: true,
    })
  }
  if (!('sessionStorage' in globalThis)) {
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: memoryStorage(),
      configurable: true,
    })
  }
  if (!('location' in globalThis)) {
    Object.defineProperty(globalThis, 'location', {
      value: new URL('https://a.example/'),
      writable: true,
      configurable: true,
    })
  }
  if (!('history' in globalThis)) {
    Object.defineProperty(globalThis, 'history', {
      value: {
        state: null,
        replaceState(_state, _title, url) {
          if (url) {
            globalThis.location = new URL(String(url), globalThis.location)
          }
        },
      },
      configurable: true,
    })
  }

  sessionMod = await import('./session')
  sessionEditMod = await import('./session-edit')
  setupSessionMod = await import('./setup-session')
  setupLinkMod = await import('./setup-link')
  refreshMod = await import('./refresh')
  cacheMod = await import('./cache')
})

afterEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

test('time signals only run intervals while observed and clear them on unobserved', () => {
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  const active = new Map()
  let nextId = 1

  globalThis.setInterval = (fn) => {
    const id = nextId++
    active.set(id, fn)
    return id
  }
  globalThis.clearInterval = (id) => {
    active.delete(id)
  }

  try {
    // Untracked reads return the current timestamp without starting timers.
    assert.ok(nowSeconds() > 0)
    assert.ok(thisSecond() > 0)
    assert.equal(active.size, 0)

    let ticks = 0
    const dispose = createRoot((end) => {
      createEffect(
        () => [nowSeconds(), thisSecond()],
        () => {
          ticks += 1
        },
      )
      return end
    })
    flush()

    assert.equal(ticks, 1)
    assert.equal(active.size, 2)

    for (const trigger of active.values()) trigger()
    flush()
    assert.ok(ticks >= 2)

    dispose()
    flush()
    assert.equal(active.size, 0)
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
  }
})

test('selectInstance and takeSetupLink use restored instance without read-lag', () => {
  const futureEpoch = Math.floor(Date.now() / 1000) + 3600
  localStorage.setItem(
    sessionMod.INSTANCES_KEY,
    JSON.stringify({
      version: 0,
      state: {
        activeInstanceId: 'a',
        instances: {
          a: { id: 'a', label: 'A', url: 'https://a.example' },
          b: { id: 'b', label: 'B', url: 'https://b.example' },
        },
      },
    }),
  )
  localStorage.setItem(sessionMod.tokenKey('a'), 'tok-a')
  localStorage.setItem(sessionMod.expiresKey('a'), String(futureEpoch))
  localStorage.setItem(sessionMod.tokenKey('b'), 'tok-b')
  localStorage.setItem(sessionMod.expiresKey('b'), String(futureEpoch))
  sessionStorage.setItem('oore_setup_session_b', 'setup-tok-b')

  sessionMod.restoreSession()
  flush()
  assert.equal(sessionMod.session().instance.id, 'a')

  const switched = sessionEditMod.selectInstance({ id: 'b' })
  assert.equal(switched?.instance.id, 'b')
  assert.equal(switched?.token, 'tok-b')
  flush()
  assert.equal(sessionMod.session().token, 'tok-b')

  sessionEditMod.selectInstance({ id: 'a' })
  flush()
  globalThis.location = new URL(
    'https://a.example/setup?backend=https%3A%2F%2Fb.example#bootstrap_token=setup-boot',
  )
  setupLinkMod.takeSetupLink()
  flush()
  assert.equal(sessionMod.session().instance.id, 'b')
  assert.equal(setupSessionMod.setupSession()?.token, 'setup-tok-b')
})

test('refresh and refreshAsked return Promises that await query invalidation', async () => {
  const originalInvalidate = cacheMod.cache.invalidateQueries.bind(
    cacheMod.cache,
  )
  const predicates = []
  cacheMod.cache.invalidateQueries = async (options) => {
    if (options?.predicate) predicates.push(options.predicate)
  }

  try {
    const first = refreshMod.refresh('Builds')
    const second = refreshMod.refreshAsked('listBuilds')
    assert.ok(first instanceof Promise)
    assert.ok(second instanceof Promise)
    await first
    await second
    assert.equal(predicates.length, 2)
    assert.equal(
      predicates[0]({
        queryKey: ['i1', { _id: 'listBuilds', tags: ['Builds'] }],
      }),
      true,
    )
    assert.equal(
      predicates[1]({
        queryKey: ['i1', { _id: 'listBuilds', tags: ['Builds'] }],
      }),
      true,
    )
  } finally {
    cacheMod.cache.invalidateQueries = originalInvalidate
  }
})
