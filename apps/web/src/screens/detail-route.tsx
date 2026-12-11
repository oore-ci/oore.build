// Shared wrapper for detail screens that read a required route parameter and
// suspend on a primary query before rendering their page.
import { useParams } from '@solidjs/router'
import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'

function LoadedDetail<Result>(props: {
  id: string
  ask: (id: string) => { data: Result }
  children: (data: () => NonNullable<Result>, id: () => string) => JSX.Element
}) {
  const asked = props.ask(props.id)
  return (
    <Show when={asked.data}>
      {(detail) => props.children(detail, () => props.id)}
    </Show>
  )
}

export function DetailRoute<Result>(props: {
  param: string
  ask: (id: string) => { data: Result }
  children: (data: () => NonNullable<Result>, id: () => string) => JSX.Element
}) {
  const params = useParams()
  return (
    <Show when={params[props.param]} keyed>
      {(id) => (
        <LoadedDetail id={id} ask={props.ask}>
          {props.children}
        </LoadedDetail>
      )}
    </Show>
  )
}
