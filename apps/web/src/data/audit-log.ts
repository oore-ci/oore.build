// The audit log in sentences: who did what, to what, and the facts behind
// it. One template per action the daemon records.
import type { AuditLogEntry } from '@oore/client/models'
import * as v from 'valibot'
import { fileSize as formatFileSize } from './files'

/** One piece of an audit sentence. `strong` marks a name. */
export interface AuditPart {
  strong?: boolean
  text: string
}

export interface AuditDescription {
  actor: string
  meta: string | null
  problem: 'Blocked' | 'Failed' | null
  say: Array<AuditPart>
}

export type AuditValue =
  | { kind: 'text'; text: string }
  | { kind: 'number'; number: number }
  | { kind: 'flag'; on: boolean }
  | { kind: 'list'; items: Array<string> }
  | { kind: 'other'; json: string }

type Details = ReadonlyMap<string, AuditValue>

export interface ParsedAuditDetails {
  fields: Details
  note: string | null
}

const valueSchema = v.union([
  v.pipe(
    v.string(),
    v.transform((text): AuditValue => ({ kind: 'text', text })),
  ),
  v.pipe(
    v.number(),
    v.transform((number): AuditValue => ({ kind: 'number', number })),
  ),
  v.pipe(
    v.boolean(),
    v.transform((on): AuditValue => ({ kind: 'flag', on })),
  ),
  v.pipe(
    v.array(v.union([v.string(), v.number()])),
    v.transform((items): AuditValue => ({
      kind: 'list',
      items: items.map(String),
    })),
  ),
  v.null(),
  v.pipe(
    v.unknown(),
    v.transform((val): AuditValue => ({
      kind: 'other',
      json: JSON.stringify(val),
    })),
  ),
])
const detailsSchema = v.record(v.string(), valueSchema)

const ROLES = new Map([
  ['owner', 'Owner'],
  ['admin', 'Admin'],
  ['developer', 'Developer'],
  ['qa_viewer', 'QA Viewer'],
  ['maintainer', 'Maintainer'],
  ['viewer', 'Viewer'],
])
const PROPER = new Map(
  'API GitHub GitLab iOS OIDC QA SMTP URL IP ID'
    .split(' ')
    .map((w) => [w.toLowerCase(), w]),
)
const STORES = new Map([
  ['app_store', 'the App Store'],
  ['google_play', 'Google Play'],
])

const label = (value: string) => {
  const words = value
    .trim()
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
  if (!words) return ''
  return (words[0].toUpperCase() + words.slice(1).toLowerCase())
    .split(' ')
    .map((w) => PROPER.get(w.toLowerCase()) ?? w)
    .join(' ')
}

const text = (d: Details, k: string): string | undefined => {
  const val = d.get(k)
  if (val?.kind === 'text') return val.text.trim() || undefined
  return val?.kind === 'number' ? String(val.number) : undefined
}
const count = (d: Details, k: string): number | undefined => {
  const val = d.get(k)
  return val?.kind === 'number'
    ? val.number
    : val?.kind === 'list'
      ? val.items.length
      : undefined
}
const flag = (d: Details, k: string) => {
  const val = d.get(k)
  return val?.kind === 'flag' ? val.on : undefined
}
const items = (d: Details, k: string) => {
  const val = d.get(k)
  return val?.kind === 'list' ? val.items : undefined
}
const plural = (n: number, noun: string) =>
  n === 1 ? `1 ${noun}` : `${n} ${noun === 'person' ? 'people' : `${noun}s`}`
const role = (d: Details, k: string) => {
  const val = text(d, k)
  return val ? (ROLES.get(val) ?? label(val)) : undefined
}
const labelled = (d: Details, k: string) => {
  const val = text(d, k)
  return val ? label(val) : undefined
}
const joined = (parts: Array<string | undefined | null | false>) => {
  const kept = parts.filter((p): p is string => Boolean(p))
  return kept.length > 0 ? kept.join(' · ') : null
}
const amount = (d: Details, k: string, noun: string) => {
  const n = count(d, k) ?? 0
  return n > 0 && plural(n, noun)
}
const amountWith = (d: Details, k: string, noun: string, verb: string) => {
  const val = amount(d, k, noun)
  return val && `${val} ${verb}`
}
const expires = (d: Details) => {
  const at = count(d, 'expires_at')
  if (at == null) return false
  return `Expires ${new Date(at * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
}
const percent = (d: Details, k: string) => {
  const n = count(d, k)
  return n == null ? undefined : `${Math.round(n * 1000) / 10}%`
}

export function parseAuditDetails(
  details: string | null | undefined,
): ParsedAuditDetails {
  const raw = details?.trim()
  if (!raw) return { fields: new Map(), note: null }
  const fields = new Map<string, AuditValue>()
  try {
    const parsed = v.safeParse(detailsSchema, JSON.parse(raw))
    if (parsed.success) {
      for (const [k, val] of Object.entries(parsed.output)) {
        if (val) fields.set(k, val)
      }
      return { fields, note: null }
    }
  } catch {
    // Fall through to older `k=v` format.
  }
  for (const pair of raw.split(/,\s*/)) {
    const m = /^(\w+)=(.*)$/.exec(pair)
    if (!m) return { fields: new Map(), note: raw }
    fields.set(m[1], { kind: 'text', text: m[2] })
  }
  return { fields, note: null }
}

interface Context {
  d: Details
  entry: AuditLogEntry
  name: (id: string | null | undefined) => string | undefined
}

const strong = (t: string): AuditPart => ({ text: t, strong: true })
const plain = (t: string): AuditPart => ({ text: t })
const named = (val: string | undefined, fallback: string): AuditPart =>
  val ? strong(val) : plain(fallback)

const build = ({ entry }: Context): AuditPart =>
  entry.build_number == null
    ? plain('a build')
    : strong(
        [entry.project_name, entry.pipeline_name, `#${entry.build_number}`]
          .filter(Boolean)
          .join(' '),
      )
const pipeline = ({ d, entry, name }: Context): AuditPart => {
  const own =
    entry.pipeline_name ?? name(entry.resource_id) ?? text(d, 'pipeline_name')
  return own
    ? strong([entry.project_name, own].filter(Boolean).join(' '))
    : plain('a pipeline')
}
const app = ({ d, entry }: Context) =>
  named(entry.project_name ?? text(d, 'project_name'), 'an app')
const resource = ({ d, entry, name }: Context, fb: string, k = 'name') =>
  named(name(entry.resource_id) ?? text(d, k), fb)

function renderSay(pattern: string, c: Context): Array<AuditPart> {
  const out: Array<AuditPart> = []
  const push = (part: AuditPart) => {
    const prev = out.at(-1)
    if (!part.strong && prev && !prev.strong) prev.text += part.text
    else if (part.text) out.push(part)
  }
  let pos = 0
  for (const m of pattern.matchAll(/\{([^}]+)\}/g)) {
    if (m.index > pos) push(plain(pattern.slice(pos, m.index)))
    pos = m.index + m[0].length
    const [kind, a, b] = m[1].split(':')
    if (kind === 'build') push(build(c))
    else if (kind === 'pipe') push(pipeline(c))
    else if (kind === 'app') push(app(c))
    else if (kind === 'res') push(resource(c, a, b || 'name'))
    else if (kind === 'name') push(named(text(c.d, a), b))
    else if (kind === 'user')
      push(named(c.name(a ? text(c.d, a) : c.entry.resource_id), 'a user'))
    else if (kind === 'invited')
      push(named(text(c.d, 'email') ?? c.name(c.entry.resource_id), 'a user'))
    else if (kind === 'newName')
      push(named(text(c.d, 'new_name') ?? c.name(c.entry.resource_id), a))
    else if (kind === 'store')
      push(
        plain(
          text(c.d, 'store') === 'app_store'
            ? 'App Store Connect'
            : 'Google Play',
        ),
      )
    else if (kind === 'storePrep')
      push(plain(STORES.get(text(c.d, 'store') ?? '') ?? 'the store'))
    else if (kind === 'role') push(plain(role(c.d, a) ?? 'a new role'))
    else if (kind === 'asRole') {
      const r = role(c.d, 'role')
      if (r) push(plain(` as ${r}`))
    }
  }
  if (pos < pattern.length) push(plain(pattern.slice(pos)))
  return out
}

function evalMetaPart(
  spec: string,
  { d, name }: Context,
): string | false | undefined {
  const [op, a = '', b = '', c = ''] = spec.split(':')
  switch (op) {
    case 'lit':
      return a
    case 't':
      return text(d, a)
    case 't2':
      return text(d, a) ?? text(d, b)
    case 'l':
      return labelled(d, a)
    case 'nm':
      return name(text(d, a))
    case 'nmFb': {
      const val = text(d, a)
      return val && `${b}${name(val) ?? c}`
    }
    case 'pre': {
      const val = text(d, a)
      return val && `${b}${val}`
    }
    case 'suf': {
      const val =
        b === 'l' ? labelled(d, a) : b === 'r' ? role(d, a) : text(d, a)
      return val && `${val}${c}`
    }
    case 'pct': {
      const val = percent(d, a)
      return val && `${b}${val}`
    }
    case 'ft': {
      const [x, y] = [text(d, a), text(d, b)]
      return x && y ? `${label(x)} to ${label(y)}` : false
    }
    case 'am':
      return amount(d, a, b)
    case 'aw':
      return amountWith(d, a, b, c)
    case 'exp':
      return expires(d)
    case 'ft_on':
      return flag(d, a) === true && b
    case 'ft_off':
      return flag(d, a) === false && b
    case 'ok': {
      const ok = flag(d, 'ok')
      return ok === true ? a : ok === false ? b : false
    }
    case 'list': {
      const list = items(d, a)
      return list ? list.join(', ') || b || false : false
    }
    case 'keep': {
      const n = count(d, a)
      return n != null && `Keep ${plural(n, 'day')}`
    }
    case 'ready':
      return flag(d, 'ready') === true
        ? 'All checks passed'
        : amountWith(d, 'failed_checks', 'check', 'did not pass')
    case 'clean': {
      const freed = count(d, 'bytes_reclaimed') ?? 0
      const extra = a.split(';').map((pair) => {
        const [k, noun, verb] = pair.split(',')
        return amountWith(d, k, noun, verb)
      })
      return (
        joined([
          flag(d, 'dry_run') === true && 'Dry run',
          joined([...extra, freed > 0 && `${formatFileSize(freed)} freed`]) ??
            'Nothing to delete',
        ]) ?? false
      )
    }
    default:
      return false
  }
}

const evalMeta = (spec: string, c: Context): string | null =>
  joined(spec.split('+').map((part) => evalMetaPart(part, c)))

type Template = (c: Context) => { meta?: string | null; say: Array<AuditPart> }
const TEMPLATES = new Map<string, Template>()
for (const line of `
local_recovery_login_succeeded|signed in with a recovery link
local_recovery_capability_minted|created a recovery sign-in link
owner_created|became the owner of this instance
owner_created_auto_local|became the owner of this instance
owner_backfilled|became the owner of this instance
user_activated|accepted their invitation
project_deleted|deleted an app
external_access_trusted_proxy_settings_updated|updated the trusted proxy settings
external_access_enabled|turned on external access
instance_preferences_updated|updated the instance preferences
runtime_update_started|started an update of Oore
trusted_proxy_login_succeeded|signed in|lit:Through the proxy+t:peer_ip
trusted_proxy_login_blocked_untrusted_peer|tried to sign in from an address that is not a trusted proxy|t:peer_ip
local_recovery_login_failed|failed to sign in with a recovery link|l:reason
local_recovery_capability_mint_failed|could not create a recovery sign-in link|l:reason
local_operator_request_failed|refused a command from the local operator|l:reason
mcp_oauth_approved|connected {name:client_name:an app}|t:redirect_host+t:abilities
mcp_oauth_denied|refused to connect {name:client_name:an app}|t:ip
mcp_oauth_code_reused|revoked the token of {name:client_name:an app} after its sign-in code was used twice|t:ip
device_login_approved|signed in {name:client_name:a device}|t:ip+t:abilities
device_login_denied|denied sign-in for {name:client_name:a device}|t:ip
user_invited|invited {invited}{asRole}
user_disabled|disabled {user}|aw:revoked_sessions:session:ended+aw:revoked_api_tokens:API token:revoked
service_account_created|created the service account {user}|suf:role:r: role
user_enabled|enabled {user} again
api_token_created|created the API token {res:a token}|suf:role:r: role+pre:prefix:Starts with +nmFb:service_account:For :a service account+pre:via:Through 
api_token_revoked|revoked the API token {res:a token}
app_store_connect_key_created|added the App Store Connect key {res:a key}
app_store_connect_key_updated|updated the App Store Connect key {res:a key}
app_store_connect_key_deleted|deleted the App Store Connect key {res:a key}
project_created|created the app {app}
project_updated|updated the app {app}
update_project_retention|set cleanup rules for {app}
delete_project_retention|removed the cleanup rules of {app}
project_member_added|added {user:added_user_id} to {app}{asRole}
project_member_role_updated|made {user:target_user_id} {role:new_role} in {app}
project_member_removed|removed {user:removed_user_id} from {app}
project_store_connected|connected {store} to {app}
project_store_disconnected|disconnected {store} from {app}
project_store_tested|tested the {store} connection of {app}|ok:Passed:Failed
build_created|started {build}
build_rerun|reran a build as {build}
build_approval_requested|asked for approval to run {build}
build_kept|kept {build} from cleanup
build_unkept|stopped keeping {build}
store_upload_completed|uploaded {build} to the store
scoped_download_token_revoked|revoked a download link for {build}
build_step_retry|retried failed steps as {build}|list:retry_steps
build_canceled|canceled {build}|pre:from_status:Was 
build_approved|approved {build}|t:reason
build_rejected|rejected {build}|t:reason
build_sent_to_testers|sent {build} to testers|nm:group_id+am:recipients:person
store_upload_record_failed|uploaded {build} but could not record the release|t:error
artifact_install_link_generated|created an install link for {build}|l:platform+exp
scoped_download_token_created|created a download link for {build}|ft_on:single_use:Works once+exp
artifact_download_link_generated|created a download link for {build}|nm:artifact_id
latest_install_link_created|created a latest-build install link for {pipe}|l:platform+t:branch
latest_install_link_deleted|deleted a latest-build install link for {pipe}
ios_device_self_registered|registered the device {name:device_name:a device} for {pipe}|t:product
pipeline_ios_device_registered|registered the device {name:device_name:a device} for {pipe}
release_created|released {build} to {storePrep}|suf:track:l: track+pct:rollout_fraction:
release_approved|approved the release of {build}|t:reason
release_paused|paused the release of {build}|t:reason
release_resumed|resumed the release of {build}|t:reason
release_halted|halted the release of {build}|t:reason
release_completed|completed the release of {build}|t:reason
release_retried|rechecked the release of {build}|t:reason
release_released_now|published the release of {build}|t:reason
release_resubmitted|resubmitted the release of {build}|t:reason
release_pulled_from_review|pulled from review the release of {build}|t:reason
release_marked_sent_for_review|marked as sent for review the release of {build}|t:reason
release_marked_rejected|marked as rejected the release of {build}|t:reason
release_schedule_attached|scheduled the rollout for the release of {build}|t:reason
release_schedule_detached|stopped the scheduled rollout for the release of {build}|t:reason
release_raised|raised the release of {build}|pct:to_fraction:To 
release_advanced|advanced the release of {build}|pct:to_fraction:To 
release_synced_from_store|synced from the store the release of {build}|ft:from_state:to_state
promotion_requested|asked to promote {build} to {name:environment:a track}|t2:reason:error
promotion_approved|approved promoting {build} to {name:environment:a track}|t2:reason:error
promotion_rejected|rejected promoting {build} to {name:environment:a track}|t2:reason:error
promotion_completed|promoted {build} to {name:environment:a track}|t2:reason:error
promotion_failed|could not promote {build} to {name:environment:a track}|t2:reason:error
release_notes_updated|updated the release notes of {app}|pre:version_name:Version 
pipeline_created|created the pipeline {pipe}|pre:config_path:From 
pipeline_updated|updated the pipeline {pipe}
pipeline_deleted|deleted a pipeline|aw:artifacts_deleted:artifact:deleted
pipeline_android_signing_updated|updated Android signing for {pipe}
pipeline_ios_signing_updated|updated iOS signing for {pipe}
pipeline_app_store_publish_updated|updated App Store publishing for {pipe}|ft_off:enabled:Turned off
pipeline_google_play_publish_updated|updated Google Play publishing for {pipe}|ft_off:enabled:Turned off+suf:track:l: track
pipeline_google_play_credentials_tested|tested the Google Play credentials of {pipe}|ok:Passed:Did not pass
pipeline_ios_signing_sync|synced iOS signing for {pipe}|aw:updated_profiles:profile:updated
environment_created|created the track {name:key:a track} in {app}
environment_updated|updated the track {name:key:a track} in {app}
environment_deleted|deleted the track {name:key:a track} from {app}
integration_created|connected the source {res:a source:display_name}|l:provider
integration_deleted|removed the source {res:a source:display_name}
integration_credential_replaced|replaced the credential of the source {res:a source}
gitlab_repository_webhook_secret_rotated|rotated the webhook secret of {name:repository_full_name:a repository}
runner_registered|added the runner {res:a runner:runner_name}
runner_cache_purge_requested|asked for the caches to be cleared on the runner {res:a runner}
runner_renamed|renamed the runner {name:previous_name:a runner} to {newName:a new name}
runner_labels_updated|changed the labels of the runner {res:a runner}|list:new_labels:No labels
runner_concurrency_updated|changed how many builds the runner {res:a runner} runs at once|ft:previous_max_concurrent_builds:new_max_concurrent_builds
notification_channel_created|added the notification channel {res:a channel}
notification_channel_updated|updated the notification channel {res:a channel}
notification_channel_deleted|deleted the notification channel {res:a channel}
tester_group_created|created the tester group {res:a group}
tester_group_updated|updated the tester group {res:a group}
tester_group_deleted|deleted the tester group {res:a group}
update_retention_policy|updated the cleanup policy|ft_off:enabled:Turned off+keep:max_age_days
artifact_storage_updated|changed where artifacts are stored|l:provider
external_access_network_settings_updated|updated the external access addresses|t:public_url
external_access_preflight_checked|checked that external access is ready|ready
external_access_oidc_configured|set up single sign-on|t:issuer_url
external_access_enable_blocked|tried to turn on external access|aw:failed_checks:check:did not pass
runtime_mode_changed|changed the runtime mode|ft:from_mode:to_mode
remote_auth_mode_changed|changed how people sign in|ft:from_remote_auth_mode:to_remote_auth_mode
retention_cleanup_completed|cleaned up old builds|clean:builds_expired,build,expired;artifacts_deleted,artifact,deleted
artifact_expiry_cleanup_completed|cleaned up expired artifacts|clean:artifacts_deleted,artifact,deleted;tokens_deleted,install link,deleted`
  .trim()
  .split('\n')) {
  const [action, pattern, metaSpec] = line.split('|')
  TEMPLATES.set(action, (c) => ({
    say: renderSay(pattern, c),
    meta: metaSpec ? evalMeta(metaSpec, c) : undefined,
  }))
}

const secretTpl =
  (verb: string): Template =>
  (c) => {
    const scope = text(c.d, 'scope')
    const where =
      scope === 'pipeline' ? pipeline(c) : scope === 'project' ? app(c) : null
    return {
      say: [
        plain(`${verb} the secret `),
        named(text(c.d, 'name'), 'a secret'),
        ...(where ? [plain(' in '), where] : []),
      ],
      meta: scope === 'instance' ? 'Shared by every app' : null,
    }
  }

TEMPLATES.set('role_changed', (c) => {
  const [from, to] = [role(c.d, 'from_role'), role(c.d, 'to_role')]
  return {
    say: [
      plain('changed '),
      named(c.name(c.entry.resource_id), 'a user'),
      plain(from && to ? ` from ${from} to ${to}` : "'s role"),
    ],
  }
})
TEMPLATES.set('release_freeze_set', (c) => {
  const r = text(c.d, 'reason')
  return {
    say:
      c.entry.resource_type === 'project'
        ? [plain('froze releases for '), app(c)]
        : [plain('froze releases for every app')],
    meta: r ? `Reason: ${r}` : null,
  }
})
TEMPLATES.set('release_freeze_lifted', (c) => ({
  say:
    c.entry.resource_type === 'project'
      ? [plain('lifted the release freeze for '), app(c)]
      : [plain('lifted the release freeze for every app')],
}))
TEMPLATES.set('direct_macos_runner_pause_updated', (c) => ({
  say: [
    plain(
      flag(c.d, 'direct_macos_runner_paused') === true
        ? 'paused builds on this Mac'
        : 'resumed builds on this Mac',
    ),
  ],
}))
TEMPLATES.set('secret_created', secretTpl('added'))
TEMPLATES.set('secret_rotated', secretTpl('rotated'))
TEMPLATES.set('secret_deleted', secretTpl('deleted'))

function fallbackSay(action: string): Array<AuditPart> {
  const words = action.split(/[_.-]+/).filter(Boolean)
  const last = words.at(-1) ?? ''
  return [
    plain(
      words.length > 1 && /ed$/.test(last)
        ? `${last} ${label(words.slice(0, -1).join('_')).toLowerCase()}`
        : `did: ${label(action).toLowerCase()}`,
    ),
  ]
}

export function auditProblem(action: string): AuditDescription['problem'] {
  if (/blocked|not_allowed/.test(action)) return 'Blocked'
  if (/failed/.test(action)) return 'Failed'
  return null
}

export function describeAuditEntry(entry: AuditLogEntry): AuditDescription {
  const { fields, note } = parseAuditDetails(entry.details)
  const names = entry.names ?? {}
  const problem = auditProblem(entry.action)
  const template = TEMPLATES.get(entry.action)
  const described = template?.({
    d: fields,
    entry,
    name: (id) => (id ? names[id] : undefined),
  })
  return {
    actor:
      entry.actor_name ??
      entry.actor_email ??
      (entry.actor_id ? 'A removed user' : problem ? 'Someone' : 'Oore'),
    say: described?.say ?? fallbackSay(entry.action),
    meta: described?.meta ?? (template ? null : note),
    problem,
  }
}

export interface AuditRow {
  entry: AuditLogEntry
  repeats: Array<AuditLogEntry>
}

export interface AuditDay {
  date: string
  rows: Array<AuditRow>
}

export function localDay(epochSecs: number) {
  const d = new Date(epochSecs * 1000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function groupAuditEntries(
  entries: Array<AuditLogEntry>,
): Array<AuditDay> {
  const days: Array<AuditDay> = []
  for (const entry of entries) {
    const date = localDay(entry.created_at)
    let day = days.at(-1)
    if (day?.date !== date) {
      day = { date, rows: [] }
      days.push(day)
    }
    const first =
      entry.category === 'system' && !entry.actor_id
        ? day.rows.find(
            (r) => r.entry.action === entry.action && !r.entry.actor_id,
          )
        : undefined
    if (first) first.repeats.push(entry)
    else day.rows.push({ entry, repeats: [] })
  }
  return days
}

export function auditDayLabel(
  date: string,
  today = localDay(Date.now() / 1000),
) {
  const day = new Date(`${date}T00:00:00`)
  const full = day.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year:
      day.getFullYear() === Number(today.slice(0, 4)) ? undefined : 'numeric',
  })
  const yesterday = new Date(`${today}T00:00:00`)
  yesterday.setDate(yesterday.getDate() - 1)
  if (date === today) return `Today, ${full}`
  if (date === localDay(yesterday.getTime() / 1000)) return `Yesterday, ${full}`
  return full
}

export const auditSentence = (
  d: Pick<AuditDescription, 'actor' | 'say'>,
): string => `${d.actor} ${d.say.map((p) => p.text).join('')}`

export const auditTime = (epochSecs: number): string =>
  new Date(epochSecs * 1000).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  })

export function activityLine(
  activity: { actors: number; problems: number; total: number } | undefined,
  days: number,
): string | undefined {
  if (!activity || activity.total === 0) return undefined
  return [
    plural(activity.total, 'event'),
    plural(activity.actors, 'person'),
    activity.problems > 0 ? plural(activity.problems, 'problem') : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
    .concat(` in ${days} days`)
}
