// The token a device or a chat app is given: what it can do, for how long
// and in which apps.
import type { TokenAbility } from '@oore/client/models'
import { listProjectsOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { Show } from 'solid-js'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { GRANT_EXPIRIES, grantChoices, type GrantEdit } from '../data/grants'
import { Field } from '../kit'

export function GrantFields(props: {
  edit: GrantEdit
  available: Array<TokenAbility>
  onChange: (next: Partial<GrantEdit>) => void
}) {
  const listed = useQuery(() =>
    spared(
      scoped(listProjectsOptions({ client: client(), query: { limit: 100 } })),
    ),
  )
  // The form shows at once; the apps join it when they are known.
  const apps = () =>
    ((listed.isSuccess ? listed.data : undefined)?.projects ?? []).map(
      (app) => ({ id: app.id, title: app.name }),
    )
  const choices = () => grantChoices(props.available)
  // Reading is what every token can do, so it never asks first.
  const asking = () =>
    choices().filter(
      ({ id }) => id !== 'read' && props.edit.abilities.includes(id),
    )
  return (
    <>
      <Field
        kind="checks"
        label="Can"
        value={props.edit.abilities}
        options={choices()}
        onChange={(abilities) => props.onChange({ abilities })}
      />
      <Show when={asking().length > 0}>
        <Field
          kind="checks"
          label="Asks first"
          value={props.edit.asks}
          options={asking()}
          onChange={(asks) => props.onChange({ asks })}
        />
      </Show>
      <Field
        kind="select"
        label="Expires"
        value={props.edit.expiry}
        options={GRANT_EXPIRIES}
        onChange={(expiry) => props.onChange({ expiry })}
      />
      <Show when={apps().length > 1}>
        <Field
          kind="checks"
          label="Only these apps"
          value={props.edit.apps}
          options={apps()}
          onChange={(chosen) => props.onChange({ apps: chosen })}
        />
      </Show>
    </>
  )
}
