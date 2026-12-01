import { afterEach, describe, expect, it, vi } from 'vitest'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import { NsisUpdater } from 'electron-updater'
import { createClient } from 'electron-updater/out/providerFactory.js'
import { GithubReleaseProvider } from '../../src/infrastructure/update/github-release-provider'
import { validatePublicRelease } from '../../src/infrastructure/update/release-metadata'
import { isAllowedUpdaterUrl } from '../../src/infrastructure/update/request-policy'

const fetchRelease = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  session: { fromPartition: () => ({ fetch: fetchRelease }) }
}))

const releaseUrl = 'https://api.github.com/repos/Fyrefly-4/MyTracer/releases/latest'
const metadataUrl = 'https://github.com/Fyrefly-4/MyTracer/releases/download/v0.1.3/latest.yml'
const checksum = Buffer.alloc(64, 7).toString('base64')

afterEach(() => {
  vi.unstubAllEnvs()
  fetchRelease.mockReset()
})
describe('locked public GitHub provider contract (synthetic transport)', () => {
  it.each([undefined, 'synthetic-invalid-token'])(
    'ignores ambient credentials: %s',
    async (token) => {
      for (const name of ['MYTRACER_UPDATE_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'])
        vi.stubEnv(name, token)
      const updater = new NsisUpdater(null, {
        version: '0.1.2',
        name: 'synthetic',
        isPackaged: true,
        appUpdateConfigPath: '',
        userDataPath: '',
        baseCachePath: '',
        whenReady: async () => {},
        relaunch() {},
        quit() {},
        onQuit() {}
      })
      const signal = new AbortController().signal
      const requests: string[] = []
      fetchRelease.mockImplementation(async (url: string, options: RequestInit) => {
        requests.push(url)
        expect(isAllowedUpdaterUrl(url)).toBe(true)
        const headers = new Headers(options.headers)
        expect(headers.has('authorization')).toBe(false)
        expect(headers.has('cookie')).toBe(false)
        expect(options).toMatchObject({ credentials: 'omit', redirect: 'error', signal })
        expect(JSON.stringify(options)).not.toContain('synthetic-invalid-token')
        return Response.json({ tag_name: 'v0.1.3', draft: false, prerelease: false, body: 'Notes' })
      })
      const executor = new ElectronHttpExecutor()
      vi.spyOn(executor, 'request').mockImplementation(async (options) => {
        const url = `${options.protocol}//${options.hostname}${options.path}`
        requests.push(url)
        expect(isAllowedUpdaterUrl(url)).toBe(true)
        expect(Object.keys(options.headers ?? {}).map((key) => key.toLowerCase())).not.toContain(
          'authorization'
        )
        expect(JSON.stringify(options)).not.toContain('synthetic-invalid-token')
        if (url === metadataUrl)
          return `version: 0.1.3\nfiles:\n  - url: MyTracer-0.1.3-x64-setup.exe\n    sha512: ${checksum}\n`
        throw new Error('Unexpected request')
      })
      const provider = createClient(
        { provider: 'custom', updateProvider: GithubReleaseProvider, signal },
        updater,
        {
          platform: 'win32',
          isUseMultipleRangeRequest: false,
          executor
        }
      )
      expect(provider).toBeInstanceOf(GithubReleaseProvider)
      const info = await provider.getLatestVersion()
      expect(validatePublicRelease(info)).toMatchObject({ version: '0.1.3', releaseNotes: 'Notes' })
      const files = provider.resolveFiles(info)
      expect(files).toHaveLength(1)
      expect(files[0].url.href).toBe(
        'https://github.com/Fyrefly-4/MyTracer/releases/download/v0.1.3/MyTracer-0.1.3-x64-setup.exe'
      )
      expect(isAllowedUpdaterUrl(files[0].url.href)).toBe(true)
      expect(provider.fileExtraDownloadHeaders).toBeNull()
      expect(files[0].info.sha512).toBe(checksum)
      expect(requests).toEqual([releaseUrl, metadataUrl])
    }
  )
})
