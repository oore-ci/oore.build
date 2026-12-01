import type { TokenAbility } from '@oore/client/models'

import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { TOKEN_ABILITIES } from '@/routes/settings/-api-token-abilities'

export const TOKEN_APP_SCOPE_OPTIONS = {
  all: 'Every app I can reach',
  chosen: 'Only the apps I choose',
} satisfies Record<string, string>

interface TokenAbilitiesPickerProps {
  value: Array<TokenAbility>
  onChange: (next: Array<TokenAbility>) => void
  /** Abilities that may be chosen. Others show, turned off. */
  available?: ReadonlyArray<TokenAbility>
  /** Abilities set to "ask a person first". Shown only with a handler. */
  askFirst?: ReadonlyArray<TokenAbility>
  onAskFirstChange?: (next: Array<TokenAbility>) => void
}

/**
 * Checkboxes for what an API token may do. `read` is always on. With
 * `onAskFirstChange`, each other chosen ability gets an "Ask a person first"
 * switch, kept outside the checkbox's label so it does not toggle it.
 */
export function TokenAbilitiesPicker({
  value,
  onChange,
  available,
  askFirst = [],
  onAskFirstChange,
}: TokenAbilitiesPickerProps) {
  return (
    <div className="space-y-2.5">
      {TOKEN_ABILITIES.map((ability) => {
        const locked = ability.value === 'read'
        const unavailable = available
          ? !available.includes(ability.value)
          : false
        const checked =
          locked || (!unavailable && value.includes(ability.value))
        return (
          <div key={ability.value} className="space-y-1">
            <label className="flex items-start gap-3 text-sm has-disabled:cursor-not-allowed">
              <Checkbox
                checked={checked}
                disabled={locked || unavailable}
                onCheckedChange={(next) =>
                  onChange(
                    next
                      ? [...value, ability.value]
                      : value.filter((current) => current !== ability.value),
                  )
                }
              />
              <span
                className={
                  unavailable ? 'space-y-0.5 opacity-60' : 'space-y-0.5'
                }
              >
                <span className="block font-medium">{ability.label}</span>
                <span className="block text-muted-foreground">
                  {unavailable
                    ? 'Your role does not have this.'
                    : ability.description}
                </span>
              </span>
            </label>
            {onAskFirstChange && checked && !locked ? (
              <AskFirstSwitch
                checked={askFirst.includes(ability.value)}
                label={ability.label}
                onCheckedChange={(next) =>
                  onAskFirstChange(
                    next
                      ? [...askFirst, ability.value]
                      : askFirst.filter((current) => current !== ability.value),
                  )
                }
              />
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

/** "Ask a person first" for one ability of a new token. */
function AskFirstSwitch({
  checked,
  label,
  onCheckedChange,
}: {
  checked: boolean
  label: string
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <label className="flex items-center gap-2 pl-7 text-sm text-muted-foreground">
      <Switch
        size="sm"
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={`Ask a person first: ${label}`}
      />
      Ask a person first
    </label>
  )
}

interface TokenAppsPickerProps {
  value: Array<string>
  onChange: (next: Array<string>) => void
  projects: ReadonlyArray<{ id: string; name: string }>
  isLoading: boolean
}

/** A short scrolling list of apps to limit a token to. */
export function TokenAppsPicker({
  value,
  onChange,
  projects,
  isLoading,
}: TokenAppsPickerProps) {
  return (
    <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border p-3">
      {projects.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {isLoading ? 'Loading apps…' : 'No apps yet.'}
        </p>
      ) : (
        projects.map((project) => (
          <label key={project.id} className="flex items-center gap-3 text-sm">
            <Checkbox
              checked={value.includes(project.id)}
              onCheckedChange={(next) =>
                onChange(
                  next
                    ? [...value, project.id]
                    : value.filter((id) => id !== project.id),
                )
              }
            />
            {project.name}
          </label>
        ))
      )}
    </div>
  )
}
