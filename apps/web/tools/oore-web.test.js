import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { test } from 'bun:test'
import {
  clearWebUpdateStatusCache,
  evaluateSystemdWebUnit,
  getWebUpdateStatus,
  isEventStreamRequest,
  ownerCheckFailureReason,
  parseCommand,
  parseSavedWebUpdateState,
  parseSystemctlShow,
  parseUpdateArgs,
  parseVersion,
  pinnedReleaseManifest,
  releasesSinceInstalled,
  resolveAssetPath,
  restoreWebUpdateState,
  serveSpa,
  spaFileResponse,
  validateManagedUpdateTransition,
  webUpdateConflictReason,
} from './oore-web.js'

test('static assets negotiate gzip without changing bytes, type or cache policy', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'oore-compression-'))
  try {
    const file = join(directory, 'app.js')
    const source = 'console.log("oore");\n'.repeat(100)
    writeFileSync(file, source)
    for (const encoding of ['gzip', 'br, gzip;q=0.5', '*;q=1']) {
      const response = spaFileResponse(file, '/assets/app.js', encoding)
      assert.equal(response.headers.get('Content-Encoding'), 'gzip')
      assert.equal(response.headers.get('Vary'), 'Accept-Encoding')
      assert.match(response.headers.get('Content-Type'), /javascript/)
      assert.match(response.headers.get('Cache-Control'), /immutable/)
      const bytes = await response.arrayBuffer()
      assert.ok(bytes.byteLength < source.length)
      assert.equal(gunzipSync(bytes).toString(), source)
    }
    for (const encoding of ['', 'br', 'gzip;q=0, *;q=1', 'gzip;q=invalid']) {
      const response = spaFileResponse(file, '/assets/app.js', encoding)
      assert.equal(response.headers.get('Content-Encoding'), null)
      assert.equal(await response.text(), source)
    }
  } finally {
    rmSync(directory, { recursive: true })
  }
})

test('a systemd unit is managed only when it restarts this process after an update', () => {
  const loaded = parseSystemctlShow(
    'LoadState=loaded\nRestart=on-failure\nMainPID=4242\n',
  )
  assert.equal(
    evaluateSystemdWebUnit(parseSystemctlShow('LoadState=not-found\n'), {
      scope: 'system',
    }),
    null,
  )
  assert.equal(
    evaluateSystemdWebUnit(loaded, { scope: 'system', pid: 4242 }).managed,
    true,
  )
  assert.equal(
    evaluateSystemdWebUnit(
      { ...loaded, Restart: 'always' },
      { scope: 'system' },
    ).managed,
    true,
  )
  assert.match(
    evaluateSystemdWebUnit({ ...loaded, Restart: 'no' }, { scope: 'system' })
      .reason,
    /Restart=no/,
  )
  assert.match(
    evaluateSystemdWebUnit(loaded, { scope: 'system', pid: 1 }).reason,
    /not the one/,
  )
  assert.match(
    evaluateSystemdWebUnit(loaded, { scope: 'user', linger: false }).reason,
    /enable-linger/,
  )
  assert.equal(
    evaluateSystemdWebUnit(loaded, { scope: 'user', linger: true }).managed,
    true,
  )
})

test('a failed frontend update keeps its reason across a restart', () => {
  const failed = parseSavedWebUpdateState(
    JSON.parse(
      '{"phase":"failed","error":"checksum mismatch","log_path":"/opt/oore/logs/oore-web-update.log","from_version":"0.1.46","target_version":null}',
    ),
  )
  assert.deepEqual(restoreWebUpdateState(failed, '0.1.46'), {
    phase: 'failed',
    error: 'checksum mismatch',
    log_path: '/opt/oore/logs/oore-web-update.log',
    from_version: '0.1.46',
  })
  assert.equal(restoreWebUpdateState(failed, '0.1.47').phase, 'idle')
  assert.equal(
    restoreWebUpdateState(
      parseSavedWebUpdateState({
        phase: 'restarting',
        target_version: '0.1.47',
      }),
      '0.1.47',
    ).phase,
    'idle',
  )
  assert.match(
    restoreWebUpdateState(
      parseSavedWebUpdateState({
        phase: 'restarting',
        target_version: '0.1.47',
      }),
      '0.1.46',
    ).error,
    /instead of 0\.1\.47/,
  )
  assert.match(
    restoreWebUpdateState(
      parseSavedWebUpdateState({ phase: 'updating' }),
      '0.1.46',
    ).error,
    /interrupted/,
  )
  assert.equal(
    restoreWebUpdateState(parseSavedWebUpdateState([]), '0.1.46').phase,
    'idle',
  )
})

test('the owner check explains identity headers stripped behind a trusted proxy', () => {
  const config = {
    trustedProxySecret: 'backend-proof',
    trustedProxyUserEmailHeader: 'x-oore-user-email',
    upstreamTrustedProxySecret: '',
    upstreamTrustedProxySecretHeader: 'x-oore-web-trusted-proxy-secret',
  }
  const request = (headers) =>
    new Request('http://127.0.0.1:4173/__oore_web_update', { headers })
  const identity = { 'x-oore-user-email': 'owner@example.com' }

  assert.match(
    ownerCheckFailureReason(request(identity), 401, config),
    /upstream trusted proxy secret/,
  )
  const withUpstream = { ...config, upstreamTrustedProxySecret: 'edge-proof' }
  assert.match(
    ownerCheckFailureReason(request({}), 401, withUpstream),
    /did not send the x-oore-user-email header/,
  )
  assert.match(
    ownerCheckFailureReason(
      request({ ...identity, 'x-oore-web-trusted-proxy-secret': 'wrong' }),
      401,
      withUpstream,
    ),
    /without a matching x-oore-web-trusted-proxy-secret/,
  )
  assert.match(
    ownerCheckFailureReason(request(identity), 401, {
      ...config,
      trustedProxySecret: '',
    }),
    /Sign in again/,
  )
  assert.match(
    ownerCheckFailureReason(request(identity), 500, config),
    /HTTP 500/,
  )
})

test('SSE requests are recognised so they skip the idle timeout', () => {
  assert.equal(isEventStreamRequest('/v1/events'), true)
  assert.equal(isEventStreamRequest('/v1/builds/b1/logs/stream'), true)
  assert.equal(isEventStreamRequest('/v1/projects', 'text/event-stream'), true)
  assert.equal(isEventStreamRequest('/v1/builds/b1/logs'), false)
  assert.equal(isEventStreamRequest('/v1/builds', 'application/json'), false)
})

const REPO = 'oore-ci/oore.build'

function installedFrontend(version, channel) {
  return { version, channel, github_repo: REPO }
}

test('frontend updates switch channel only when asked', () => {
  const installed = installedFrontend('0.1.47', 'stable')
  const target = parseVersion('0.1.48-alpha.1')
  assert.throws(
    () => validateManagedUpdateTransition(installed, target, 'alpha', REPO),
    /stay on the recorded stable channel; pass --switch-channel to move this frontend to the alpha channel/,
  )
  validateManagedUpdateTransition(installed, target, 'alpha', REPO, true)
})

test('frontend channel switches never downgrade', () => {
  assert.throws(
    () =>
      validateManagedUpdateTransition(
        installedFrontend('0.1.47', 'stable'),
        parseVersion('0.1.47-alpha.3'),
        'alpha',
        REPO,
        true,
      ),
    /cannot downgrade from 0.1.47 to 0.1.47-alpha.3/,
  )
  assert.throws(
    () =>
      validateManagedUpdateTransition(
        installedFrontend('0.1.48-alpha.1', 'alpha'),
        parseVersion('0.1.47'),
        'stable',
        REPO,
        true,
      ),
    /cannot downgrade/,
  )
})

test('frontend updates promote a prerelease to its stable release without a switch', () => {
  validateManagedUpdateTransition(
    installedFrontend('0.1.48-alpha.3', 'alpha'),
    parseVersion('0.1.48'),
    'stable',
    REPO,
  )
})

test('update arguments only switch channel with an explicit channel', () => {
  assert.deepEqual(
    parseUpdateArgs(['--channel', 'alpha', '--switch-channel']),
    {
      channel: 'alpha',
      repo: process.env.OORE_GITHUB_REPO || '',
      switchChannel: true,
      check: false,
      force: false,
    },
  )
  assert.throws(
    () => parseUpdateArgs(['--switch-channel']),
    /--switch-channel requires --channel/,
  )
})

test('the update changelog covers every release since the installed version', () => {
  const entry = (version) => ({
    version,
    tag: `v${version}`,
    published_at: '2026-10-22T00:00:00Z',
    release_name: `v${version}`,
    release_notes: `notes for ${version}`,
    release_url: `https://github.com/oore-ci/oore.build/releases/tag/v${version}`,
  })
  const history = {
    schema_version: 1,
    channel: 'alpha',
    releases: [
      entry('0.1.47-alpha.13'),
      entry('0.1.47-alpha.12'),
      entry('0.1.47-alpha.11'),
      entry('0.1.47-alpha.10'),
      { version: 'not-a-version' },
    ],
  }
  const since = releasesSinceInstalled(
    history,
    parseVersion('0.1.47-alpha.11'),
    parseVersion('0.1.47-alpha.13'),
    'oore-ci/oore.build',
  )
  assert.deepEqual(
    since.releases.map((release) => release.version),
    ['0.1.47-alpha.13', '0.1.47-alpha.12'],
  )
  assert.equal(since.releases[1].release_notes, 'notes for 0.1.47-alpha.12')
  assert.equal(
    since.compare_url,
    'https://github.com/oore-ci/oore.build/compare/v0.1.47-alpha.11...v0.1.47-alpha.13',
  )

  // An index newer than the offered release does not leak into the range,
  // and an unpublished installed version gets no compare link.
  const unpublished = releasesSinceInstalled(
    history,
    parseVersion('0.1.47-alpha.9'),
    parseVersion('0.1.47-alpha.12'),
    'oore-ci/oore.build',
  )
  assert.deepEqual(
    unpublished.releases.map((release) => release.version),
    ['0.1.47-alpha.12', '0.1.47-alpha.11', '0.1.47-alpha.10'],
  )
  assert.equal(unpublished.compare_url, null)
  assert.deepEqual(
    releasesSinceInstalled(
      null,
      parseVersion('0.1.0'),
      parseVersion('0.1.1'),
      'o/r',
    ).releases,
    [],
  )
})

test('a pinned release installs that exact version from its GitHub release', () => {
  const release = pinnedReleaseManifest('alpha', REPO, 'v0.1.50-alpha.8')
  assert.equal(release.tag, 'v0.1.50-alpha.8')
  assert.equal(release.version, '0.1.50-alpha.8')
  assert.equal(
    release.download_base_url,
    `https://github.com/${REPO}/releases/download/v0.1.50-alpha.8`,
  )
})

test('a pinned release must be on the requested channel', () => {
  assert.throws(
    () => pinnedReleaseManifest('stable', REPO, '0.1.50-alpha.8'),
    /not on the stable channel/,
  )
  assert.throws(() => pinnedReleaseManifest('alpha', REPO, 'latest'))
})

test('parseCommand handles top-level version and help flags before serve defaults', () => {
  assert.deepEqual(parseCommand(['--version']), {
    command: 'version',
    args: [],
  })
  assert.deepEqual(parseCommand(['-V']), { command: 'version', args: [] })
  assert.deepEqual(parseCommand(['--help']), { command: 'help', args: [] })
  assert.deepEqual(parseCommand(['-h']), { command: 'help', args: [] })
  assert.deepEqual(parseCommand(['--listen', '127.0.0.1:4173']), {
    command: 'serve',
    args: ['--listen', '127.0.0.1:4173'],
  })
  assert.deepEqual(parseCommand(['status', '--json']), {
    command: 'status',
    args: ['--json'],
  })
})

test('resolveAssetPath and serveSpa return 404 instead of crashing on malformed percent-encoding', () => {
  const directory = mkdtempSync(join(tmpdir(), 'oore-spa-malformed-'))
  try {
    writeFileSync(join(directory, 'index.html'), '<!doctype html>')
    assert.equal(resolveAssetPath(directory, '/%E0%A4%A'), null)
    const response = serveSpa(directory, '/%E0%A4%A', 'text/html', '')
    assert.equal(response.status, 404)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('getWebUpdateStatus caches release checks for 30s and resets on clearWebUpdateStatusCache', async () => {
  clearWebUpdateStatusCache()
  try {
    let nowMs = 1_000_000
    let releaseCalls = 0
    let historyCalls = 0
    const deps = {
      now: () => nowMs,
      fetchRelease: async () => {
        releaseCalls += 1
        return {
          release: {
            tag: 'v0.1.47-alpha.1',
            release_name: 'v0.1.47-alpha.1',
            release_notes: 'Notes',
            release_url: `https://github.com/${REPO}/releases/tag/v0.1.47-alpha.1`,
          },
          latest: parseVersion('0.1.47-alpha.1'),
        }
      },
      fetchHistory: async () => {
        historyCalls += 1
        return { schema_version: 1, channel: 'alpha', releases: [] }
      },
    }
    const query = new URLSearchParams(
      `current=0.1.46&channel=alpha&repo=${REPO}`,
    )

    const first = await getWebUpdateStatus(
      { phase: 'idle', error: null, log_path: null },
      query,
      deps,
    )
    assert.equal(first.update_available, true)
    assert.equal(first.latest_version, '0.1.47-alpha.1')
    assert.equal(releaseCalls, 1)
    assert.equal(historyCalls, 1)

    nowMs += 10_000
    const cached = await getWebUpdateStatus(
      { phase: 'failed', error: 'stale attempt', log_path: null },
      query,
      deps,
    )
    assert.equal(cached.phase, 'failed')
    assert.equal(cached.error, 'stale attempt')
    assert.equal(releaseCalls, 1)
    assert.equal(historyCalls, 1)

    nowMs += 25_000
    await getWebUpdateStatus(
      { phase: 'idle', error: null, log_path: null },
      query,
      deps,
    )
    assert.equal(releaseCalls, 2)
    assert.equal(historyCalls, 2)

    clearWebUpdateStatusCache()
    await getWebUpdateStatus(
      { phase: 'idle', error: null, log_path: null },
      query,
      deps,
    )
    assert.equal(releaseCalls, 3)
    assert.equal(historyCalls, 3)
  } finally {
    clearWebUpdateStatusCache()
  }
})

test('webUpdateConflictReason blocks concurrent updates and pending restarts', () => {
  assert.ok(webUpdateConflictReason('updating'))
  assert.ok(webUpdateConflictReason('restarting'))
  assert.equal(webUpdateConflictReason('idle'), null)
  assert.equal(webUpdateConflictReason('failed'), null)
})
