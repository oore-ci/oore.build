// Where each thing lives. A place that has no screen yet answers undefined,
// and a row without an address is drawn without a link. The step that adds
// the screen fills in its address here, and every row that names it lights
// up at once.
export const links = {
  home: (): string => '/',
  /** Step 3. */
  build: (_buildId: string): string | undefined => undefined,
  /** Step 3. */
  builds: (): string | undefined => undefined,
  /** Step 4. */
  app: (_projectId: string): string | undefined => undefined,
  /** Step 4. */
  apps: (): string | undefined => undefined,
  /** Step 4. */
  appSigning: (_projectId: string): string | undefined => undefined,
  /** Step 5. */
  release: (_releaseId: string): string | undefined => undefined,
  /** Step 6. */
  runners: (): string | undefined => undefined,
  /** Step 6. The daemon names the page that repairs an incident. */
  repair: (_repairUrl: string): string | undefined => undefined,
}
