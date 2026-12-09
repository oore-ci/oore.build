// Every place the sidebar and the search can take you. A place appears here
// in the same change that adds its screen, so no link leads to nothing.
export interface Place {
  title: string
  href: string
}

export const places: Array<Place> = [
  { title: 'Home', href: '/' },
  { title: 'Apps', href: '/apps' },
  { title: 'Builds', href: '/builds' },
  { title: 'Insights', href: '/insights' },
  { title: 'Approvals', href: '/approvals' },
  ...(import.meta.env.DEV ? [{ title: 'Kit', href: '/kit' }] : []),
]
