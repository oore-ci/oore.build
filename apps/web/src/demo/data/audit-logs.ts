import {
  BUILD_IDS,
  INTEGRATION_IDS,
  NOTIFICATION_CHANNEL_IDS,
  PIPELINE_IDS,
  PROJECT_IDS,
  RUNNER_IDS,
  USER_IDS,
  ago,
} from '../seed'
import type { AuditLogEntry } from '@oore/client/models'

const M = 60
const H = 60 * M
const D = 24 * H

const EMAILS = new Map<string, string>([
  [USER_IDS.owner, 'demo+owner@oore.build'],
  [USER_IDS.admin, 'demo+admin@oore.build'],
  [USER_IDS.developer, 'demo+developer@oore.build'],
  [USER_IDS.qaViewer, 'demo+qa@oore.build'],
])
const TOKENS = new Map<string, string>([
  ['token-demo-svc-001', 'GitHub Actions'],
  ['token-demo-002', 'Release automation'],
  ['token-demo-003', 'Local CLI'],
])

const { owner, admin, developer, qaViewer, deployBot, invited } = USER_IDS
const EO = EMAILS.get(owner)
const EA = EMAILS.get(admin)
const ED = EMAILS.get(developer)
const EQ = EMAILS.get(qaViewer)
const B = BUILD_IDS
const P = PROJECT_IDS
const PL = PIPELINE_IDS
const I = INTEGRATION_IDS
const R = RUNNER_IDS

const login = (t: number, u: string, e: string | undefined, ip = '10.4.2.18') =>
  `${t}|${u}|trusted_proxy_login_succeeded|auth|${u}|{"email":"${e}","peer_ip":"${ip}"}`
const clean = (t: number, del = 0, tok = 0) =>
  `${t}||artifact_expiry_cleanup_completed|artifact||{"artifacts_deleted":${del},"bytes_reclaimed":${del * 48_500_000},"tokens_deleted":${tok},"ran_at":${ago(t)}}`
const run = (
  t: number,
  u: string,
  b: string,
  p: string,
  pl: string,
  n: number,
  tok = '',
) =>
  `${t}|${u}|build_created|build|${b}|${JSON.stringify({ project_id: p, pipeline_id: pl, build_number: n, trigger_type: 'manual', created_by: EMAILS.get(u) })}|${tok}`

// secondsAgo|actorId|action|resourceType|resourceId|detailsOrNote|tokenId
const ROWS = `
${4 * M}|${owner}|external_access_preflight_checked|instance_settings|external_access|{"failed_checks":[],"ready":true}
${login(9 * M, owner, EO)}
${run(26 * M, deployBot, B.running1, P.flutterShop, PL.shopAndroid, 142, 'token-demo-svc-001')}
${4 * D + 2 * H}|${admin}|api_token_created|api_token|token-demo-svc-001|{"name":"GitHub Actions","role":"developer","prefix":"oore_gha7c02f","service_account":"${deployBot}"}
${4 * D + 3 * H}|${admin}|service_account_created|user|${deployBot}|{"name":"deploy-bot","role":"developer"}
${run(22 * M, developer, B.running2, P.nativePayments, PL.paymentsAll, 47, 'token-demo-003')}
${48 * M}|${admin}|artifact_install_link_generated|artifact_download_token|tok-demo-install-482|{"artifact_id":"art-002","platform":"android","token_prefix":"bbd83621","expires_at":${ago(-7 * D)}}
${login(52 * M, admin, EA)}
${clean(70 * M, 0, 1)}
${95 * M}|${owner}|role_changed|user|${qaViewer}|{"from_role":"qa_viewer","to_role":"developer","changed_by":"${EO}"}
${2 * H}|${admin}|build_sent_to_testers|build|${B.succeeded1}|{"group_id":"grp-demo-qa","recipients":12}|token-demo-002
${2.5 * H}||trusted_proxy_login_blocked_untrusted_peer|auth||{"peer_ip":"203.0.113.44"}
${3 * H}|${owner}|api_token_created|api_token|tok-demo-ci-deploy|name=ci-deploy, role=developer, prefix=oore_7f3a91c2, abilities=read build
${clean(5 * H)}
${6 * H}|${developer}|build_canceled|build|${B.canceled1}|{"canceled_by":"${ED}","from_status":"running"}
${7 * H}|${owner}|release_freeze_set|project|${P.nativePayments}|{"reason":"Payment gateway migration"}
${clean(9 * H)}
${10 * H}||store_upload_completed|build|${B.succeeded7}|{"build_id":"${B.succeeded7}","pipeline_id":"${PL.shopAndroid}","runner_id":"${R.macStudio}","release_id":"rel-demo-play-internal","result":{"track":"internal","version_code":145}}
${11 * H}|${admin}|pipeline_app_store_publish_updated|pipeline|${PL.shopIos}|{"pipeline_id":"${PL.shopIos}","enabled":true,"destination":"testflight","submit_for_review":false,"phased_release":true,"testflight_groups":["Internal","QA"]}
${login(12 * H, developer, ED, '10.4.2.31')}
${clean(13 * H, 2)}
${D + H}|${owner}|user_invited|user|${invited}|{"email":"sam@example.com","role":"developer","invited_by":"${EO}"}
${D + 2 * H}|${owner}|project_member_added|project|${P.nativePayments}|{"added_user_id":"${developer}","role":"developer","added_by":"${EO}"}
${D + 3 * H}|${admin}|build_approved|build|${B.succeeded8}|{"project_id":"${P.flutterShop}","decided_by":"${EA}","reason":"Release notes reviewed"}
${D + 3.2 * H}|${developer}|build_approval_requested|build|${B.succeeded8}|{"build_id":"${B.succeeded8}"}
${D + 4 * H}|${admin}|secret_rotated|pipeline|${PL.shopAndroid}|{"name":"PLAY_SERVICE_ACCOUNT","scope":"pipeline","actor":"${EA}"}
${clean(D + 5 * H)}
${D + 6 * H}||retention_cleanup_completed|retention_policy|global|{"builds_expired":3,"artifacts_deleted":7,"bytes_reclaimed":412300000,"dry_run":false,"ran_at":${ago(D + 6 * H)}}
${D + 7 * H}|${admin}|runner_renamed|runner|${R.macStudio}|{"previous_name":"mac-studio-01","new_name":"mac-studio-m2-ultra","updated_by":"${EA}"}
${login(D + 8 * H, qaViewer, EQ, '10.4.2.57')}
${2 * D + 2 * H}|${owner}|pipeline_ios_signing_updated|pipeline|${PL.shopIos}|{"pipeline_id":"${PL.shopIos}","enabled":true,"mode":"automatic","export_method":"app-store","bundle_ids":["build.oore.fluttershop"],"updated_by":"${EO}"}
${run(2 * D + 3 * H, developer, B.failed1, P.nativePayments, PL.paymentsAll, 46)}
${2 * D + 5 * H}|${admin}|notification_channel_created|notification_channel|${NOTIFICATION_CHANNEL_IDS.slack}|type=slack, name=Releases
${3 * D + H}|${owner}|update_retention_policy|retention_policy|global|{"enabled":true,"max_age_days":30,"max_builds_per_project":50,"cleanup_target":"artifacts","dry_run":false}
${3 * D + 4 * H}|${admin}|pipeline_created|pipeline|${PL.adminAndroid}|{"project_id":"${P.internalAdmin}","pipeline_name":"Debug Build","created_by":"${EA}"}
${3 * D + 5 * H}|${owner}|external_access_enable_blocked|instance_settings|external_access|{"failed_checks":["public_url"],"ready":false,"remote_auth_mode":"oidc"}
${4 * D + 2 * H}|${admin}|project_created|project|${P.nativePayments}|{"project_name":"NativePayments","created_by":"${EA}"}
${login(4 * D + 3 * H, admin, EA)}
${5 * D + 2 * H}|${owner}|external_access_oidc_configured|instance_settings|external_access|{"issuer_url":"https://accounts.google.com","has_client_secret":true}
${5 * D + 6 * H}|${owner}|artifact_storage_updated|instance_settings|artifact_storage|{"provider":"s3"}
${6 * D + 3 * H}|${owner}|integration_created|integration|${I.gitlab}|{"provider":"gitlab","auth_mode":"oauth_app","host_url":"https://gitlab.com","display_name":"GitLab","created_by":"${EO}"}
${8 * D + 2 * H}|${owner}|integration_created|integration|${I.github}|{"provider":"github","app_id":"482910","display_name":"GitHub","created_by":"${EO}"}
${8 * D + 4 * H}|${owner}|runner_registered|runner|${R.macMini}|{"runner_id":"${R.macMini}","runner_name":"mac-mini-m2","registered_by":"${EO}"}
${10 * D + 3 * H}|${owner}|project_created|project|${P.flutterShop}|{"project_name":"FlutterShop","created_by":"${EO}"}
${12 * D + 2 * H}|${owner}|owner_created|user|${owner}|
`
  .trim()
  .split('\n')

export const demoAuditLogs: Array<AuditLogEntry> = ROWS.map((line, index) => {
  const [sec, actor, action, resourceType, resourceId, details, token] =
    line.split('|')
  return {
    id: ROWS.length - index,
    actor_id: actor || null,
    actor_email: actor ? (EMAILS.get(actor) ?? null) : null,
    token_id: token || null,
    token_name: token ? (TOKENS.get(token) ?? null) : null,
    action,
    resource_type: resourceType,
    resource_id: resourceId || null,
    details: details || null,
    created_at: ago(Number(sec)),
  }
})
