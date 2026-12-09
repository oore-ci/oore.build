import { useLocation, useNavigate } from '@solidjs/router'
import { createEffect, createMemo, Show } from 'solid-js'
import { movedPath } from '../data/moved'
import { Empty, Page } from '../kit'

export default function NotFound() {
  const location = useLocation()
  const navigate = useNavigate()
  // A page that moved since the React app opens at its new address.
  const moved = createMemo(() => {
    const path = movedPath(location.pathname)
    return path && `${path}${location.search}${location.hash}`
  })
  createEffect(moved, (address) => {
    if (address) navigate(address, { replace: true })
  })
  return (
    <Show when={!moved()}>
      <Page title="Not found">
        <Empty
          title="Nothing lives at this address"
          action={{ verb: 'Home', href: '/' }}
        />
      </Page>
    </Show>
  )
}
