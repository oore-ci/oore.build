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
import { createMemo, For, Show } from 'solid-js'
import { session } from '../data/session'
import { placesFor, settingsFor } from './places'

export default function Palette(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const navigate = useNavigate()
  const settings = createMemo(() => settingsFor(session().role))
  return (
    <Dialog open={props.open} onOpenChange={(next) => props.onOpenChange(next)}>
      <DialogBackdrop />
      <DialogContent>
        <DialogTitle class="sr">Search</DialogTitle>
        <Command
          onAction={(href) => {
            props.onOpenChange(false)
            navigate(String(href))
          }}
        >
          <CommandInput aria-label="Search" placeholder="Search" />
          <CommandEmpty>Nothing found</CommandEmpty>
          <CommandList>
            <CommandGroup>
              <CommandGroupLabel>Go to</CommandGroupLabel>
              <For each={placesFor(session().role)}>
                {(place) => (
                  <CommandItem value={place.href}>{place.title}</CommandItem>
                )}
              </For>
            </CommandGroup>
            <Show when={settings().length > 0}>
              <CommandGroup>
                <CommandGroupLabel>Settings</CommandGroupLabel>
                <For each={settings()}>
                  {(place) => (
                    <CommandItem value={place.href}>{place.title}</CommandItem>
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
