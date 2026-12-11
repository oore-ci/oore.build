// Where each thing lives. A place that has no screen yet answers undefined,
// and a row without an address is drawn without a link. The step that adds
// the screen fills in its address here, and every row that names it lights
// up at once.
const REPAIRS = ['/settings/sources', '/settings/runners']

export const links = {
  home: (): string => '/',
  build: (buildId: string): string => `/builds/${buildId}`,
  builds: (): string => '/builds',
  app: (projectId: string): string => `/apps/${projectId}`,
  apps: (): string => '/apps',
  appBuilds: (projectId: string): string => `/apps/${projectId}?tab=builds`,
  pipeline: (projectId: string, pipelineId: string): string =>
    `/apps/${projectId}/pipelines/${pipelineId}`,
  appSigning: (projectId: string): string => `/apps/${projectId}?tab=settings`,
  appReleases: (projectId: string): string => `/apps/${projectId}?tab=releases`,
  release: (releaseId: string): string => `/releases/${releaseId}`,
  approvals: (): string => '/approvals',
  approval: (approvalId: string): string => `/approvals/${approvalId}`,
  insights: (): string => '/insights',
  runners: (): string => '/settings/runners',
  runner: (runnerId: string): string => `/settings/runners/${runnerId}`,
  channels: (): string => '/settings/notifications',
  channel: (channelId: string): string =>
    `/settings/notifications/${channelId}`,
  sources: (): string => '/settings/sources',
  source: (sourceId: string): string => `/settings/sources/${sourceId}`,
  /**
   * The daemon names the page that repairs an incident. Its address is kept
   * when it is a page this interface has, without the old tab it asked for.
   */
  repair: (repairUrl: string): string | undefined => {
    // Sources used to live under /settings/integrations.
    const path = repairUrl
      .split('?')[0]
      .replace('/settings/integrations', '/settings/sources')
    return REPAIRS.some(
      (known) => path === known || path.startsWith(`${known}/`),
    )
      ? path
      : undefined
  },
}
