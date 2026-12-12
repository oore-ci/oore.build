import { INTEGRATION_IDS, USER_IDS, ago } from '../seed'
import type {
  Integration,
  IntegrationInstallation,
  IntegrationRepository,
} from '@oore/client/models'

const D = 86400
const GH_AVATAR = 'https://avatars.githubusercontent.com/u/9919?v=4'
const GL_AVATAR =
  'https://gitlab.com/uploads/-/system/group/avatar/6543/gitlab-logo-500.png'

const makeRepos = (
  installation_id: string,
  avatar_url: string,
  rows: Array<
    readonly [string, string, string, string, boolean, number, number]
  >,
): Array<IntegrationRepository> =>
  rows.map(
    ([
      id,
      external_id,
      full_name,
      default_branch,
      is_private,
      created,
      updated,
    ]) => ({
      id,
      installation_id,
      external_id,
      full_name,
      default_branch,
      is_private,
      avatar_url,
      created_at: ago(D * created),
      updated_at: ago(D * updated),
    }),
  )

export const demoIntegrations: Array<Integration> = [
  {
    id: INTEGRATION_IDS.github,
    provider: 'github',
    host_url: 'https://github.com',
    auth_mode: 'github_app',
    status: 'active',
    display_name: 'oore-ci',
    app_id: '12345',
    app_slug: 'oore-ci',
    created_by: USER_IDS.owner,
    created_at: ago(D * 60),
    updated_at: ago(D),
  },
  {
    id: INTEGRATION_IDS.gitlab,
    provider: 'gitlab',
    host_url: 'https://gitlab.com',
    auth_mode: 'personal_token',
    status: 'active',
    display_name: 'GitLab CI',
    created_by: USER_IDS.admin,
    created_at: ago(D * 30),
    updated_at: ago(D * 5),
  },
]

export const demoInstallations = {
  [INTEGRATION_IDS.github]: [
    {
      id: 'install-001',
      integration_id: INTEGRATION_IDS.github,
      external_id: '98765',
      account_name: 'acme-corp',
      account_type: 'Organization',
      created_at: ago(D * 58),
    },
  ],
  [INTEGRATION_IDS.gitlab]: [],
} satisfies Record<string, Array<IntegrationInstallation>>

export const demoRepositories = {
  [INTEGRATION_IDS.github]: makeRepos('install-001', GH_AVATAR, [
    ['repo-001', '111', 'acme-corp/flutter-shop', 'main', true, 58, 1],
    ['repo-002', '222', 'acme-corp/internal-admin', 'develop', true, 45, 2],
    ['repo-003-gh', '333', 'acme-corp/design-system', 'main', false, 30, 10],
  ]),
  [INTEGRATION_IDS.gitlab]: makeRepos('', GL_AVATAR, [
    ['repo-003', '444', 'acme-corp/native-payments', 'main', true, 25, 3],
  ]),
} satisfies Record<string, Array<IntegrationRepository>>
