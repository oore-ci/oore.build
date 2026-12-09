import { setupHandlers } from './setup'
import {
  authGuardHandlers,
  authHandlers,
  demoReadOnlyGuardHandlers,
} from './auth'
import { userHandlers } from './users'
import { projectHandlers } from './projects'
import { pipelineHandlers } from './pipelines'
import { buildHandlers } from './builds'
import { releaseHandlers } from './releases'
import { environmentHandlers } from './environments'
import { artifactHandlers } from './artifacts'
import { integrationHandlers } from './integrations'
import { runnerHandlers } from './runners'
import { settingsHandlers } from './settings'
import { notificationHandlers } from './notifications'
import { retentionHandlers } from './retention'
import { auditLogHandlers } from './audit-logs'
import { apiTokenHandlers } from './api-tokens'
import { deviceLoginHandlers } from './device-login'
import { approvalRequestHandlers } from './approval-requests'
import { mcpOAuthHandlers } from './mcp-oauth'
import { secretHandlersList } from './secrets'
import { storeCredentialHandlers } from './store-credentials'
import { storeHandlers } from './stores'
import { signingHandlers } from './signing'
import { personalHandlers } from './personal'
import { releaseFreezeHandlers } from './release-freezes'
import { testerHandlers } from './testers'
import { releaseNotesHandlers } from './release-notes'
import { aiHandlers } from './ai'

export const allHandlers = [
  ...demoReadOnlyGuardHandlers,
  ...authGuardHandlers,
  ...setupHandlers,
  ...authHandlers,
  ...userHandlers,
  ...projectHandlers,
  ...pipelineHandlers,
  // Before builds: /v1/builds/trends would match /v1/builds/{build_id}.
  ...releaseFreezeHandlers,
  ...buildHandlers,
  ...releaseHandlers,
  ...environmentHandlers,
  ...artifactHandlers,
  ...integrationHandlers,
  ...runnerHandlers,
  ...settingsHandlers,
  ...notificationHandlers,
  ...retentionHandlers,
  ...auditLogHandlers,
  ...apiTokenHandlers,
  ...deviceLoginHandlers,
  ...approvalRequestHandlers,
  ...mcpOAuthHandlers,
  ...secretHandlersList,
  ...storeCredentialHandlers,
  ...storeHandlers,
  ...signingHandlers,
  ...personalHandlers,
  ...testerHandlers,
  ...releaseNotesHandlers,
  ...aiHandlers,
]
