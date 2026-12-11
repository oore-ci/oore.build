// Loaded on first use: the command palette.
import { useNavigate } from '@solidjs/router'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from '@ui-sdk/solid/command'
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from '@ui-sdk/solid/dialog'
import { createMemo, For, onFlush, Show } from 'solid-js'
import { session } from '../data/session'
import { placesFor, settingsFor } from './places'

export default function Palette(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const navigate = useNavigate()
  const role = createMemo(() => session().role)
  const places = createMemo(() => placesFor(role()))
  const settings = createMemo(() => settingsFor(role()))
  return (
    <Dialog open={props.open} onOpenChange={(next) => props.onOpenChange(next)}>
      <DialogBackdrop />
      <DialogContent>
        <DialogTitle class="sr">Search</DialogTitle>
        <Command
          onAction={(href) => {
            onFlush(() => props.onOpenChange(false))
            navigate(String(href))
          }}
        >
          <CommandInput aria-label="Search" placeholder="Search" />
          <CommandEmpty>Nothing found</CommandEmpty>
          <CommandList>
            <CommandGroup>
              <CommandGroupLabel>Go to</CommandGroupLabel>
              <For each={places()} keyed={(place) => place.href}>
                {(place) => (
                  <CommandItem value={place().href}>
                    {place().title}
                  </CommandItem>
                )}
              </For>
            </CommandGroup>
            <Show when={settings().length > 0}>
              <CommandGroup>
                <CommandGroupLabel>Settings</CommandGroupLabel>
                <For each={settings()} keyed={(place) => place.href}>
                  {(place) => (
                    <CommandItem value={place().href}>
                      {place().title}
                    </CommandItem>
                  )}
                </For>
              </CommandGroup>
            </Show>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
