import { HugeiconsIcon } from '@hugeicons/react'
import {
  BookOpen01Icon,
  ChevronsUpDown,
  Logout03Icon,
  ComputerIcon,
  Moon02Icon,
  Notification03Icon,
  Sun03Icon,
} from '@hugeicons/core-free-icons'
import { Link } from '@tanstack/react-router'
import { useTheme } from 'next-themes'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { useAuthStore } from '@/stores/auth-store'
import { useLogout } from '@/hooks/use-auth'
import { isDemoMode } from '@/lib/demo-mode'
import type { UserRole } from '@oore/client/models'
import type { DemoScenario } from '@/demo/state'
import { ROLE_LABELS } from '@/routes/settings/-user-role-labels'
import { Row } from '@/components/layout/row'
import { textVariants } from '@/lib/recipes'
import { cn } from '@/lib/utils'

const PERSONA_OPTIONS: ReadonlyArray<{ value: UserRole; label: string }> = (
  ['owner', 'admin', 'developer', 'qa_viewer'] as const
).map((value) => ({ value, label: ROLE_LABELS[value] }))

const THEME_OPTIONS = [
  { value: 'light', label: 'Light', icon: Sun03Icon },
  { value: 'dark', label: 'Dark', icon: Moon02Icon },
  { value: 'system', label: 'System', icon: ComputerIcon },
] as const

const SCENARIO_OPTIONS: ReadonlyArray<{
  value: DemoScenario
  label: string
}> = [
  { value: 'operating', label: 'Operating' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'degraded', label: 'Degraded' },
  { value: 'empty', label: 'Empty' },
  { value: 'setup', label: 'Setup' },
]

function getInitials(email: string): string {
  const parts = email.split('@')[0].split(/[._-]/)
  return (
    parts
      .slice(0, 2)
      .map((part) => (part.length > 0 ? part[0].toUpperCase() : ''))
      .join('') || email[0].toUpperCase()
  )
}

function changePersona(role: UserRole) {
  if (import.meta.env.VITE_DEMO_MODE !== 'true') return
  void import('@/demo/controls').then(({ activateDemoPersona }) => {
    if (activateDemoPersona(role)) window.location.reload()
  })
}

function changeScenario(scenario: DemoScenario) {
  if (import.meta.env.VITE_DEMO_MODE !== 'true') return
  void import('@/demo/controls').then(({ demoScenarioUrl }) => {
    window.location.assign(demoScenarioUrl(window.location.href, scenario))
  })
}

export default function NavUserMenu({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { isMobile } = useSidebar()
  const authUser = useAuthStore((state) => state.user)
  const logoutMutation = useLogout()
  const { theme, setTheme } = useTheme()
  const currentScenario =
    SCENARIO_OPTIONS.find(
      ({ value }) =>
        value ===
        new URLSearchParams(window.location.search).get('demoScenario'),
    ) ?? SCENARIO_OPTIONS[0]

  if (!authUser) return null

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu open={open} onOpenChange={onOpenChange}>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                className="data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground"
              />
            }
          >
            <Avatar className="size-8 rounded-lg">
              {authUser.avatar_url ? (
                <AvatarImage src={authUser.avatar_url} alt={authUser.email} />
              ) : null}
              <AvatarFallback className="rounded-lg">
                {getInitials(authUser.email)}
              </AvatarFallback>
            </Avatar>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{authUser.email}</span>
              <span className="truncate text-xs">
                {ROLE_LABELS[authUser.role] ?? authUser.role}
              </span>
            </div>
            <HugeiconsIcon icon={ChevronsUpDown} className="ml-auto size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--anchor-width) min-w-56 rounded-lg"
            side={isMobile ? 'bottom' : 'right'}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="p-0 font-normal">
                <Row gap={2} className="px-1 py-1.5 text-left text-sm">
                  <Avatar className="size-8 rounded-lg">
                    {authUser.avatar_url ? (
                      <AvatarImage
                        src={authUser.avatar_url}
                        alt={authUser.email}
                      />
                    ) : null}
                    <AvatarFallback className="rounded-lg">
                      {getInitials(authUser.email)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">
                      {authUser.email}
                    </span>
                    <span className="truncate text-xs">
                      {ROLE_LABELS[authUser.role] ?? authUser.role}
                    </span>
                  </div>
                </Row>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {isDemoMode ? (
              <>
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Demo tools</DropdownMenuLabel>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger
                      aria-label={`Persona: ${PERSONA_OPTIONS.find(({ value }) => value === authUser.role)?.label ?? authUser.role}`}
                    >
                      Persona
                      <span
                        className={cn(
                          textVariants({ variant: 'caption' }),
                          'ml-auto',
                        )}
                      >
                        {PERSONA_OPTIONS.find(
                          ({ value }) => value === authUser.role,
                        )?.label ?? authUser.role}
                      </span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <DropdownMenuRadioGroup value={authUser.role}>
                        {PERSONA_OPTIONS.map((option) => (
                          <DropdownMenuRadioItem
                            key={option.value}
                            value={option.value}
                            onClick={() => changePersona(option.value)}
                          >
                            {option.label}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger
                      aria-label={`Scenario: ${currentScenario.label}`}
                    >
                      Scenario
                      <span
                        className={cn(
                          textVariants({ variant: 'caption' }),
                          'ml-auto',
                        )}
                      >
                        {currentScenario.label}
                      </span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <DropdownMenuRadioGroup value={currentScenario.value}>
                        {SCENARIO_OPTIONS.map((option) => (
                          <DropdownMenuRadioItem
                            key={option.value}
                            value={option.value}
                            onClick={() => changeScenario(option.value)}
                          >
                            {option.label}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuGroup>
              <DropdownMenuLabel
                className={textVariants({ variant: 'caption' })}
              >
                Theme
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup value={theme ?? 'system'}>
                {THEME_OPTIONS.map((option) => (
                  <DropdownMenuRadioItem
                    key={option.value}
                    value={option.value}
                    onClick={() => setTheme(option.value)}
                  >
                    <HugeiconsIcon icon={option.icon} size={16} />
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem render={<Link to="/account/notifications" />}>
              <HugeiconsIcon icon={Notification03Icon} size={16} />
              Notifications
            </DropdownMenuItem>
            <DropdownMenuItem
              render={
                <a
                  href="https://docs.oore.build"
                  aria-label="Open Oore documentation"
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
            >
              <HugeiconsIcon icon={BookOpen01Icon} size={16} />
              Documentation
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => logoutMutation.mutate()}
              disabled={logoutMutation.isPending}
            >
              <HugeiconsIcon icon={Logout03Icon} size={16} />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
