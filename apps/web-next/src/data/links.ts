// Where each thing lives. A place that has no screen yet answers undefined,
// and a row without an address is drawn without a link. The step that adds
// the screen fills in its address here, and every row that names it lights
// up at once.
const REPAIRS = ['/settings/sources', '/settings/runners']

export const links = {
  home: (): string => '/',
  build: (buildId: string): string | undefined => `/builds/${buildId}`,
  builds: (): string | undefined => '/builds',
  app: (projectId: string): string | undefined => `/apps/${projectId}`,
  apps: (): string | undefined => '/apps',
  appBuilds: (projectId: string): string | undefined =>
    `/apps/${projectId}?tab=builds`,
  pipeline: (projectId: string, pipelineId: string): string | undefined =>
    `/apps/${projectId}/pipelines/${pipelineId}`,
  appSigning: (projectId: string): string | undefined =>
    `/apps/${projectId}?tab=settings`,
  appReleases: (projectId: string): string | undefined =>
    `/apps/${projectId}?tab=releases`,
  release: (releaseId: string): string | undefined => `/releases/${releaseId}`,
  approvals: (): string | undefined => '/approvals',
  approval: (approvalId: string): string | undefined =>
    `/approvals/${approvalId}`,
  insights: (): string | undefined => '/insights',
  runners: (): string | undefined => '/settings/runners',
  runner: (runnerId: string): string | undefined =>
    `/settings/runners/${runnerId}`,
  channels: (): string | undefined => '/settings/notifications',
  channel: (channelId: string): string | undefined =>
    `/settings/notifications/${channelId}`,
  sources: (): string | undefined => '/settings/sources',
  source: (sourceId: string): string | undefined =>
    `/settings/sources/${sourceId}`,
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
