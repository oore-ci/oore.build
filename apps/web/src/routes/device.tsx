import { useState } from 'react'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
} from '@hugeicons/core-free-icons'
import type {
  DeviceLoginRequestSummary,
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
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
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
  useApproveDeviceLogin,
  useDenyDeviceLogin,
  useDeviceLoginRequest,
} from '@/hooks/use-device-login'
import { useHasPermission } from '@/hooks/use-permissions'
import { useProjects } from '@/hooks/use-projects'
import { getApiErrorMessage } from '@/lib/api-client/api-error'
import { formatAbsoluteTime, relativeTime } from '@/lib/format-utils'
import {
  getActiveInstanceOrRedirect,
  requireAuthOrRedirect,
} from '@/lib/instance-context'
import { searchString, type SearchInput } from '@/lib/search-input'
import { PageMeta } from '@/lib/seo'
import { toast } from '@/lib/toast'
import { DEFAULT_TOKEN_ABILITIES } from './settings/-api-token-abilities'

interface DeviceSearch {
  code?: string
}

const CODE_LENGTH = 8

/** `bcdf ghjk` as the device shows it: `BCDF-GHJK`. */
function formatCode(raw: string): string {
  const letters = raw.replace(/[^a-z]/gi, '').toUpperCase()
  return letters.length > 4
    ? `${letters.slice(0, 4)}-${letters.slice(4, CODE_LENGTH)}`
    : letters
}

export const Route = createFileRoute('/device')({
  validateSearch: (search: SearchInput): DeviceSearch => {
    const code = formatCode(searchString(search, 'code') ?? '')
    return code ? { code } : {}
  },
  staticData: {
    breadcrumb: {
      title: 'Sign in a device',
    },
  },
  beforeLoad: (context) => {
    const instance = getActiveInstanceOrRedirect()
    requireAuthOrRedirect(instance.id, context)
  },
  component: DevicePage,
})

const EXPIRY_OPTIONS = {
  '30': '30 days',
  '90': '90 days',
  '365': '1 year',
} satisfies Record<string, string>

function DevicePage() {
  const { code } = Route.useSearch()
  const canApprove = useHasPermission('api_tokens:write')

  return (
    <PageLayout width="narrow">
      <PageMeta title="Sign in a device" noindex />
      <PageHeader title="Sign in a device" />
      {!canApprove ? (
        <Alert>
          <HugeiconsIcon icon={Alert02Icon} />
          <AlertTitle>Your role cannot sign in devices</AlertTitle>
          <AlertDescription>
            Signing in a device gives it an API token. Ask an owner or admin to
            change your role, or to sign the device in as themselves.
          </AlertDescription>
        </Alert>
      ) : code && code.replace('-', '').length === CODE_LENGTH ? (
        <DeviceRequest code={code} />
      ) : (
        <CodeEntry initial={code ?? ''} />
      )}
    </PageLayout>
  )
}

function CodeEntry({ initial }: { initial: string }) {
  const navigate = useNavigate({ from: '/device' })
  const [value, setValue] = useState(initial)
  const complete = value.replace('-', '').length === CODE_LENGTH

  return (
    <SettingsSurface>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (complete) void navigate({ search: { code: value } })
        }}
      >
        <Stack gap={2}>
          <Label htmlFor="device-code">Code</Label>
          <Input
            id="device-code"
            autoFocus
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            inputMode="text"
            placeholder="XXXX-XXXX"
            className="h-11 max-w-56 font-mono text-lg tracking-widest"
            value={value}
            onChange={(event) => setValue(formatCode(event.target.value))}
          />
          <Text>
            Enter the code the device shows, for example after{' '}
            <Mono>oore login</Mono> in a terminal.
          </Text>
        </Stack>
        <Button type="submit" disabled={!complete}>
          Continue
        </Button>
      </form>
    </SettingsSurface>
  )
}

function DeviceRequest({ code }: { code: string }) {
  const request = useDeviceLoginRequest(code)

  if (request.isLoading) {
    return (
      <SettingsSurface className="space-y-3">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </SettingsSurface>
    )
  }
  if (request.error) {
    const notFound =
      isOoreApiError(request.error) && request.error.code === 'not_found'
    return (
      <Stack gap={4}>
        <Alert variant="destructive">
          <HugeiconsIcon icon={Alert02Icon} />
          <AlertTitle>
            {notFound
              ? 'No device is waiting for this code'
              : 'Could not load the code'}
          </AlertTitle>
          <AlertDescription>
            {notFound
              ? `Check ${code} against the code on the device. Codes work for 10 minutes.`
              : getApiErrorMessage(request.error, {})}
          </AlertDescription>
        </Alert>
        <CodeEntry key="retry" initial="" />
      </Stack>
    )
  }
  if (!request.data) return null
  return request.data.status === 'pending' ? (
    <DeviceReview summary={request.data} />
  ) : (
    <DeviceOutcome summary={request.data} />
  )
}

function DeviceDetails({ summary }: { summary: DeviceLoginRequestSummary }) {
  const rows: Array<[string, React.ReactNode]> = [
    ['Code', <Mono key="code">{summary.user_code}</Mono>],
    ['Asked from', summary.requester_ip ?? 'Unknown address'],
    [
      'Asked',
      <span key="asked" title={formatAbsoluteTime(summary.created_at)}>
        {relativeTime(summary.created_at)}
      </span>,
    ],
  ]
  if (summary.requester_user_agent) {
    rows.push([
      'Client',
      <Mono key="agent" size="xs" className="break-all">
        {summary.requester_user_agent}
      </Mono>,
    ])
  }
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

function DeviceReview({ summary }: { summary: DeviceLoginRequestSummary }) {
  const approve = useApproveDeviceLogin()
  const deny = useDenyDeviceLogin()
  const projectsQuery = useProjects({ limit: 200 })
  const projects = projectsQuery.data?.projects ?? []
  const [abilities, setAbilities] = useState<Array<TokenAbility>>(
    DEFAULT_TOKEN_ABILITIES.filter((ability) =>
      summary.available_abilities.includes(ability),
    ),
  )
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
        device_login_not_pending:
          'This code was already approved, denied or expired.',
      }),
    )
  }

  function handleApprove() {
    approve.mutate(
      {
        userCode: summary.user_code,
        body: {
          abilities: abilities.filter((ability) =>
            summary.available_abilities.includes(ability),
          ),
          // Only abilities the token holds can ask first.
          approval_abilities: askFirst.filter(
            (ability) =>
              abilities.includes(ability) &&
              summary.available_abilities.includes(ability),
          ),
          project_ids: appScope === 'chosen' ? projectIds : [],
          expires_at:
            Math.floor(Date.now() / 1000) + Number(expiry) * 24 * 60 * 60,
        },
      },
      { onError },
    )
  }

  return (
    <Stack gap={4}>
      <SettingsSurface className="space-y-4">
        <Stack gap={1}>
          <h2 className="text-base font-semibold">{summary.client_name}</h2>
          <Text>wants to sign in to Oore as you.</Text>
        </Stack>
        <DeviceDetails summary={summary} />
        <Alert>
          <HugeiconsIcon icon={Alert02Icon} />
          <AlertDescription>
            Only approve a code you started yourself. The device gets an API
            token that acts as you.
          </AlertDescription>
        </Alert>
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
        </Stack>
        <div className="grid gap-4 sm:grid-cols-2">
          <Stack gap={2}>
            <Label htmlFor="device-apps">Apps</Label>
            <Select
              value={appScope}
              onValueChange={(value) => {
                if (value === 'all' || value === 'chosen') setAppScope(value)
              }}
              items={TOKEN_APP_SCOPE_OPTIONS}
            >
              <SelectTrigger id="device-apps" className="w-full">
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
            <Label htmlFor="device-expiry">Expires after</Label>
            <Select
              value={expiry}
              onValueChange={(value) => {
                if (value === '30' || value === '90' || value === '365') {
                  setExpiry(value)
                }
              }}
              items={EXPIRY_OPTIONS}
            >
              <SelectTrigger id="device-expiry" className="w-full">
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
            deny.mutate({ userCode: summary.user_code }, { onError })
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
        The token is named “{summary.client_name}”, has your role (
        {summary.role.replace('_', ' ')}) at most, and can be revoked in
        Settings, API tokens.
      </Text>
    </Stack>
  )
}

function DeviceOutcome({ summary }: { summary: DeviceLoginRequestSummary }) {
  const approved =
    summary.status === 'approved' || summary.status === 'consumed'
  const expired = summary.status === 'expired'
  const icon = approved
    ? CheckmarkCircle02Icon
    : expired
      ? Clock01Icon
      : Cancel01Icon
  const title = approved
    ? 'Device signed in'
    : expired
      ? 'This code expired'
      : 'Sign-in denied'
  const description = approved
    ? `${summary.client_name} receives its token in a few seconds. You can close this page.`
    : expired
      ? 'Run oore login again on the device to get a new code.'
      : `${summary.client_name} was not signed in.`

  return (
    <Empty className="border bg-card">
      <EmptyHeader>
        <EmptyMedia
          variant="icon"
          className={approved ? 'text-success' : undefined}
        >
          <HugeiconsIcon icon={icon} />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {approved ? (
          <Button variant="outline" render={<Link to="/settings/api-tokens" />}>
            View API tokens
          </Button>
        ) : (
          <Button variant="outline" render={<Link to="/device" search={{}} />}>
            Enter another code
          </Button>
        )}
      </EmptyContent>
    </Empty>
  )
}
