// The audit log in sentences: who did what, to what, and the facts behind
// it. One template per action the daemon records.
import type { AuditLogEntry } from '@oore/client/models'
import * as v from 'valibot'
import { fileSize as formatFileSize } from './files'

/** `timed_out` as "Timed out", for values with no wording of their own. */
function formatEnumLabel(value: string): string {
  const words = value.trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
  if (!words) return ''
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase()
}

/** One piece of an audit sentence. `strong` marks a name. */
export interface AuditPart {
  strong?: boolean
  text: string
}

export interface AuditDescription {
  /** Who did it: a person, `Oore` for the server, `Someone` when unknown. */
  actor: string
  /** One short line of the facts that matter most, when there are any. */
  meta: string | null
  /** Set when the entry records something blocked or failed. */
  problem: 'Blocked' | 'Failed' | null
  /** The words after the actor: "created an install link for …". */
  say: Array<AuditPart>
}

/** One value from an entry's details, once parsed. */
export type AuditValue =
  | { kind: 'text'; text: string }
  | { kind: 'number'; number: number }
  | { kind: 'flag'; on: boolean }
  | { kind: 'list'; items: Array<string> }
  | { kind: 'other'; json: string }

type Details = ReadonlyMap<string, AuditValue>

export interface ParsedAuditDetails {
  fields: Details
  /** Details that are plain words rather than fields. */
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
    v.transform((value): AuditValue => ({
      kind: 'other',
      json: JSON.stringify(value),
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

const PROPER_WORDS = new Map([
  ['api', 'API'],
  ['github', 'GitHub'],
  ['gitlab', 'GitLab'],
  ['ios', 'iOS'],
  ['oidc', 'OIDC'],
  ['qa', 'QA'],
  ['smtp', 'SMTP'],
  ['url', 'URL'],
  ['ip', 'IP'],
  ['id', 'ID'],
])

const STORES = new Map([
  ['app_store', 'the App Store'],
  ['google_play', 'Google Play'],
])

function label(value: string) {
  return formatEnumLabel(value.replace(/[.-]+/g, '_'))
    .split(' ')
    .map((word) => PROPER_WORDS.get(word.toLowerCase()) ?? word)
    .join(' ')
}

/** A field as words: text as written, a number as digits. */
function text(d: Details, key: string): string | undefined {
  const value = d.get(key)
  if (value?.kind === 'text') return value.text.trim() || undefined
  if (value?.kind === 'number') return String(value.number)
  return undefined
}

/** A field as an amount: a number, or how many items a list holds. */
function count(d: Details, key: string): number | undefined {
  const value = d.get(key)
  if (value?.kind === 'number') return value.number
  if (value?.kind === 'list') return value.items.length
  return undefined
}

function flag(d: Details, key: string): boolean | undefined {
  const value = d.get(key)
  return value?.kind === 'flag' ? value.on : undefined
}

function items(d: Details, key: string): Array<string> | undefined {
  const value = d.get(key)
  return value?.kind === 'list' ? value.items : undefined
}

function plural(amount: number, noun: string) {
  if (amount === 1) return `1 ${noun}`
  return `${amount} ${noun === 'person' ? 'people' : `${noun}s`}`
}

function shortDate(epochSecs: number) {
  return new Date(epochSecs * 1000).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  })
}

function roleLabel(key: string | undefined) {
  return key ? (ROLES.get(key) ?? label(key)) : undefined
}

function role(d: Details, key: string) {
  return roleLabel(text(d, key))
}

/** A field that holds an enum value such as `oauth_app`, as words. */
function labelled(d: Details, key: string) {
  const value = text(d, key)
  return value ? label(value) : undefined
}

function joined(parts: Array<string | undefined | null | false>) {
  const kept = parts.filter((part): part is string => Boolean(part))
  return kept.length > 0 ? kept.join(' · ') : null
}

/**
 * Details are JSON for most actions. A few older actions write
 * `name=ci, role=developer` instead, which reads as the same fields.
 */
export function parseAuditDetails(
  details: string | null | undefined,
): ParsedAuditDetails {
  const raw = details?.trim()
  if (!raw) return { fields: new Map(), note: null }
  const fields = new Map<string, AuditValue>()
  try {
    const parsed = v.safeParse(detailsSchema, JSON.parse(raw))
    if (parsed.success) {
      for (const [key, value] of Object.entries(parsed.output)) {
        if (value) fields.set(key, value)
      }
      return { fields, note: null }
    }
  } catch {
    // Not JSON: fall through to the older formats.
  }
  const pairs = raw.split(/,\s*/).map((pair) => /^(\w+)=(.*)$/.exec(pair))
  for (const pair of pairs) {
    if (!pair) return { fields: new Map(), note: raw }
    fields.set(pair[1], { kind: 'text', text: pair[2] })
  }
  return { fields, note: null }
}

/** Everything a sentence template may need about one entry. */
interface Context {
  d: Details
  entry: AuditLogEntry
  /** The current name of a record, when the server still knows it. */
  name: (id: string | null | undefined) => string | undefined
}

const strong = (value: string): AuditPart => ({ text: value, strong: true })
const plain = (value: string): AuditPart => ({ text: value })

/** A name when there is one, otherwise plain words such as "a pipeline". */
function named(value: string | undefined, fallback: string): AuditPart {
  return value ? strong(value) : plain(fallback)
}

function build({ entry }: Context): AuditPart {
  if (entry.build_number == null) return plain('a build')
  return strong(
    [entry.project_name, entry.pipeline_name, `#${entry.build_number}`]
      .filter(Boolean)
      .join(' '),
  )
}

function pipeline({ d, entry, name }: Context): AuditPart {
  const own =
    entry.pipeline_name ?? name(entry.resource_id) ?? text(d, 'pipeline_name')
  if (!own) return plain('a pipeline')
  return strong([entry.project_name, own].filter(Boolean).join(' '))
}

function storeName(d: Context['d']) {
  return text(d, 'store') === 'app_store' ? 'App Store Connect' : 'Google Play'
}

function app({ d, entry }: Context): AuditPart {
  return named(entry.project_name ?? text(d, 'project_name'), 'an app')
}

function resource(context: Context, fallback: string, key = 'name'): AuditPart {
  const { d, entry, name } = context
  return named(name(entry.resource_id) ?? text(d, key), fallback)
}

function person(
  { name }: Context,
  id: string | null | undefined,
  fallback = 'a user',
) {
  return named(name(id), fallback)
}

function cleanupMeta(d: Details, extra: Array<string | false>) {
  const freed = count(d, 'bytes_reclaimed') ?? 0
  const facts = [...extra, freed > 0 && `${formatFileSize(freed)} freed`]
  const summary = joined(facts)
  return joined([
    flag(d, 'dry_run') === true && 'Dry run',
    summary ?? 'Nothing to delete',
  ])
}

function amount(d: Details, key: string, noun: string) {
  const total = count(d, key) ?? 0
  return total > 0 && plural(total, noun)
}

function amountWith(d: Details, key: string, noun: string, verb: string) {
  const value = amount(d, key, noun)
  return value && `${value} ${verb}`
}

function expires(d: Details) {
  const at = count(d, 'expires_at')
  return at != null && `Expires ${shortDate(at)}`
}

function percentOf(fraction: number) {
  return `${Math.round(fraction * 1000) / 10}%`
}

function percent(d: Details, key: string) {
  const value = count(d, key)
  return value == null ? undefined : percentOf(value)
}

function toPercent(d: Details, key: string) {
  const value = percent(d, key)
  return joined([value && `To ${value}`])
}

function fromTo(d: Details, from: string, to: string) {
  const before = text(d, from)
  const after = text(d, to)
  return before && after ? `${label(before)} to ${label(after)}` : null
}

interface TemplateResult {
  meta?: string | null
  say: Array<AuditPart>
}

type Template = (context: Context) => TemplateResult

const release =
  (verb: string, meta?: (d: Details) => string | null): Template =>
  (c) => ({
    say: [plain(`${verb} the release of `), build(c)],
    meta: meta ? meta(c.d) : joined([text(c.d, 'reason')]),
  })

const promotion =
  (verb: string): Template =>
  (c) => ({
    say: [
      plain(`${verb} `),
      build(c),
      plain(' to '),
      named(text(c.d, 'environment'), 'a track'),
    ],
    meta: joined([text(c.d, 'reason') ?? text(c.d, 'error')]),
  })

const onPipeline =
  (words: string, meta?: (d: Details) => string | null): Template =>
  (c) => ({ say: [plain(`${words} `), pipeline(c)], meta: meta?.(c.d) })

const onResource =
  (words: string, fallback: string, key?: string): Template =>
  (c) => ({ say: [plain(`${words} `), resource(c, fallback, key)] })

const onApp =
  (words: string): Template =>
  (c) => ({ say: [plain(`${words} `), app(c)] })

const onTrack =
  (verb: string, preposition: string): Template =>
  (c) => ({
    say: [
      plain(`${verb} the track `),
      named(text(c.d, 'key'), 'a track'),
      plain(` ${preposition} `),
      app(c),
    ],
  })

const onDevice =
  (withProduct = false): Template =>
  (c) => ({
    say: [
      plain('registered the device '),
      named(text(c.d, 'device_name'), 'a device'),
      plain(' for '),
      pipeline(c),
    ],
    meta: withProduct ? joined([text(c.d, 'product')]) : undefined,
  })

const secret =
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

const simple =
  (words: string, meta?: (d: Details) => string | null): Template =>
  (c) => ({ say: [plain(words)], meta: meta?.(c.d) })

const TEMPLATES = new Map<string, Template>(
  Object.entries({
    // Access
    trusted_proxy_login_succeeded: simple('signed in', (d) =>
      joined(['Through the proxy', text(d, 'peer_ip')]),
    ),
    trusted_proxy_login_blocked_untrusted_peer: simple(
      'tried to sign in from an address that is not a trusted proxy',
      (d) => joined([text(d, 'peer_ip')]),
    ),
    local_recovery_login_succeeded: simple('signed in with a recovery link'),
    local_recovery_login_failed: simple(
      'failed to sign in with a recovery link',
      (d) => joined([labelled(d, 'reason')]),
    ),
    local_recovery_capability_minted: simple('created a recovery sign-in link'),
    mcp_oauth_approved: (c) => ({
      say: [plain('connected '), named(text(c.d, 'client_name'), 'an app')],
      meta: joined([text(c.d, 'redirect_host'), text(c.d, 'abilities')]),
    }),
    mcp_oauth_denied: (c) => ({
      say: [
        plain('refused to connect '),
        named(text(c.d, 'client_name'), 'an app'),
      ],
      meta: joined([text(c.d, 'ip')]),
    }),
    mcp_oauth_code_reused: (c) => ({
      say: [
        plain('revoked the token of '),
        named(text(c.d, 'client_name'), 'an app'),
        plain(' after its sign-in code was used twice'),
      ],
      meta: joined([text(c.d, 'ip')]),
    }),
    device_login_approved: (c) => ({
      say: [plain('signed in '), named(text(c.d, 'client_name'), 'a device')],
      meta: joined([text(c.d, 'ip'), text(c.d, 'abilities')]),
    }),
    device_login_denied: (c) => ({
      say: [
        plain('denied sign-in for '),
        named(text(c.d, 'client_name'), 'a device'),
      ],
      meta: joined([text(c.d, 'ip')]),
    }),
    local_recovery_capability_mint_failed: simple(
      'could not create a recovery sign-in link',
      (d) => joined([labelled(d, 'reason')]),
    ),
    local_operator_request_failed: simple(
      'refused a command from the local operator',
      (d) => joined([labelled(d, 'reason')]),
    ),
    owner_created: simple('became the owner of this instance'),
    owner_created_auto_local: simple('became the owner of this instance'),
    owner_backfilled: simple('became the owner of this instance'),
    user_invited: (c) => {
      const assigned = role(c.d, 'role')
      return {
        say: [
          plain('invited '),
          named(text(c.d, 'email') ?? c.name(c.entry.resource_id), 'a user'),
          ...(assigned ? [plain(` as ${assigned}`)] : []),
        ],
      }
    },
    user_activated: simple('accepted their invitation'),
    role_changed: (c) => {
      const from = role(c.d, 'from_role')
      const to = role(c.d, 'to_role')
      return {
        say: [
          plain('changed '),
          person(c, c.entry.resource_id),
          plain(from && to ? ` from ${from} to ${to}` : "'s role"),
        ],
      }
    },
    user_disabled: (c) => ({
      say: [plain('disabled '), person(c, c.entry.resource_id)],
      meta: joined([
        amountWith(c.d, 'revoked_sessions', 'session', 'ended'),
        amountWith(c.d, 'revoked_api_tokens', 'API token', 'revoked'),
      ]),
    }),
    service_account_created: (c) => {
      const assigned = role(c.d, 'role')
      return {
        say: [
          plain('created the service account '),
          person(c, c.entry.resource_id),
        ],
        meta: assigned && `${assigned} role`,
      }
    },
    user_enabled: (c) => ({
      say: [plain('enabled '), person(c, c.entry.resource_id), plain(' again')],
    }),
    api_token_created: (c) => {
      const assigned = role(c.d, 'role')
      const prefix = text(c.d, 'prefix')
      const account = text(c.d, 'service_account')
      const via = text(c.d, 'via')
      return {
        say: [plain('created the API token '), resource(c, 'a token')],
        meta: joined([
          assigned && `${assigned} role`,
          prefix && `Starts with ${prefix}`,
          account && `For ${c.name(account) ?? 'a service account'}`,
          via && `Through ${via}`,
        ]),
      }
    },
    api_token_revoked: onResource('revoked the API token', 'a token'),
    project_member_added: (c) => {
      const assigned = role(c.d, 'role')
      return {
        say: [
          plain('added '),
          person(c, text(c.d, 'added_user_id')),
          plain(' to '),
          app(c),
          ...(assigned ? [plain(` as ${assigned}`)] : []),
        ],
      }
    },
    project_member_role_updated: (c) => ({
      say: [
        plain('made '),
        person(c, text(c.d, 'target_user_id')),
        plain(` ${role(c.d, 'new_role') ?? 'a new role'} in `),
        app(c),
      ],
    }),
    project_member_removed: (c) => ({
      say: [
        plain('removed '),
        person(c, text(c.d, 'removed_user_id')),
        plain(' from '),
        app(c),
      ],
    }),
    project_store_connected: (c) => ({
      say: [plain(`connected ${storeName(c.d)} to `), app(c)],
    }),
    project_store_disconnected: (c) => ({
      say: [plain(`disconnected ${storeName(c.d)} from `), app(c)],
    }),
    project_store_tested: (c) => {
      const ok = flag(c.d, 'ok')
      return {
        say: [plain(`tested the ${storeName(c.d)} connection of `), app(c)],
        meta: ok === true ? 'Passed' : ok === false ? 'Failed' : undefined,
      }
    },

    // Builds and releases
    build_created: (c) => ({ say: [plain('started '), build(c)] }),
    build_rerun: (c) => ({ say: [plain('reran a build as '), build(c)] }),
    build_step_retry: (c) => ({
      say: [plain('retried failed steps as '), build(c)],
      meta: items(c.d, 'retry_steps')?.join(', ') ?? null,
    }),
    build_canceled: (c) => {
      const status = text(c.d, 'from_status')
      return {
        say: [plain('canceled '), build(c)],
        meta: status ? `Was ${status}` : null,
      }
    },
    build_approval_requested: (c) => ({
      say: [plain('asked for approval to run '), build(c)],
    }),
    build_approved: (c) => ({
      say: [plain('approved '), build(c)],
      meta: joined([text(c.d, 'reason')]),
    }),
    build_rejected: (c) => ({
      say: [plain('rejected '), build(c)],
      meta: joined([text(c.d, 'reason')]),
    }),
    build_sent_to_testers: (c) => ({
      say: [plain('sent '), build(c), plain(' to testers')],
      meta: joined([
        c.name(text(c.d, 'group_id')),
        amount(c.d, 'recipients', 'person'),
      ]),
    }),
    build_kept: (c) => ({
      say: [plain('kept '), build(c), plain(' from cleanup')],
    }),
    build_unkept: (c) => ({ say: [plain('stopped keeping '), build(c)] }),
    store_upload_completed: (c) => ({
      say: [plain('uploaded '), build(c), plain(' to the store')],
    }),
    store_upload_record_failed: (c) => ({
      say: [
        plain('uploaded '),
        build(c),
        plain(' but could not record the release'),
      ],
      meta: joined([text(c.d, 'error')]),
    }),
    artifact_install_link_generated: (c) => ({
      say: [plain('created an install link for '), build(c)],
      meta: joined([labelled(c.d, 'platform'), expires(c.d)]),
    }),
    scoped_download_token_created: (c) => ({
      say: [plain('created a download link for '), build(c)],
      meta: joined([
        flag(c.d, 'single_use') === true && 'Works once',
        expires(c.d),
      ]),
    }),
    scoped_download_token_revoked: (c) => ({
      say: [plain('revoked a download link for '), build(c)],
    }),
    artifact_download_link_generated: (c) => ({
      say: [plain('created a download link for '), build(c)],
      meta: joined([c.name(text(c.d, 'artifact_id'))]),
    }),
    latest_install_link_created: onPipeline(
      'created a latest-build install link for',
      (d) => joined([labelled(d, 'platform'), text(d, 'branch')]),
    ),
    latest_install_link_deleted: onPipeline(
      'deleted a latest-build install link for',
    ),
    ios_device_self_registered: onDevice(true),
    pipeline_ios_device_registered: onDevice(),
    release_created: (c) => {
      const track = labelled(c.d, 'track')
      return {
        say: [
          plain('released '),
          build(c),
          plain(` to ${STORES.get(text(c.d, 'store') ?? '') ?? 'the store'}`),
        ],
        meta: joined([
          track && `${track} track`,
          percent(c.d, 'rollout_fraction'),
        ]),
      }
    },
    release_approved: release('approved'),
    release_raised: release('raised', (d) => toPercent(d, 'to_fraction')),
    release_advanced: release('advanced', (d) => toPercent(d, 'to_fraction')),
    release_paused: release('paused'),
    release_resumed: release('resumed'),
    release_halted: release('halted'),
    release_completed: release('completed'),
    release_retried: release('rechecked'),
    release_released_now: release('published'),
    release_resubmitted: release('resubmitted'),
    release_pulled_from_review: release('pulled from review'),
    release_marked_sent_for_review: release('marked as sent for review'),
    release_marked_rejected: release('marked as rejected'),
    release_synced_from_store: release('synced from the store', (d) =>
      fromTo(d, 'from_state', 'to_state'),
    ),
    release_schedule_attached: release('scheduled the rollout for'),
    release_schedule_detached: release('stopped the scheduled rollout for'),
    release_freeze_set: (c) => {
      const reason = text(c.d, 'reason')
      return {
        say:
          c.entry.resource_type === 'project'
            ? [plain('froze releases for '), app(c)]
            : [plain('froze releases for every app')],
        meta: reason ? `Reason: ${reason}` : null,
      }
    },
    release_freeze_lifted: (c) => ({
      say:
        c.entry.resource_type === 'project'
          ? [plain('lifted the release freeze for '), app(c)]
          : [plain('lifted the release freeze for every app')],
    }),
    release_notes_updated: (c) => {
      const version = text(c.d, 'version_name')
      return {
        say: [plain('updated the release notes of '), app(c)],
        meta: version ? `Version ${version}` : null,
      }
    },
    promotion_requested: promotion('asked to promote'),
    promotion_approved: promotion('approved promoting'),
    promotion_rejected: promotion('rejected promoting'),
    promotion_completed: promotion('promoted'),
    promotion_failed: promotion('could not promote'),

    // Settings
    project_created: onApp('created the app'),
    project_updated: onApp('updated the app'),
    project_deleted: simple('deleted an app'),
    pipeline_created: (c) => {
      const configPath = text(c.d, 'config_path')
      return {
        say: [plain('created the pipeline '), pipeline(c)],
        meta: configPath ? `From ${configPath}` : null,
      }
    },
    pipeline_updated: onPipeline('updated the pipeline'),
    pipeline_deleted: (c) => ({
      say: [plain('deleted a pipeline')],
      meta: joined([
        amountWith(c.d, 'artifacts_deleted', 'artifact', 'deleted'),
      ]),
    }),
    pipeline_app_store_publish_updated: onPipeline(
      'updated App Store publishing for',
      (d) => joined([flag(d, 'enabled') === false && 'Turned off']),
    ),
    pipeline_google_play_publish_updated: onPipeline(
      'updated Google Play publishing for',
      (d) => {
        const track = labelled(d, 'track')
        return joined([
          flag(d, 'enabled') === false && 'Turned off',
          track && `${track} track`,
        ])
      },
    ),
    pipeline_google_play_credentials_tested: onPipeline(
      'tested the Google Play credentials of',
      (d) => {
        const ok = flag(d, 'ok')
        return ok === true ? 'Passed' : ok === false ? 'Did not pass' : null
      },
    ),
    pipeline_android_signing_updated: onPipeline('updated Android signing for'),
    pipeline_ios_signing_updated: onPipeline('updated iOS signing for'),
    pipeline_ios_signing_sync: onPipeline('synced iOS signing for', (d) =>
      joined([amountWith(d, 'updated_profiles', 'profile', 'updated')]),
    ),
    environment_created: onTrack('created', 'in'),
    environment_updated: onTrack('updated', 'in'),
    environment_deleted: onTrack('deleted', 'from'),
    secret_created: secret('added'),
    secret_rotated: secret('rotated'),
    secret_deleted: secret('deleted'),
    app_store_connect_key_created: onResource(
      'added the App Store Connect key',
      'a key',
    ),
    app_store_connect_key_updated: onResource(
      'updated the App Store Connect key',
      'a key',
    ),
    app_store_connect_key_deleted: onResource(
      'deleted the App Store Connect key',
      'a key',
    ),
    integration_created: (c) => ({
      say: [
        plain('connected the source '),
        resource(c, 'a source', 'display_name'),
      ],
      meta: joined([labelled(c.d, 'provider')]),
    }),
    integration_deleted: onResource(
      'removed the source',
      'a source',
      'display_name',
    ),
    integration_credential_replaced: onResource(
      'replaced the credential of the source',
      'a source',
    ),
    gitlab_repository_webhook_secret_rotated: (c) => ({
      say: [
        plain('rotated the webhook secret of '),
        named(text(c.d, 'repository_full_name'), 'a repository'),
      ],
    }),
    runner_registered: onResource(
      'added the runner',
      'a runner',
      'runner_name',
    ),
    runner_renamed: (c) => ({
      say: [
        plain('renamed the runner '),
        named(text(c.d, 'previous_name'), 'a runner'),
        plain(' to '),
        named(
          text(c.d, 'new_name') ?? c.name(c.entry.resource_id),
          'a new name',
        ),
      ],
    }),
    runner_labels_updated: (c) => {
      const labels = items(c.d, 'new_labels')
      return {
        say: [
          plain('changed the labels of the runner '),
          resource(c, 'a runner'),
        ],
        meta: joined([labels && (labels.join(', ') || 'No labels')]),
      }
    },
    runner_concurrency_updated: (c) => ({
      say: [
        plain('changed how many builds the runner '),
        resource(c, 'a runner'),
        plain(' runs at once'),
      ],
      meta: fromTo(
        c.d,
        'previous_max_concurrent_builds',
        'new_max_concurrent_builds',
      ),
    }),
    runner_cache_purge_requested: onResource(
      'asked for the caches to be cleared on the runner',
      'a runner',
    ),
    notification_channel_created: onResource(
      'added the notification channel',
      'a channel',
    ),
    notification_channel_updated: onResource(
      'updated the notification channel',
      'a channel',
    ),
    notification_channel_deleted: onResource(
      'deleted the notification channel',
      'a channel',
    ),
    tester_group_created: onResource('created the tester group', 'a group'),
    tester_group_updated: onResource('updated the tester group', 'a group'),
    tester_group_deleted: onResource('deleted the tester group', 'a group'),
    update_retention_policy: simple('updated the cleanup policy', (d) => {
      const maxAge = count(d, 'max_age_days')
      return joined([
        flag(d, 'enabled') === false && 'Turned off',
        maxAge != null && `Keep ${plural(maxAge, 'day')}`,
      ])
    }),
    update_project_retention: onApp('set cleanup rules for'),
    delete_project_retention: onApp('removed the cleanup rules of'),
    artifact_storage_updated: simple(
      'changed where artifacts are stored',
      (d) => joined([labelled(d, 'provider')]),
    ),
    external_access_trusted_proxy_settings_updated: simple(
      'updated the trusted proxy settings',
    ),
    external_access_network_settings_updated: simple(
      'updated the external access addresses',
      (d) => joined([text(d, 'public_url')]),
    ),
    external_access_preflight_checked: simple(
      'checked that external access is ready',
      (d) =>
        flag(d, 'ready') === true
          ? 'All checks passed'
          : amountWith(d, 'failed_checks', 'check', 'did not pass') || null,
    ),
    external_access_oidc_configured: simple('set up single sign-on', (d) =>
      joined([text(d, 'issuer_url')]),
    ),
    external_access_enable_blocked: simple(
      'tried to turn on external access',
      (d) => amountWith(d, 'failed_checks', 'check', 'did not pass') || null,
    ),
    external_access_enabled: simple('turned on external access'),
    instance_preferences_updated: simple('updated the instance preferences'),
    direct_macos_runner_pause_updated: (c) => ({
      say: [
        flag(c.d, 'direct_macos_runner_paused') === true
          ? plain('paused builds on this Mac')
          : plain('resumed builds on this Mac'),
      ],
    }),
    runtime_mode_changed: simple('changed the runtime mode', (d) =>
      fromTo(d, 'from_mode', 'to_mode'),
    ),
    remote_auth_mode_changed: simple('changed how people sign in', (d) =>
      fromTo(d, 'from_remote_auth_mode', 'to_remote_auth_mode'),
    ),
    runtime_update_started: simple('started an update of Oore'),

    // Housekeeping
    retention_cleanup_completed: simple('cleaned up old builds', (d) =>
      cleanupMeta(d, [
        amountWith(d, 'builds_expired', 'build', 'expired'),
        amountWith(d, 'artifacts_deleted', 'artifact', 'deleted'),
      ]),
    ),
    artifact_expiry_cleanup_completed: simple(
      'cleaned up expired artifacts',
      (d) =>
        cleanupMeta(d, [
          amountWith(d, 'artifacts_deleted', 'artifact', 'deleted'),
          amountWith(d, 'tokens_deleted', 'install link', 'deleted'),
        ]),
    ),
  }),
)

/** Actions without a template still read as a sentence: "paused release". */
function fallbackSay(action: string): Array<AuditPart> {
  const words = action.split(/[_.-]+/).filter(Boolean)
  const last = words.at(-1) ?? ''
  if (words.length > 1 && /ed$/.test(last)) {
    const rest = label(words.slice(0, -1).join('_')).toLowerCase()
    return [plain(`${last} ${rest}`)]
  }
  return [plain(`did: ${label(action).toLowerCase()}`)]
}

export function auditProblem(action: string): AuditDescription['problem'] {
  if (/blocked|not_allowed/.test(action)) return 'Blocked'
  if (/failed/.test(action)) return 'Failed'
  return null
}

export function describeAuditEntry(entry: AuditLogEntry): AuditDescription {
  const { fields, note } = parseAuditDetails(entry.details)
  const names = entry.names ?? {}
  const context: Context = {
    d: fields,
    entry,
    name: (id) => (id ? names[id] : undefined),
  }
  const problem = auditProblem(entry.action)
  const actor = entry.actor_name ?? entry.actor_email
  const template = TEMPLATES.get(entry.action)
  const described = template?.(context)
  return {
    actor:
      actor ??
      (entry.actor_id ? 'A removed user' : problem ? 'Someone' : 'Oore'),
    say: described?.say ?? fallbackSay(entry.action),
    meta: described?.meta ?? (template ? null : note),
    problem,
  }
}

export interface AuditRow {
  entry: AuditLogEntry
  /** Later runs of the same housekeeping on the same day, newest first. */
  repeats: Array<AuditLogEntry>
}

export interface AuditDay {
  /** Local calendar day, `yyyy-MM-dd`. */
  date: string
  rows: Array<AuditRow>
}

export function localDay(epochSecs: number) {
  const date = new Date(epochSecs * 1000)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * Entries in the order given, split by local day. Housekeeping the server
 * repeats through a day folds into its first row, so three cleanups read as
 * one line with a count.
 */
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
            (row) => row.entry.action === entry.action && !row.entry.actor_id,
          )
        : undefined
    if (first) first.repeats.push(entry)
    else day.rows.push({ entry, repeats: [] })
  }
  return days
}

/** "Today", "Yesterday", then the weekday and date. */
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

/** The whole sentence as plain words: "Alex Chen created FlutterShop". */
export function auditSentence(
  description: Pick<AuditDescription, 'actor' | 'say'>,
): string {
  return `${description.actor} ${description.say.map((part) => part.text).join('')}`
}

/** "14:32" on the day the entry belongs to. */
export function auditTime(epochSecs: number): string {
  return new Date(epochSecs * 1000).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** "214 events · 6 people · 3 problems in 30 days". */
export function activityLine(
  activity: { actors: number; problems: number; total: number } | undefined,
  days: number,
): string | undefined {
  if (!activity || activity.total === 0) return undefined
  const count = (many: number, one: string, more: string) =>
    `${many} ${many === 1 ? one : more}`
  return [
    count(activity.total, 'event', 'events'),
    count(activity.actors, 'person', 'people'),
    activity.problems > 0
      ? count(activity.problems, 'problem', 'problems')
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
    .concat(` in ${days} days`)
}
