import type { TokenAbility } from '@oore/client/models'

import { Checkbox } from '@/components/ui/checkbox'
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
}

/** Checkboxes for what an API token may do. `read` is always on. */
export function TokenAbilitiesPicker({
  value,
  onChange,
  available,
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
          <label
            key={ability.value}
            className="flex items-start gap-3 text-sm has-disabled:cursor-not-allowed"
          >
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
              className={unavailable ? 'space-y-0.5 opacity-60' : 'space-y-0.5'}
            >
              <span className="block font-medium">{ability.label}</span>
              <span className="block text-muted-foreground">
                {unavailable
                  ? 'Your role does not have this.'
                  : ability.description}
              </span>
            </span>
          </label>
        )
      })}
    </div>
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
