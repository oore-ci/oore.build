import type {
  StoreAppVitals,
  StoreVitalPoint,
  StoreVitalsResponse,
} from '@oore/client/models'
import { PROJECT_IDS, ago } from '../seed'

const DAY = 86_400
const PLAY_URL = 'https://play.google.com/console'

const dailyRates = (base: number, wobble: number, seed: number) =>
  Array.from({ length: 28 }, (_, i): StoreVitalPoint => {
    const wave = Math.sin((i + seed) * 0.9) + Math.sin((i + seed) * 0.37)
    return {
      label: new Date((ago(0) - (28 - i) * DAY) * 1000)
        .toISOString()
        .slice(0, 10),
      value: Math.max(0, base + wave * wobble),
    }
  })

const avg = (pts: Array<StoreVitalPoint>) => {
  const vals = pts.flatMap((p) => (p.value == null ? [] : [p.value]))
  return vals.reduce((s, v) => s + v, 0) / vals.length
}

const playVitals = (c: Array<StoreVitalPoint>, a: Array<StoreVitalPoint>) => [
  {
    kind: 'crash_rate' as const,
    value: avg(c),
    unit: 'ratio',
    threshold: 0.0109,
    points: c,
  },
  {
    kind: 'anr_rate' as const,
    value: avg(a),
    unit: 'ratio',
    threshold: 0.0047,
    points: a,
  },
]

const issues = (spec: string): StoreAppVitals['issues'] =>
  spec
    .trim()
    .split('\n')
    .map((line) => {
      const [kind, cause, location, reports, users, sec] = line.split('|')
      return {
        kind: kind === 'anr' ? 'anr' : 'crash',
        cause,
        location,
        reports: Number(reports),
        users: Number(users),
        last_reported_at: ago(Number(sec)),
        url: PLAY_URL,
      }
    })

const pts = (spec: string): Array<StoreVitalPoint> =>
  spec.split(',').map((pair) => {
    const [label, value] = pair.split(':')
    return { label, value: Number(value) }
  })

const demoStoreApps: Array<Omit<StoreAppVitals, 'project_name'>> = [
  {
    project_id: PROJECT_IDS.flutterShop,
    store: 'google_play',
    app_identifier: 'build.oore.demo.shop',
    vitals: playVitals(
      dailyRates(0.0042, 0.0008, 1),
      dailyRates(0.0037, 0.0005, 4),
    ),
    issues: issues(`
crash|java.lang.IllegalStateException|io.flutter.embedding.engine.FlutterJNI.ensureAttachedToNative|1284|412|3600
anr|Input dispatching timed out|com.acme.shop.checkout.PaymentSheet.onCreate|640|388|7200
crash|java.lang.OutOfMemoryError|android.graphics.BitmapFactory.nativeDecodeStream|211|97|14400`),
    refreshed_at: ago(7200),
  },
  {
    project_id: PROJECT_IDS.flutterShop,
    store: 'app_store',
    app_identifier: 'build.oore.demo.shop',
    vitals: [
      {
        kind: 'hang_rate',
        value: 3.1,
        unit: 's/hr',
        points: pts('2.1.0:5.6,2.2.0:4.9,2.3.0:4.2,2.4.0:3.1'),
      },
      {
        kind: 'launch_time',
        value: 640,
        unit: 'ms',
        points: pts('2.1.0:910,2.2.0:820,2.3.0:700,2.4.0:640'),
      },
    ],
    issues: [],
    refreshed_at: ago(10800),
  },
  {
    project_id: PROJECT_IDS.internalAdmin,
    store: 'google_play',
    app_identifier: 'build.oore.demo.admin',
    vitals: playVitals(
      dailyRates(0.0121, 0.0015, 2),
      dailyRates(0.0021, 0.0004, 7),
    ),
    issues: issues(
      `crash|kotlin.UninitializedPropertyAccessException|com.acme.admin.session.SessionStore.token|96|41|1800`,
    ),
    refreshed_at: ago(18000),
  },
  {
    project_id: PROJECT_IDS.nativePayments,
    store: 'google_play',
    app_identifier: 'build.oore.demo.payments',
    vitals: [],
    issues: [],
    error:
      'Google Play refused the request: the service account needs View app information for this app.',
    refreshed_at: null,
  },
  {
    project_id: PROJECT_IDS.nativePayments,
    store: 'google_play',
    app_identifier: 'build.oore.demo.payments.merchant',
    vitals: [],
    issues: [],
    error: null,
    refreshed_at: null,
  },
]

export function demoStoreVitals(
  projects: Array<{ id: string; name: string }>,
): StoreVitalsResponse {
  return {
    apps: demoStoreApps.flatMap((app) => {
      const project = projects.find((p) => p.id === app.project_id)
      return project ? [{ ...app, project_name: project.name }] : []
    }),
  }
}
