// Narrowing the builds list to an app, a branch and a person. What was
// asked lives in the address, so a filtered list can be shared.
type Word = string | Array<string> | undefined

export interface FilterWords {
  app?: Word
  branch?: Word
  by?: Word
}

export interface BuildsAsked {
  app: string
  branch: string
  by: string
}

function one(word: Word): string {
  return ((Array.isArray(word) ? word[0] : word) ?? '').trim()
}

export function askedFrom(search: FilterWords): BuildsAsked {
  return {
    app: one(search.app),
    branch: one(search.branch),
    by: one(search.by),
  }
}

export function isAsked(asked: BuildsAsked): boolean {
  return asked.app !== '' || asked.branch !== '' || asked.by !== ''
}

/** What the daemon is asked: only the parts that narrow the list. */
export function askedQuery(asked: BuildsAsked) {
  return {
    project_id: asked.app || undefined,
    branch: asked.branch || undefined,
    actor: asked.by || undefined,
  }
}

/** The same, as the address carries it. An empty part leaves the address. */
export function askedWords(asked: BuildsAsked) {
  return {
    app: asked.app || undefined,
    branch: asked.branch.trim() || undefined,
    by: asked.by || undefined,
  }
}

interface Named {
  id: string
  name: string
}

/** "FlutterShop · main · Mona Lisa": what the list is narrowed to. */
export function askedLine(
  asked: BuildsAsked,
  apps: ReadonlyArray<Named>,
): string | undefined {
  const app = asked.app
    ? (apps.find((each) => each.id === asked.app)?.name ?? 'One app')
    : undefined
  return [app, asked.branch, asked.by].filter(Boolean).join(' · ') || undefined
}

/** Every app first, then the apps by name. */
export const EVERY_APP = 'every'

export function appChoices(apps: ReadonlyArray<Named>) {
  return [
    { id: EVERY_APP, title: 'Every app' },
    ...[...apps]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((app) => ({ id: app.id, title: app.name })),
  ]
}

export const ANYONE = 'anyone'

/**
 * Anyone first, then the people who started builds. The person already
 * asked for stays in the list even when the daemon no longer names them.
 */
export function personChoices(people: ReadonlyArray<string>, asked: string) {
  const names = asked && !people.includes(asked) ? [asked, ...people] : people
  return [
    { id: ANYONE, title: 'Anyone' },
    ...names.map((name) => ({ id: name, title: name })),
  ]
}
