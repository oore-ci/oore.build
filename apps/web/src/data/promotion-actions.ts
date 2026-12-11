// Asking for an app's tracks and freezes, and what a person can do with
// them: promote a release, decide a promotion, freeze and lift.
import {
  approvePromotion,
  deleteReleaseFreeze,
  promoteBuild,
  rejectPromotion,
  setReleaseFreeze,
} from '@oore/client/operations'
import {
  getProjectOptions,
  listProjectEnvironmentsOptions,
  listReleaseFreezesOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { scoped, spared } from './cache'
import { client } from './client'
import { activeFreeze } from './promotions'
import { mutateAction } from './refresh'

const STALE = ['Environments', 'Releases', 'Inbox']

/** An app's tracks in promotion order, and the promotions between them. */
export function useTracks(projectId: () => string) {
  const asked = useQuery(() =>
    spared(
      scoped(
        listProjectEnvironmentsOptions({
          client: client(),
          path: { project_id: projectId() },
        }),
      ),
    ),
  )
  // The page shows at once; the tracks join it when they land.
  const said = () => (asked.isSuccess ? asked.data : undefined)
  return {
    environments: () => said()?.environments ?? [],
    promotions: () => said()?.promotions ?? [],
  }
}

/** What the person looking is in an app, once the daemon has said. */
export function useAppRole(projectId: () => string) {
  const asked = useQuery(() =>
    spared(
      scoped(
        getProjectOptions({
          client: client(),
          path: { project_id: projectId() },
        }),
      ),
    ),
  )
  return () => (asked.isSuccess ? asked.data : undefined)?.current_user_role
}

/** The freeze that holds an app's releases, if one does. */
export function useFreeze(projectId: () => string) {
  const asked = useQuery(() =>
    spared(scoped(listReleaseFreezesOptions({ client: client() }))),
  )
  return () =>
    activeFreeze(
      (asked.isSuccess ? asked.data : undefined)?.freezes ?? [],
      projectId(),
    )
}

export function usePromotionActions(projectId: () => string) {
  const promote = mutateAction(
    (sent: { buildId: string; environmentId: string; reason: string }) =>
      promoteBuild({
        client: client(),
        path: { project_id: projectId() },
        body: {
          build_id: sent.buildId,
          environment_id: sent.environmentId,
          reason: sent.reason.trim() || undefined,
        },
      }),
    ...STALE,
  )
  const decide = mutateAction(
    (sent: { promotionId: string; approve: boolean }) => {
      const options = {
        client: client(),
        path: { project_id: projectId(), promotion_id: sent.promotionId },
        body: {},
      }
      return sent.approve ? approvePromotion(options) : rejectPromotion(options)
    },
    ...STALE,
  )
  return { promote, decide }
}

export function useFreezeActions() {
  const freeze = mutateAction(
    (sent: { projectId: string | undefined; reason: string }) =>
      setReleaseFreeze({
        client: client(),
        body: { project_id: sent.projectId ?? null, reason: sent.reason },
      }),
    ...STALE,
  )
  const lift = mutateAction(
    (freezeId: string) =>
      deleteReleaseFreeze({ client: client(), path: { freeze_id: freezeId } }),
    ...STALE,
  )
  return { freeze, lift }
}
