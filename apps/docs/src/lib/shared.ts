export const siteUrl = 'https://docs.oore.build'

export function canonicalUrl(slugs: string[]) {
  const pathname = slugs.length === 0 ? '/' : `/${slugs.join('/')}`
  return new URL(pathname, siteUrl).toString()
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function shellVariable(name: string) {
  return `$${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
}

export function singleQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`
}
