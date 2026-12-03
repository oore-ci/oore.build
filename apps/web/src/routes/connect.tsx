import { useEffect, useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Link01Icon,
} from '@hugeicons/core-free-icons'
import type {
  McpOAuthDecision,
  McpOAuthRequestSummary,
  TokenAbility,
} from '@oore/client/models'
import { isOoreApiError } from '@oore/client/client'

import PageHeader from '@/components/page-header'
import PageLayout from '@/components/page-layout'
import { SettingsSurface } from '@/components/settings/settings-section'
import {
  TOKEN_APP_SCOPE_OPTIONS,
  TokenAbilitiesPicker,
  TokenAppsPicker,
} from '@/components/token-scope-fields'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Mono } from '@/components/layout/mono'
import { Stack } from '@/components/layout/stack'
import { Text } from '@/components/layout/text'
import {
  useApproveMcpOAuth,
  useDenyMcpOAuth,
  useMcpOAuthRequest,
} from '@/hooks/use-mcp-oauth'
import { useHasPermission } from '@/hooks/use-permissions'
import { useProjects } from '@/hooks/use-projects'
import { getApiErrorMessage } from '@/lib/api-client/api-error'
import { isDemoMode } from '@/lib/demo-mode'
import { formatAbsoluteTime, relativeTime } from '@/lib/format-utils'
import {
  getActiveInstanceOrRedirect,
  requireAuthOrRedirect,
} from '@/lib/instance-context'
import { searchString, type SearchInput } from '@/lib/search-input'
import { PageMeta } from '@/lib/seo'
import { toast } from '@/lib/toast'
import { TOKEN_ABILITIES } from './settings/-api-token-abilities'

interface ConnectSearch {
  request?: string
}

export const Route = createFileRoute('/connect')({
  validateSearch: (search: SearchInput): ConnectSearch => {
    const request = searchString(search, 'request')?.trim()
    return request ? { request } : {}
  },
  staticData: {
    breadcrumb: {
      title: 'Connect an app',
    },
  },
  beforeLoad: (context) => {
    const instance = getActiveInstanceOrRedirect()
    requireAuthOrRedirect(instance.id, context)
  },
  component: ConnectPage,
})

const EXPIRY_OPTIONS = {
  '30': '30 days',
  '90': '90 days',
  '365': '1 year',
} satisfies Record<string, string>

/** Abilities ticked for the person when the app asks for them. Anything
 * that can change store releases or settings is always their own choice. */
const PRESELECTABLE: ReadonlyArray<TokenAbility> = [
  'read',
  'build',
  'release_operate',
]

function abilityLabel(value: TokenAbility): string {
  return TOKEN_ABILITIES.find((a) => a.value === value)?.label ?? value
}

/**
 * Whether the browser may be sent to `target`: HTTPS, or HTTP on this
 * computer. The daemon only ever answers such addresses; this is a second
 * check before leaving Oore.
 */
export function isSafeRedirect(target: string): boolean {
  let url: URL
  try {
    url = new URL(target)
  } catch {
    return false
  }
  if (url.protocol === 'https:') return true
  return (
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
}

function ConnectPage() {
  const { request } = Route.useSearch()
  const canApprove = useHasPermission('api_tokens:write')

  return (
    <PageLayout width="narrow">
      <PageMeta title="Connect an app" noindex />
      <PageHeader title="Connect an app" />
      {!canApprove ? (
        <Alert>
          <HugeiconsIcon icon={Alert02Icon} />
          <AlertTitle>Your role cannot connect apps</AlertTitle>
          <AlertDescription>
            Connecting an app gives it an API token. Ask an owner or admin to
            change your role.
          </AlertDescription>
        </Alert>
      ) : request ? (
        <ConnectRequest request={request} />
      ) : (
        <Outcome
          icon={Link01Icon}
          title="No app is waiting"
          description="Start from the chat app: add Oore as a connector there, and it sends you here to approve it."
        />
      )}
    </PageLayout>
  )
}

function ConnectRequest({ request }: { request: string }) {
  const query = useMcpOAuthRequest(request)
  const [decision, setDecision] = useState<{
    decision: McpOAuthDecision
    clientName: string
  } | null>(null)

  if (decision) {
    return (
      <Leaving decision={decision.decision} clientName={decision.clientName} />
    )
  }
  if (query.isLoading) {
    return (
      <SettingsSurface className="space-y-3">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </SettingsSurface>
    )
  }
  if (query.error) {
    const notFound =
      isOoreApiError(query.error) && query.error.code === 'not_found'
    return (
      <Alert variant="destructive">
        <HugeiconsIcon icon={Alert02Icon} />
        <AlertTitle>
          {notFound
            ? 'No app is waiting for this link'
            : 'Could not load the request'}
        </AlertTitle>
        <AlertDescription>
          {notFound
            ? 'Links work for 10 minutes and only on the Oore instance that made them. Connect the app again from the chat app.'
            : getApiErrorMessage(query.error, {})}
        </AlertDescription>
      </Alert>
    )
  }
  if (!query.data) return null
  return query.data.status === 'pending' ? (
    <Review
      request={request}
      summary={query.data}
      onDecided={(next) =>
        setDecision({ decision: next, clientName: query.data.client_name })
      }
    />
  ) : (
    <Decided summary={query.data} />
  )
}

function ClientMark({ summary }: { summary: McpOAuthRequestSummary }) {
  return (
    <Avatar size="lg" className="rounded-xl after:rounded-xl">
      {summary.logo_uri ? (
        <AvatarImage
          src={summary.logo_uri}
          alt=""
          referrerPolicy="no-referrer"
          className="rounded-xl"
        />
      ) : null}
      <AvatarFallback className="rounded-xl text-base font-semibold">
        {summary.client_name.slice(0, 1).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  )
}

function Details({ summary }: { summary: McpOAuthRequestSummary }) {
  const rows: Array<[string, React.ReactNode]> = [
    [
      'App ID',
      <span key="id" className="block min-w-0">
        <span className="block font-medium">{summary.client_host}</span>
        <Mono size="xs" className="block break-all text-muted-foreground">
          {summary.client_id}
        </Mono>
      </span>,
    ],
    ['Sends you back to', <Mono key="back">{summary.redirect_host}</Mono>],
    ['Asked from', summary.requester_ip ?? 'Unknown address'],
    [
      'Asked',
      <span key="asked" title={formatAbsoluteTime(summary.created_at)}>
        {relativeTime(summary.created_at)}
      </span>,
    ],
  ]
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Review({
  request,
  summary,
  onDecided,
}: {
  request: string
  summary: McpOAuthRequestSummary
  onDecided: (decision: McpOAuthDecision) => void
}) {
  const approve = useApproveMcpOAuth()
  const deny = useDenyMcpOAuth()
  const projectsQuery = useProjects({ limit: 200 })
  const projects = projectsQuery.data?.projects ?? []
  const asked = summary.requested_abilities
  const [abilities, setAbilities] = useState<Array<TokenAbility>>(() => {
    const fallback: Array<TokenAbility> = ['read', 'build']
    const preselected = (asked.length > 0 ? asked : fallback)
      .filter((ability) => PRESELECTABLE.includes(ability))
      .filter((ability) => summary.available_abilities.includes(ability))
    return preselected.length > 0 ? preselected : ['read']
  })
  const notTicked = asked.filter((ability) => !abilities.includes(ability))
  const [askFirst, setAskFirst] = useState<Array<TokenAbility>>([])
  const [appScope, setAppScope] =
    useState<keyof typeof TOKEN_APP_SCOPE_OPTIONS>('all')
  const [projectIds, setProjectIds] = useState<Array<string>>([])
  const [expiry, setExpiry] = useState<keyof typeof EXPIRY_OPTIONS>('90')
  const busy = approve.isPending || deny.isPending
  const appsMissing = appScope === 'chosen' && projectIds.length === 0

  function onError(err: Error) {
    toast.error(
      getApiErrorMessage(err, {
        mcp_oauth_not_pending:
          'This request was already approved, denied or expired.',
      }),
    )
  }

  function handleApprove() {
    approve.mutate(
      {
        request,
        body: {
          abilities: abilities.filter((ability) =>
            summary.available_abilities.includes(ability),
          ),
          project_ids: appScope === 'chosen' ? projectIds : [],
          // Only abilities the token holds can ask first.
          approval_abilities: askFirst.filter(
            (ability) =>
              abilities.includes(ability) &&
              summary.available_abilities.includes(ability),
          ),
          expires_at:
            Math.floor(Date.now() / 1000) + Number(expiry) * 24 * 60 * 60,
        },
      },
      { onError, onSuccess: onDecided },
    )
  }

  return (
    <Stack gap={4}>
      <SettingsSurface className="space-y-4">
        <div className="flex items-center gap-3">
          <ClientMark summary={summary} />
          <Stack gap={1} className="min-w-0">
            <h2 className="truncate text-base font-semibold">
              {summary.client_name}
            </h2>
            <Text>wants to use Oore as you, through the MCP server.</Text>
          </Stack>
        </div>
        <Details summary={summary} />
        {summary.redirect_is_local ? (
          <Alert>
            <HugeiconsIcon icon={Alert02Icon} />
            <AlertTitle>It returns to a program on your computer</AlertTitle>
            <AlertDescription>
              Any program on this computer could ask this way and use the name{' '}
              {summary.client_name}. Approve only if you just connected an app
              on this computer.
            </AlertDescription>
          </Alert>
        ) : (
          <Alert>
            <HugeiconsIcon icon={Alert02Icon} />
            <AlertDescription>
              Approve only if you just added Oore in {summary.client_name}. It
              gets an API token that acts as you.
            </AlertDescription>
          </Alert>
        )}
        <Separator />
        <Stack gap={2}>
          <p className="text-sm leading-none font-medium">What it can do</p>
          <TokenAbilitiesPicker
            value={abilities}
            onChange={setAbilities}
            available={summary.available_abilities}
            askFirst={askFirst}
            onAskFirstChange={setAskFirst}
          />
          {notTicked.length > 0 ? (
            <Text variant="caption">
              It also asked for{' '}
              {notTicked.map(abilityLabel).join(', ').toLowerCase()}. Tick it
              only if you want it to.
            </Text>
          ) : null}
        </Stack>
        <div className="grid gap-4 sm:grid-cols-2">
          <Stack gap={2}>
            <Label htmlFor="connect-apps">Apps</Label>
            <Select
              value={appScope}
              onValueChange={(value) => {
                if (value === 'all' || value === 'chosen') setAppScope(value)
              }}
              items={TOKEN_APP_SCOPE_OPTIONS}
            >
              <SelectTrigger id="connect-apps" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(TOKEN_APP_SCOPE_OPTIONS).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Stack>
          <Stack gap={2}>
            <Label htmlFor="connect-expiry">Expires after</Label>
            <Select
              value={expiry}
              onValueChange={(value) => {
                if (value === '30' || value === '90' || value === '365') {
                  setExpiry(value)
                }
              }}
              items={EXPIRY_OPTIONS}
            >
              <SelectTrigger id="connect-expiry" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(EXPIRY_OPTIONS).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Stack>
        </div>
        {appScope === 'chosen' ? (
          <TokenAppsPicker
            value={projectIds}
            onChange={setProjectIds}
            projects={projects}
            isLoading={projectsQuery.isLoading}
          />
        ) : null}
      </SettingsSurface>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            deny.mutate({ request }, { onError, onSuccess: onDecided })
          }
        >
          {deny.isPending ? <Spinner className="size-4" /> : null}
          Deny
        </Button>
        <Button disabled={busy || appsMissing} onClick={handleApprove}>
          {approve.isPending ? <Spinner className="size-4" /> : null}
          Approve
        </Button>
      </div>
      <Text variant="caption">
        The token is named “{summary.client_name} (MCP)”, has your role (
        {summary.role.replace('_', ' ')}) at most, and can be revoked in
        Settings, API tokens. When it expires, the app asks you to connect it
        again.
      </Text>
    </Stack>
  )
}

/** Shown while the browser goes back to the app. */
function Leaving({
  decision,
  clientName,
}: {
  decision: McpOAuthDecision
  clientName: string
}) {
  const safe = isSafeRedirect(decision.redirect_to)
  const approved = decision.status === 'approved'

  useEffect(() => {
    // The demo has no real app to return to.
    if (safe && !isDemoMode) window.location.assign(decision.redirect_to)
  }, [decision.redirect_to, safe])

  return (
    <Outcome
      icon={approved ? CheckmarkCircle02Icon : Cancel01Icon}
      success={approved}
      title={approved ? `${clientName} is connected` : 'Not connected'}
      description={
        approved
          ? `Taking you back to ${clientName}. You can revoke its token in Settings, API tokens.`
          : `Taking you back to ${clientName}. It was not given access.`
      }
    >
      {safe ? (
        <Button
          variant="outline"
          render={<a href={decision.redirect_to} rel="noreferrer" />}
        >
          Back to {clientName}
        </Button>
      ) : null}
    </Outcome>
  )
}

/** A request decided earlier, or expired. */
function Decided({ summary }: { summary: McpOAuthRequestSummary }) {
  if (summary.status === 'expired') {
    return (
      <Outcome
        icon={Clock01Icon}
        title="This request expired"
        description={`Requests work for 10 minutes. Connect ${summary.client_name} again from the chat app.`}
      />
    )
  }
  if (summary.status === 'denied') {
    return (
      <Outcome
        icon={Cancel01Icon}
        title="Not connected"
        description={`${summary.client_name} was denied access.`}
      />
    )
  }
  return (
    <Outcome
      icon={CheckmarkCircle02Icon}
      success
      title={`${summary.client_name} is connected`}
      description="This request was already approved. You can close this page."
    >
      <Button variant="outline" render={<Link to="/settings/api-tokens" />}>
        View API tokens
      </Button>
    </Outcome>
  )
}

function Outcome({
  icon,
  title,
  description,
  success,
  children,
}: {
  icon: typeof Clock01Icon
  title: string
  description: string
  success?: boolean
  children?: React.ReactNode
}) {
  return (
    <Empty className="border bg-card">
      <EmptyHeader>
        <EmptyMedia
          variant="icon"
          className={success ? 'text-success' : undefined}
        >
          <HugeiconsIcon icon={icon} />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {children ? <EmptyContent>{children}</EmptyContent> : null}
    </Empty>
  )
}
