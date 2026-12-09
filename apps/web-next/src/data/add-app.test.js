import { expect, test } from 'bun:test'
import {
  addAppRefusal,
  addsFromFolder,
  appRequest,
  askedToAdd,
  folderName,
} from './add-app'

test('a Local Only install adds apps from a folder', () => {
  expect(addsFromFolder({ runtime_mode: 'local' })).toBe(true)
  expect(addsFromFolder({ runtime_mode: 'remote' })).toBe(false)
  expect(addsFromFolder(undefined)).toBe(false)
})

test('an app is named after its folder', () => {
  expect(folderName('/Users/you/code/my_app')).toBe('my_app')
  expect(folderName(' /Users/you/code/my_app/ ')).toBe('my_app')
  expect(folderName('')).toBe('')
})

test('the request names a folder or a repository, never both', () => {
  const asked = {
    folder: true,
    path: ' /Users/you/code/my_app ',
    repositoryId: 'repo-1',
    name: ' My app ',
    branch: ' ',
  }
  expect(appRequest(asked)).toEqual({
    name: 'My app',
    default_branch: undefined,
    local_repository_path: '/Users/you/code/my_app',
  })
  expect(appRequest({ ...asked, folder: false, branch: 'develop' })).toEqual({
    name: 'My app',
    default_branch: 'develop',
    repository_id: 'repo-1',
  })
  expect(appRequest({ ...asked, path: ' ' })).toBeUndefined()
  expect(appRequest({ ...asked, name: '' })).toBeUndefined()
})

test("a refused path reads as the form's field", () => {
  const cause = {
    error: 'local_repository_path must be an absolute path',
    code: 'invalid_input',
  }
  expect(addAppRefusal(cause)).toBe('The path must be an absolute path')
  expect(addAppRefusal(new Error('offline'))).toBe('Could not add the app')
})

test('the address setup opens asks to add the app’s folder', () => {
  expect(askedToAdd({ openCreate: '1', repo: '/Users/you/code/my_app' })).toBe(
    '/Users/you/code/my_app',
  )
  expect(askedToAdd({ openCreate: '1' })).toBe('')
  expect(askedToAdd({ repo: '/Users/you/code/my_app' })).toBeUndefined()
  expect(askedToAdd({})).toBeUndefined()
})
