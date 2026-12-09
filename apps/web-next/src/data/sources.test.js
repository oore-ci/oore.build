import { describe, expect, test } from 'bun:test'
import {
  endpoints,
  gitlabBody,
  gitlabHost,
  manage,
  needsAuthorization,
  newSource,
  sourceError,
  sourceLine,
  sourceState,
  sourceTrouble,
} from './sources'

describe('sources', () => {
  test('a source in one line', () => {
    expect(
      sourceLine({ provider: 'gitlab', host_url: 'https://gitlab.acme.dev' }),
    ).toBe('GitLab · gitlab.acme.dev')
    expect(
      sourceLine({ provider: 'local_git', host_url: '/Users/ci/app' }),
    ).toBe('Local folder')
  })

  test('why a source cannot be read', () => {
    const gitlab = { provider: 'gitlab', auth_mode: 'personal_token' }
    expect(sourceTrouble({ ...gitlab, status: 'active' })).toBe(undefined)
    expect(
      sourceTrouble({ ...gitlab, status: 'error', status_reason: 'expired' }),
    ).toBe('Access token expired')
    expect(sourceState({ ...gitlab, status: 'error' })).toBe('bad')
    const oauth = {
      provider: 'gitlab',
      auth_mode: 'oauth_app',
      status: 'inactive',
    }
    expect(sourceTrouble(oauth)).toBe('Not authorized yet')
    expect(sourceState(oauth)).toBe('need')
    expect(needsAuthorization(oauth)).toBe(true)
    expect(needsAuthorization({ ...gitlab, status: 'error' })).toBe(false)
  })

  test('where the provider manages access', () => {
    const app = { provider: 'github', app_slug: 'oore-acme', host_url: '' }
    expect(manage(app, 0)).toEqual({
      title: 'Install on GitHub',
      href: 'https://github.com/apps/oore-acme/installations/new',
    })
    expect(manage(app, 2)?.title).toBe('Manage on GitHub')
    expect(manage({ provider: 'local_git', host_url: '/x' }, 0)).toBe(undefined)
  })

  test('a GitLab host is an origin and nothing more', () => {
    expect(gitlabHost(' https://gitlab.acme.dev/ ')).toBe(
      'https://gitlab.acme.dev',
    )
    expect(gitlabHost('https://gitlab.acme.dev/group')).toBe(undefined)
    expect(gitlabHost('gitlab.acme.dev')).toBe(undefined)
  })

  test('the addresses a provider calls', () => {
    expect(
      endpoints('https://ci.acme.dev/', 'http://localhost').gitlabWebhook,
    ).toBe('https://ci.acme.dev/v1/webhooks/gitlab')
    expect(endpoints(undefined, 'http://localhost:8787').gitlabCallback).toBe(
      'http://localhost:8787/v1/integrations/gitlab/callback',
    )
  })

  test('what connecting needs', () => {
    expect(sourceError(newSource('local_git'), false)).toBe(
      'Add the folder path',
    )
    expect(sourceError(newSource('github'), false)).toBe(
      'Turn on external access in General first',
    )
    expect(sourceError(newSource('github'), true)).toBe(undefined)
    const gitlab = newSource('gitlab')
    expect(sourceError(gitlab, true)).toBe('Add the access token')
    expect(sourceError({ ...gitlab, host: 'gitlab' }, true)).toBe(
      'Use a host like https://gitlab.com',
    )
    expect(gitlabBody({ ...gitlab, token: ' glpat-1 ' })).toEqual({
      host_url: 'https://gitlab.com',
      auth_mode: 'personal_token',
      access_token: 'glpat-1',
      client_id: undefined,
      client_secret: undefined,
    })
  })
})
