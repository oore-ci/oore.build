// Hosted macOS CI prices used by the cost calculator on the home page.
// Checked 2026-12-08 against the pages in `CI_PRICE_SOURCES`.
export const CI_PRICES_CHECKED = 'December 2026'

export const CODEMAGIC_MACOS_PER_MINUTE = 0.095
// Codemagic's fixed team plan: unlimited M2 minutes, 3 concurrent builds.
export const CODEMAGIC_FIXED_PER_YEAR = 3990
export const GITHUB_MACOS_PER_MINUTE = 0.062

// Hours a Mac is assumed to spend building on a working day, one build at a
// time. Conservative: Oore can run several builds at once on one Mac.
export const MAC_BUILD_HOURS_PER_DAY = 12

// Xcode Cloud monthly plans: compute hours included and price in USD.
// 25 hours come free with the Apple Developer Program.
const XCODE_CLOUD_PLANS = [
  { hours: 25, price: 0 },
  { hours: 100, price: 49.99 },
  { hours: 250, price: 99.99 },
  { hours: 1000, price: 399.99 },
  { hours: 10000, price: 3999.99 },
] as const

export const CI_PRICE_SOURCES = [
  {
    name: 'Codemagic pricing',
    href: 'https://docs.codemagic.io/billing/pricing/',
  },
  {
    name: 'GitHub Actions runner pricing',
    href: 'https://docs.github.com/en/billing/reference/actions-runner-pricing',
  },
  {
    name: 'Xcode Cloud plans',
    href: 'https://developer.apple.com/xcode-cloud/get-started',
  },
] as const

export interface CostInput {
  buildsPerDay: number
  minutesPerBuild: number
  daysPerMonth: number
  macPrice: number
}

export interface CostEstimate {
  minutes: number
  /** Per-minute price, capped at the fixed unlimited plan. */
  codemagic: number
  github: number
  /** `null` when usage is past the largest published plan. */
  xcodeCloud: number | null
  macsNeeded: number
  /** Months until the Macs cost less than the cheapest hosted option. */
  paybackMonths: number | null
}

export const DEFAULT_COST_INPUT: CostInput = {
  buildsPerDay: 20,
  minutesPerBuild: 15,
  daysPerMonth: 22,
  macPrice: 899,
}

export function estimateCost(input: CostInput): CostEstimate {
  const buildsPerDay = Math.max(0, input.buildsPerDay)
  const minutesPerBuild = Math.max(0, input.minutesPerBuild)
  const daysPerMonth = Math.min(31, Math.max(0, input.daysPerMonth))
  const minutes = buildsPerDay * minutesPerBuild * daysPerMonth
  const codemagic = Math.min(
    minutes * CODEMAGIC_MACOS_PER_MINUTE,
    CODEMAGIC_FIXED_PER_YEAR / 12,
  )
  const github = minutes * GITHUB_MACOS_PER_MINUTE
  const plan = XCODE_CLOUD_PLANS.find((p) => p.hours * 60 >= minutes)
  const macsNeeded = Math.max(
    1,
    Math.ceil(
      (buildsPerDay * minutesPerBuild) / (MAC_BUILD_HOURS_PER_DAY * 60),
    ),
  )
  const cheapestHosted = Math.min(codemagic, github)
  return {
    minutes,
    codemagic,
    github,
    xcodeCloud: plan ? plan.price : null,
    macsNeeded,
    paybackMonths:
      cheapestHosted > 0
        ? (macsNeeded * Math.max(0, input.macPrice)) / cheapestHosted
        : null,
  }
}

export function formatUsd(value: number): string {
  return `$${Math.round(value).toLocaleString('en-US')}`
}

export function formatPlanPrice(value: number | null): string {
  if (value === null) return 'Past the largest plan'
  if (value === 0) return '$0, inside the free 25 hours'
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2 })}`
}

export function formatPayback(months: number | null): string {
  if (months === null) return 'never, at zero minutes'
  if (months === 0) return 'right away'
  if (months < 1) return 'under a month'
  const rounded = Math.round(months * 10) / 10
  return `${rounded.toLocaleString('en-US')} months`
}

export function macsLabel(count: number): string {
  return count === 1 ? 'one Mac' : `${count} Macs`
}
