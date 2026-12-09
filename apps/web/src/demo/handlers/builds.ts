import { demoApi } from './api'
import { HttpResponse, delay } from 'msw'
import * as z from 'zod'
import { ago } from '../seed'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { requireDemoProjectPermission } from '../authorization'
import { demoState } from '../state'
import { demoRetention } from './testers'
import { demoNotesForBuild } from './release-notes'
import { demoBuildWorkflow, demoSigningError } from '../pipeline-workflows'
import { demoBuildInsights } from '../data/build-insights'
import { demoBuildAnalyses } from '../data/build-analyses'
import { demoSizeBaselines } from '../data/build-sizes'
import type {
  ArtifactSizeComparison,
  BuildFeedback,
  BuildReleaseOutcome,
  BuildSizeReport,
  CreateBuildFeedbackRequest,
  CreateBuildRequest,
  ReleaseState,
} from '@oore/client/models'

const approvalDecisionSchema = z.object({ reason: z.string().nullish() })

const createBuildRequestSchema = z.toZod<CreateBuildRequest>()(
  z.object({
    pipeline_id: z.string(),
    branch: z.string().nullish(),
    commit_sha: z.string().nullish(),
    changelog: z.string().nullish(),
    store_notes: z.string().nullish(),
    platforms: z.array(z.enum(['android', 'ios', 'macos'])).nullish(),
    trigger_ref: z.string().nullish(),
    workflow: z.string().nullish(),
    rehearsal: z.boolean().nullish(),
  }),
)
const DEMO_TRIGGER_TYPES = new Set(['manual', 'api', 'schedule'])
const DEMO_TRIGGER_EVENTS = new Set(['push', 'pull_request', 'tag_push'])
const artifactQuerySchema = z.object({ build_ids: z.array(z.string()) })
const createBuildFeedbackSchema = z.toZod<CreateBuildFeedbackRequest>()(
  z.object({
    message: z.string(),
    device: z.string().nullish(),
    os_version: z.string().nullish(),
    app_version: z.string().nullish(),
    artifact_id: z.string().nullish(),
    screenshot_base64: z.string().nullish(),
  }),
)

function base64Bytes(value: string) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0))
}

function sniffImage(bytes: Uint8Array) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp'
  return null
}

/** A phone-shaped placeholder for seeded feedback screenshots. */
async function drawDemoScreenshot() {
  if (!('OffscreenCanvas' in globalThis)) return null
  const canvas = new OffscreenCanvas(360, 720)
  const context = canvas.getContext('2d')
  if (!context) return null
  context.fillStyle = '#f5f5f4'
  context.fillRect(0, 0, 360, 720)
  context.fillStyle = '#ffffff'
  context.fillRect(16, 72, 328, 420)
  context.fillStyle = '#d6d3d1'
  for (const y of [104, 168, 232, 296]) context.fillRect(32, y, 296, 40)
  context.fillStyle = '#1c1917'
  context.font = '600 22px sans-serif'
  context.fillText('Cart', 24, 48)
  context.font = '500 18px sans-serif'
  context.fillText('Total  $42.30', 32, 600)
  context.fillStyle = '#f59e0b'
  context.fillRect(150, 584, 190, 56)
  context.fillStyle = '#1c1917'
  context.fillText('Pay now', 210, 618)
  return canvas.convertToBlob({ type: 'image/png' })
}

/** What the daemon reports: the build's release that most needs a person. */
const RELEASE_OUTCOME_BY_STATE = {
  uploading: 'waiting',
  processing: 'waiting',
  blocked: 'blocked',
  in_review: 'in_review',
  approved: 'approved',
  rejected: 'rejected',
  rolling: 'live',
  paused: 'live',
  halted: 'live',
  complete: 'live',
  failed: 'failed',
} satisfies Record<ReleaseState, BuildReleaseOutcome>

const RELEASE_OUTCOME_URGENCY: Array<BuildReleaseOutcome> = [
  'live',
  'waiting',
  'in_review',
  'approved',
  'failed',
  'rejected',
  'blocked',
]

function demoReleaseOutcome(buildId: string): BuildReleaseOutcome | undefined {
  let outcome: BuildReleaseOutcome | undefined
  for (const release of demoState.releases) {
    if (release.build_id !== buildId) continue
    const next = RELEASE_OUTCOME_BY_STATE[release.state]
    if (
      !outcome ||
      RELEASE_OUTCOME_URGENCY.indexOf(next) >
        RELEASE_OUTCOME_URGENCY.indexOf(outcome)
    ) {
      outcome = next
    }
  }
  return outcome
}

function withBuildContext(build: (typeof demoState.builds)[number]) {
  const project = demoState.projects.find(
    (candidate) => candidate.id === build.project_id,
  )
  const pipeline = demoState.pipelines.find(
    (candidate) => candidate.id === build.pipeline_id,
  )
  const integrationId = Object.entries(demoState.repositories).find(
    ([, repositories]) =>
      repositories?.some(
        (repository) => repository.id === project?.repository_id,
      ),
  )?.[0]
  const integration = demoState.integrations.find(
    (candidate) => candidate.id === integrationId,
  )

  return {
    ...build,
    release_outcome: demoReleaseOutcome(build.id),
    config_snapshot:
      build.config_snapshot.ui_execution_config || !pipeline
        ? build.config_snapshot
        : {
            ...build.config_snapshot,
            ui_execution_config: pipeline.execution_config,
          },
    context: {
      project_name: project?.name,
      repository_id: project?.repository_id,
      project_avatar_url: project?.repository_avatar_url,
      repository_full_name: project?.repository_full_name,
      repository_provider: integration?.provider,
      repository_host_url: integration?.host_url,
      pipeline_name: pipeline?.name,
      runner_name: demoState.runners.find(
        (runner) => runner.id === build.runner_id,
      )?.name,
    },
  }
}

const RETRYABLE_STEPS = ['publish-play', 'publish-app-store']

/** Uploads the demo can retry: the artifacts were stored and the upload did not succeed. */
function demoRetryableSteps(build: (typeof demoState.builds)[number]) {
  const steps = build.step_results ?? []
  const terminal = ['succeeded', 'failed', 'canceled', 'timed_out'].includes(
    build.status,
  )
  const stored = steps.some(
    (step) => step.name === 'artifacts' && step.status === 'succeeded',
  )
  if (!terminal || !stored) return []
  if (build.rehearsal) {
    const retried = demoState.builds
      .filter(
        (other) =>
          other.source_build_id === build.id && other.status !== 'failed',
      )
      .flatMap((other) => other.retry_steps ?? [])
    // A rehearsal releases the files it checked, store by store.
    const rehearsed = new Map([
      ['publish-play', 'rehearse-play'],
      ['publish-app-store', 'rehearse-app-store'],
    ])
    return RETRYABLE_STEPS.filter(
      (name) =>
        !retried.includes(name) &&
        steps.some(
          (step) =>
            step.name === rehearsed.get(name) && step.status === 'succeeded',
        ),
    )
  }
  return RETRYABLE_STEPS.filter((name) =>
    steps.some((step) => step.name === name && step.status !== 'succeeded'),
  )
}

/** Queued builds ahead of this one, at a typical eight minutes each. */
function demoQueue(build: (typeof demoState.builds)[number]) {
  if (build.status !== 'queued' || build.approval?.state === 'pending') {
    return undefined
  }
  const queued = demoState.builds.filter(
    (other) =>
      other.status === 'queued' &&
      other.approval?.state !== 'pending' &&
      other.created_at < build.created_at,
  )
  const running = demoState.builds.filter(
    (other) => other.status === 'running',
  ).length
  return {
    ahead: queued.length,
    running,
    estimated_wait_seconds: (queued.length + (running > 0 ? 1 : 0)) * 240,
  }
}

export const buildHandlers = [
  demoApi.previewBuildChangelog(async ({ request, params }) => {
    await delay(200)
    const persona = getDemoPersonaFromRequest(request)
    if (!getDemoProjectRole(persona, String(params.project_id))) {
      return HttpResponse.json(
        { error: 'Project not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const url = new URL(request.url)
    const commitSha = url.searchParams.get('commit_sha')
    return HttpResponse.json({
      base_commit: 'b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1',
      target_commit: commitSha ?? 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
      // Sources list commits oldest first, so the head is the last line.
      // A named commit has no title, as on the daemon.
      target_commit_title: commitSha
        ? undefined
        : 'Speed up build list loading',
      markdown: [
        '- Faster checkout validation — Alex Morgan',
        '- Clearer payment retry messaging — Priya Shah',
        '- Fixed saved delivery addresses — Sam Lee',
        '- Added retry guidance for failed jobs — Mina Patel',
        '- Reduced Android checkout time — Chen Wei',
        '- Updated iOS signing diagnostics — Jordan Kim',
        '- Preserved build filters after refresh — Alex Morgan',
        '- Fixed long artifact names — Priya Shah',
        '- Added runner capacity details — Sam Lee',
        '- Improved source connection errors — Mina Patel',
        '- Clarified manual build permissions — Chen Wei',
        '- Fixed pipeline branch selection — Jordan Kim',
        '- Added deployment status details — Alex Morgan',
        '- Reduced duplicate webhook work — Priya Shah',
        '- Improved failed-step log links — Sam Lee',
        '- Fixed project role updates — Mina Patel',
        '- Added clearer empty states — Chen Wei',
        '- Improved keyboard navigation — Jordan Kim',
        '- Speed up build list loading — Jordan Kim',
      ].join('\n'),
    })
  }),

  demoApi.listBuilds(async ({ request }) => {
    await delay(150)
    const url = new URL(request.url)
    const persona = getDemoPersonaFromRequest(request)
    let builds = demoState.builds.filter((build) =>
      getDemoProjectRole(persona, build.project_id),
    )

    const projectId = url.searchParams.get('project_id')
    if (projectId) builds = builds.filter((b) => b.project_id === projectId)

    const pipelineId = url.searchParams.get('pipeline_id')
    if (pipelineId) builds = builds.filter((b) => b.pipeline_id === pipelineId)
    const workflow = url.searchParams.get('workflow')?.trim()
    if (workflow) builds = builds.filter((b) => b.workflow === workflow)

    if (url.searchParams.has('status')) {
      const statuses = [
        ...new Set(
          (url.searchParams.get('status') ?? '')
            .split(',')
            .map((status) => status.trim())
            .filter(Boolean),
        ),
      ]
      if (statuses.length > 9) {
        return HttpResponse.json(
          {
            error: 'status accepts at most 9 comma-separated values',
            code: 'invalid_input',
          },
          { status: 400 },
        )
      }
      builds = builds.filter((build) => statuses.includes(build.status))
    }

    const branch = url.searchParams.get('branch')
    if (branch) builds = builds.filter((b) => b.branch === branch)

    if (url.searchParams.get('mine') === 'true') {
      const pinned = new Set(demoState.favoriteProjects[persona.userId] ?? [])
      builds = builds.filter(
        (b) => b.trigger_actor === persona.email || pinned.has(b.project_id),
      )
    }

    // Mirrors the daemon's `trigger`: trigger types, or webhook events.
    if (url.searchParams.has('trigger')) {
      const triggers = (url.searchParams.get('trigger') ?? '')
        .split(',')
        .map((trigger) => trigger.trim())
        .filter(Boolean)
      const unknown = triggers.find(
        (trigger) =>
          !DEMO_TRIGGER_TYPES.has(trigger) && !DEMO_TRIGGER_EVENTS.has(trigger),
      )
      if (unknown) {
        return HttpResponse.json(
          { error: `unknown trigger '${unknown}'`, code: 'invalid_input' },
          { status: 400 },
        )
      }
      builds = builds.filter((build) =>
        triggers.some((trigger) =>
          DEMO_TRIGGER_TYPES.has(trigger)
            ? build.trigger_type === trigger
            : build.trigger_type === 'webhook' &&
              build.trigger_event === trigger,
        ),
      )
    }

    const actor = url.searchParams.get('actor')?.trim()
    if (actor) builds = builds.filter((b) => b.trigger_actor === actor)

    const createdAfter = url.searchParams.get('created_after')
    if (createdAfter) {
      builds = builds.filter((b) => b.created_at >= Number(createdAfter))
    }
    const createdBefore = url.searchParams.get('created_before')
    if (createdBefore) {
      builds = builds.filter((b) => b.created_at < Number(createdBefore))
    }

    // Mirrors the daemon's `q`: build number, branch, commit prefix, pipeline
    // or project name.
    const q = url.searchParams.get('q')?.trim().toLowerCase()
    if (q) {
      const number = /^#?\d+$/.test(q) ? Number(q.replace('#', '')) : null
      builds = builds.filter(
        (build) =>
          build.build_number === number ||
          build.branch?.toLowerCase().includes(q) ||
          build.commit_sha?.toLowerCase().startsWith(q) ||
          demoState.pipelines
            .find((pipeline) => pipeline.id === build.pipeline_id)
            ?.name.toLowerCase()
            .includes(q) ||
          demoState.projects
            .find((project) => project.id === build.project_id)
            ?.name.toLowerCase()
            .includes(q),
      )
    }

    const sort = url.searchParams.get('sort')
    const direction = url.searchParams.get('direction') === 'asc' ? 1 : -1
    builds.sort((left, right) => {
      const value = (build: (typeof demoState.builds)[number]) => {
        if (sort === 'status') return build.status.toLowerCase()
        if (sort === 'branch') return build.branch?.toLowerCase() ?? ''
        if (sort === 'project_name') {
          return (
            demoState.projects
              .find((project) => project.id === build.project_id)
              ?.name.toLowerCase() ?? ''
          )
        }
        if (sort === 'pipeline_name') {
          return (
            demoState.pipelines
              .find((pipeline) => pipeline.id === build.pipeline_id)
              ?.name.toLowerCase() ?? ''
          )
        }
        return build.created_at
      }
      const leftValue = value(left)
      const rightValue = value(right)
      const leftString = z.string().safeParse(leftValue)
      const compared = leftString.success
        ? leftString.data.localeCompare(String(rightValue))
        : Number(leftValue) - Number(rightValue)
      return (compared || left.id.localeCompare(right.id)) * direction
    })

    const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 200)
    const offset = Number(url.searchParams.get('offset')) || 0

    return HttpResponse.json({
      builds: builds.slice(offset, offset + limit).map(withBuildContext),
      total: builds.length,
    })
  }),

  demoApi.listBuildActors(async ({ request }) => {
    await delay(100)
    const url = new URL(request.url)
    const persona = getDemoPersonaFromRequest(request)
    const projectId = url.searchParams.get('project_id')
    const q = url.searchParams.get('q')?.trim().toLowerCase()
    const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 200)
    const latest = new Map<string, number>()
    for (const build of demoState.builds) {
      const actor = build.trigger_actor
      if (
        !actor ||
        !getDemoProjectRole(persona, build.project_id) ||
        (projectId && build.project_id !== projectId) ||
        (q && !actor.toLowerCase().includes(q))
      ) {
        continue
      }
      latest.set(actor, Math.max(latest.get(actor) ?? 0, build.created_at))
    }
    const actors = [...latest.entries()]
      .sort(
        ([leftActor, left], [rightActor, right]) =>
          right - left || leftActor.localeCompare(rightActor),
      )
      .slice(0, limit)
      .map(([actor]) => actor)
    return HttpResponse.json({ actors })
  }),

  demoApi.getBuildInsights(async ({ request }) => {
    await delay(200)
    const url = new URL(request.url)
    const persona = getDemoPersonaFromRequest(request)
    const projectId = url.searchParams.get('project_id')
    const builds = demoState.builds.filter(
      (build) =>
        getDemoProjectRole(persona, build.project_id) &&
        (!projectId || build.project_id === projectId),
    )
    return HttpResponse.json(
      demoBuildInsights({
        builds,
        days: Number(url.searchParams.get('days') ?? 7),
        now: ago(0),
        offsetMinutes: Number(url.searchParams.get('utc_offset_minutes') ?? 0),
        pipelines: demoState.pipelines,
        projects: demoState.projects,
      }),
    )
  }),

  demoApi.getBuild(async ({ params, request }) => {
    await delay(150)
    const persona = getDemoPersonaFromRequest(request)
    const build = demoState.builds.find((b) => b.id === params.build_id)
    if (!build || !getDemoProjectRole(persona, build.project_id)) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    return HttpResponse.json({
      build: withBuildContext(build),
      retryable_steps: demoRetryableSteps(build),
      retries: demoState.builds
        .filter((other) => other.source_build_id === build.id)
        .map((other) => ({
          id: other.id,
          build_number: other.build_number,
          status: other.status,
          retry_steps: other.retry_steps ?? [],
        })),
      queue: demoQueue(build),
      retention: build.status === 'expired' ? null : demoRetention(build.id),
      release_notes: demoNotesForBuild(build),
      events: demoState.buildEvents[build.id] ?? [
        {
          id: `evt-auto-${build.id}`,
          build_id: build.id,
          to_status: build.status,
          created_at: build.created_at,
        },
      ],
    })
  }),

  demoApi.createBuild(async ({ params, request }) => {
    await delay(400)
    const forbidden = requireDemoProjectPermission(
      request,
      String(params.project_id),
      'builds:write',
    )
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const body = createBuildRequestSchema.parse(await request.json())
    const projectId = String(params.project_id)
    const pipeline = demoState.pipelines.find(
      (candidate) =>
        candidate.id === body.pipeline_id && candidate.project_id === projectId,
    )
    if (!pipeline) {
      return HttpResponse.json(
        { error: 'Pipeline not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const branch = body.branch ?? 'main'
    const planned = demoBuildWorkflow(
      pipeline,
      body.commit_sha ?? branch,
      body.workflow,
    )
    if (planned.error) {
      return HttpResponse.json(
        { error: planned.error, code: 'invalid_workflow' },
        { status: 400 },
      )
    }
    const signingError = demoSigningError(
      pipeline,
      body.commit_sha ?? branch,
      planned.workflow,
    )
    if (signingError) {
      return HttpResponse.json(
        { error: signingError, code: 'invalid_signing' },
        { status: 400 },
      )
    }
    const build: (typeof demoState.builds)[number] = {
      id: `build-demo-new-${crypto.randomUUID().slice(0, 8)}`,
      project_id: projectId,
      pipeline_id: body.pipeline_id,
      build_number:
        Math.max(
          0,
          ...demoState.builds
            .filter((candidate) => candidate.project_id === projectId)
            .map((candidate) => candidate.build_number),
        ) + 1,
      status: 'queued',
      trigger_type: 'manual',
      trigger_actor: persona.email,
      branch,
      commit_sha: body.commit_sha,
      changelog: body.changelog,
      store_notes: body.store_notes,
      workflow: planned.workflow,
      config_snapshot: body.rehearsal ? { rehearsal: true } : {},
      rehearsal: body.rehearsal ?? undefined,
      queued_at: ago(0),
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.builds.unshift(build)
    demoState.buildEvents[build.id] = [
      {
        id: `evt-${build.id}-queued`,
        build_id: build.id,
        to_status: 'queued',
        actor: persona.userId,
        created_at: build.created_at,
      },
    ]
    return HttpResponse.json(
      { build: withBuildContext(build) },
      { status: 201 },
    )
  }),

  demoApi.cancelBuild(async ({ params, request }) => {
    await delay(300)
    const build = demoState.builds.find((b) => b.id === params.build_id)
    if (!build) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const forbidden = requireDemoProjectPermission(
      request,
      build.project_id,
      'builds:cancel',
    )
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const fromStatus = build.status
    build.status = 'canceled'
    build.finished_at = ago(0)
    build.updated_at = ago(0)
    const events = (demoState.buildEvents[build.id] ??= [])
    events.push({
      id: `evt-${build.id}-canceled-${Date.now()}`,
      build_id: build.id,
      from_status: fromStatus,
      to_status: 'canceled',
      actor: persona.userId,
      created_at: build.updated_at,
    })
    return HttpResponse.json({ build: withBuildContext(build) })
  }),

  ...(['approve', 'reject'] as const).map((decision) =>
    demoApi[decision === 'approve' ? 'approveBuild' : 'rejectBuild'](
      async ({ params, request }) => {
        await delay(300)
        const build = demoState.builds.find((b) => b.id === params.build_id)
        if (!build) {
          return HttpResponse.json(
            { error: 'Build not found', code: 'not_found' },
            { status: 404 },
          )
        }
        const forbidden = requireDemoProjectPermission(
          request,
          build.project_id,
          'builds:approve',
        )
        if (forbidden) return forbidden
        if (build.status !== 'queued' || build.approval?.state !== 'pending') {
          return HttpResponse.json(
            {
              error: 'This build is not waiting for approval',
              code: 'not_awaiting_approval',
            },
            { status: 409 },
          )
        }
        const persona = getDemoPersonaFromRequest(request)
        const body = approvalDecisionSchema.parse(
          await request.json().catch(() => ({})),
        )
        const reason = body.reason?.trim() || undefined
        const approved = decision === 'approve'
        build.approval = {
          ...build.approval,
          state: approved ? 'approved' : 'rejected',
          decided_by: persona.email,
          decided_at: ago(0),
          reason,
          can_decide: undefined,
        }
        build.updated_at = ago(0)
        if (!approved) {
          build.status = 'canceled'
          build.finished_at = ago(0)
        }
        const verb = approved ? 'approved' : 'rejected'
        ;(demoState.buildEvents[build.id] ??= []).push({
          id: `evt-${build.id}-${verb}-${Date.now()}`,
          build_id: build.id,
          from_status: 'queued',
          to_status: build.status,
          actor: persona.email,
          reason: `${verb} by ${persona.email}${reason ? `: ${reason}` : ''}`,
          created_at: build.updated_at,
        })
        return HttpResponse.json({ build: withBuildContext(build) })
      },
    ),
  ),

  demoApi.rerunBuild(async ({ params, request }) => {
    await delay(300)
    const build = demoState.builds.find(
      (candidate) => candidate.id === params.build_id,
    )
    if (!build) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const forbidden = requireDemoProjectPermission(
      request,
      build.project_id,
      'builds:write',
    )
    if (forbidden) return forbidden
    const rerun: (typeof demoState.builds)[number] = {
      ...build,
      id: `build-demo-rerun-${crypto.randomUUID().slice(0, 8)}`,
      build_number:
        Math.max(
          build.build_number,
          ...demoState.builds
            .filter((candidate) => candidate.project_id === build.project_id)
            .map((candidate) => candidate.build_number),
        ) + 1,
      status: 'queued',
      trigger_type: 'manual',
      trigger_event: 'rerun',
      trigger_actor: getDemoPersonaFromRequest(request).email,
      source_build_id: build.id,
      runner_id: undefined,
      started_at: undefined,
      finished_at: undefined,
      exit_code: undefined,
      queued_at: ago(0),
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.builds.unshift(rerun)
    demoState.buildEvents[rerun.id] = [
      {
        id: `evt-${rerun.id}-queued`,
        build_id: rerun.id,
        to_status: 'queued',
        created_at: rerun.created_at,
      },
    ]
    return HttpResponse.json(
      { build: withBuildContext(rerun) },
      { status: 201 },
    )
  }),

  demoApi.retryBuildStep(async ({ params, request }) => {
    await delay(300)
    const build = demoState.builds.find(
      (candidate) => candidate.id === params.build_id,
    )
    if (!build) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const forbidden = requireDemoProjectPermission(
      request,
      build.project_id,
      'builds:write',
    )
    if (forbidden) return forbidden
    const { step } = z.object({ step: z.string() }).parse(await request.json())
    const retryable = demoRetryableSteps(build)
    const position = retryable.indexOf(step)
    if (position < 0) {
      return HttpResponse.json(
        {
          error: `${step} cannot be retried for this build`,
          code: 'step_not_retryable',
        },
        { status: 409 },
      )
    }
    const retry: (typeof demoState.builds)[number] = {
      ...build,
      id: `build-demo-retry-${crypto.randomUUID().slice(0, 8)}`,
      build_number:
        Math.max(
          ...demoState.builds
            .filter((candidate) => candidate.project_id === build.project_id)
            .map((candidate) => candidate.build_number),
        ) + 1,
      status: 'queued',
      trigger_type: 'manual',
      trigger_event: 'retry',
      // Releasing a rehearsal uploads for real.
      rehearsal: undefined,
      config_snapshot: { ...build.config_snapshot, rehearsal: undefined },
      source_build_id: build.id,
      retry_steps: retryable.slice(position),
      step_results: undefined,
      runner_id: undefined,
      started_at: undefined,
      finished_at: undefined,
      exit_code: undefined,
      queued_at: ago(0),
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.builds.unshift(retry)
    demoState.buildEvents[retry.id] = [
      {
        id: `evt-${retry.id}-queued`,
        build_id: retry.id,
        to_status: 'queued',
        reason: `retry of ${retry.retry_steps?.join(', ')} from build #${build.build_number}`,
        created_at: retry.created_at,
      },
    ]
    return HttpResponse.json(
      { build: withBuildContext(retry) },
      { status: 201 },
    )
  }),

  // The demo has no live log stream; 503 sends useLogStream to polling.
  demoApi.streamBuildLogs(() =>
    HttpResponse.json(
      { error: 'Demo mode: live streaming unavailable', code: 'demo_mode' },
      { status: 503 },
    ),
  ),

  demoApi.createStreamToken(async () => {
    await delay(100)
    return HttpResponse.json(
      { error: 'Demo mode: live streaming unavailable', code: 'demo_mode' },
      { status: 503 },
    )
  }),

  demoApi.getBuildLogs(async ({ params, request }) => {
    await delay(200)
    const buildId = String(params.build_id)
    const persona = getDemoPersonaFromRequest(request)
    const build = demoState.builds.find((candidate) => candidate.id === buildId)
    if (!build || !getDemoProjectRole(persona, build.project_id)) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const allLogs = demoState.buildLogs[buildId] ?? []

    const url = new URL(request.url)
    const afterSequence = Number(url.searchParams.get('after_sequence') ?? -1)
    const limit = Number(url.searchParams.get('limit')) || 1000

    const filtered = allLogs.filter((l) => l.sequence > afterSequence)
    return HttpResponse.json({
      logs: filtered.slice(0, limit),
      total: allLogs.length,
    })
  }),

  demoApi.getBuildTestResults(async ({ params, request }) => {
    await delay(150)
    const buildId = String(params.build_id)
    const persona = getDemoPersonaFromRequest(request)
    const build = demoState.builds.find((candidate) => candidate.id === buildId)
    if (!build || !getDemoProjectRole(persona, build.project_id)) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    return HttpResponse.json(
      demoState.buildTests[buildId] ?? { failures: [], history_window: 20 },
    )
  }),

  demoApi.getBuildAnalysis(async ({ params, request }) => {
    await delay(150)
    const buildId = String(params.build_id)
    const persona = getDemoPersonaFromRequest(request)
    const build = demoState.builds.find((candidate) => candidate.id === buildId)
    if (!build || !getDemoProjectRole(persona, build.project_id)) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    return HttpResponse.json(
      demoBuildAnalyses.get(buildId) ?? {
        analysis: null,
        base_branch: 'main',
        baseline: null,
      },
    )
  }),

  demoApi.listBuildFeedback(async ({ params, request }) => {
    await delay(150)
    const buildId = String(params.build_id)
    const persona = getDemoPersonaFromRequest(request)
    const build = demoState.builds.find((candidate) => candidate.id === buildId)
    if (!build || !getDemoProjectRole(persona, build.project_id)) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    return HttpResponse.json({
      feedback: demoState.buildFeedback[buildId] ?? [],
    })
  }),

  demoApi.createBuildFeedback(async ({ params, request }) => {
    await delay(400)
    const buildId = String(params.build_id)
    const persona = getDemoPersonaFromRequest(request)
    const build = demoState.builds.find((candidate) => candidate.id === buildId)
    if (!build || !getDemoProjectRole(persona, build.project_id)) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const body = createBuildFeedbackSchema.parse(await request.json())
    const message = body.message.trim()
    if (!message) {
      return HttpResponse.json(
        { error: 'message is required', code: 'invalid_input' },
        { status: 400 },
      )
    }
    const screenshot = body.screenshot_base64
      ? base64Bytes(body.screenshot_base64)
      : null
    if (screenshot && !sniffImage(screenshot)) {
      return HttpResponse.json(
        {
          error: 'The screenshot must be a PNG, JPEG or WebP image',
          code: 'unsupported_screenshot',
        },
        { status: 415 },
      )
    }
    const feedback: BuildFeedback = {
      id: `feedback-demo-${crypto.randomUUID().slice(0, 8)}`,
      build_id: buildId,
      author_email: persona.email,
      author_name: persona.displayName,
      message,
      device: body.device?.trim() || null,
      os_version: body.os_version?.trim() || null,
      app_version: body.app_version?.trim() || null,
      artifact_id: body.artifact_id ?? null,
      has_screenshot: !!screenshot,
      created_at: ago(0),
    }
    if (screenshot) demoState.feedbackScreenshots[feedback.id] = screenshot
    demoState.buildFeedback[buildId] = [
      ...(demoState.buildFeedback[buildId] ?? []),
      feedback,
    ]
    return HttpResponse.json(feedback, { status: 201 })
  }),

  demoApi.getBuildFeedbackScreenshot(async ({ params, request }) => {
    await delay(150)
    const buildId = String(params.build_id)
    const persona = getDemoPersonaFromRequest(request)
    const build = demoState.builds.find((candidate) => candidate.id === buildId)
    const feedback = demoState.buildFeedback[buildId]?.find(
      (candidate) => candidate.id === params.feedback_id,
    )
    if (
      !build ||
      !getDemoProjectRole(persona, build.project_id) ||
      !feedback?.has_screenshot
    ) {
      return HttpResponse.json(
        { error: 'Screenshot not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const uploaded = demoState.feedbackScreenshots[feedback.id]
    const image = uploaded
      ? new Blob([uploaded], { type: sniffImage(uploaded) ?? 'image/png' })
      : await drawDemoScreenshot()
    if (!image) {
      return HttpResponse.json(
        { error: 'Screenshot not found', code: 'not_found' },
        { status: 404 },
      )
    }
    return new HttpResponse(image, {
      headers: { 'Content-Type': image.type },
    })
  }),

  demoApi.getBuildSizeReport(async ({ params, request }) => {
    await delay(150)
    const buildId = String(params.build_id)
    const persona = getDemoPersonaFromRequest(request)
    const build = demoState.builds.find((candidate) => candidate.id === buildId)
    if (!build || !getDemoProjectRole(persona, build.project_id)) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const known = demoSizeBaselines.get(buildId)
    const artifacts: Array<ArtifactSizeComparison> = []
    for (const artifact of demoState.artifacts[buildId] ?? []) {
      if (artifact.file_size == null) continue
      const comparison: ArtifactSizeComparison = {
        artifact_id: artifact.id,
        name: artifact.name,
        artifact_type: artifact.artifact_type,
        size_bytes: artifact.file_size,
      }
      const baselineSize = known?.sizes.get(artifact.name)
      if (baselineSize != null) {
        comparison.baseline_name = artifact.name
        comparison.baseline_size_bytes = baselineSize
        comparison.delta_bytes = artifact.file_size - baselineSize
      }
      artifacts.push(comparison)
    }
    const report: BuildSizeReport = { base_branch: 'main', artifacts }
    if (known) report.baseline = known.baseline
    return HttpResponse.json(report)
  }),

  demoApi.listArtifacts(async ({ params, request }) => {
    await delay(150)
    const buildId = String(params.build_id)
    const persona = getDemoPersonaFromRequest(request)
    const build = demoState.builds.find((candidate) => candidate.id === buildId)
    if (!build || !getDemoProjectRole(persona, build.project_id)) {
      return HttpResponse.json(
        { error: 'Build not found', code: 'not_found' },
        { status: 404 },
      )
    }
    return HttpResponse.json({
      artifacts: demoState.artifacts[buildId] ?? [],
    })
  }),

  demoApi.listProjectArtifacts(async ({ params, request }) => {
    await delay(150)
    const persona = getDemoPersonaFromRequest(request)
    if (!getDemoProjectRole(persona, String(params.project_id))) {
      return HttpResponse.json(
        { error: 'Project not found', code: 'not_found' },
        { status: 404 },
      )
    }
    const projectBuildIds = demoState.builds
      .filter((build) => build.project_id === params.project_id)
      .map((build) => build.id)
    const url = new URL(request.url)
    const limit = Math.min(
      Number(url.searchParams.get('limit')) || Number.POSITIVE_INFINITY,
      200,
    )
    const artifacts = projectBuildIds
      .flatMap((buildId) => demoState.artifacts[buildId] ?? [])
      .sort(
        (left, right) =>
          right.created_at - left.created_at || right.id.localeCompare(left.id),
      )
      .slice(0, limit)
    return HttpResponse.json({ artifacts })
  }),

  demoApi.listBuildArtifacts(async ({ request }) => {
    await delay(150)
    const persona = getDemoPersonaFromRequest(request)
    const body = artifactQuerySchema.parse(await request.json())
    const visibleBuildIds = new Set(
      demoState.builds
        .filter(
          (build) =>
            body.build_ids.includes(build.id) &&
            getDemoProjectRole(persona, build.project_id),
        )
        .map((build) => build.id),
    )
    return HttpResponse.json({
      artifacts: [...visibleBuildIds].flatMap(
        (buildId) => demoState.artifacts[buildId] ?? [],
      ),
    })
  }),
]
