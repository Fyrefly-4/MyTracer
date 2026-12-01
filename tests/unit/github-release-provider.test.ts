import type { AppUpdater } from 'electron-updater'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import { createClient } from 'electron-updater/out/providerFactory.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { UpdateService } from '../../src/application/update-service'
import { GithubReleaseProvider } from '../../src/infrastructure/update/github-release-provider'

const fetch = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ session: { fromPartition: () => ({ fetch }) } }))

const executor = new ElectronHttpExecutor()
const requestMetadata = vi.spyOn(executor, 'request')
const tag = 'v1.13.0'
const filename = 'MyTracer-1.13.0-x64-setup.exe'
const sha512 = Buffer.alloc(64).toString('base64')
const release = {
  draft: false,
  prerelease: false,
  tag_name: tag,
  body: 'Published release notes',
  assets: [{ browser_download_url: 'https://example.invalid/not-used.exe' }]
}
const metadata = `
version: 1.13.0
files:
  - url: ${filename}
    sha512: ${sha512}
path: ${filename}
sha512: ${sha512}
`

function createProvider(signal = new AbortController().signal): GithubReleaseProvider {
  const provider = createClient(
    { provider: 'custom', updateProvider: GithubReleaseProvider, signal },
    {} as AppUpdater,
    { platform: 'win32', isUseMultipleRangeRequest: false, executor }
  )
  expect(provider).toBeInstanceOf(GithubReleaseProvider)
  return provider as GithubReleaseProvider
}

function createService(currentVersion: string): UpdateService {
  return new UpdateService({
    currentVersion,
    generateId: () => 'test',
    port: {
      check: async (signal) => {
        const info = await createProvider(signal).getLatestVersion()
        return { version: info.version, releaseNotes: String(info.releaseNotes), download: vi.fn() }
      }
    }
  })
}

beforeEach(() => {
  fetch.mockReset().mockImplementation(() => Response.json(release))
  requestMetadata.mockReset().mockResolvedValue(metadata)
})

describe('public update release discovery', () => {
  it('uses only the credential-free REST endpoint and derives tag-scoped file URLs', async () => {
    const { signal } = new AbortController()
    const provider = createProvider(signal)
    const info = await provider.getLatestVersion()
    expect(info).toMatchObject({ tag, version: '1.13.0', releaseNotes: release.body })
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://api.github.com/repos/Fyrefly-4/MyTracer/releases/latest',
      {
        credentials: 'omit',
        headers: { Accept: 'application/vnd.github+json' },
        redirect: 'error',
        signal
      }
    )
    expect(requestMetadata).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        protocol: 'https:',
        hostname: 'github.com',
        path: '/Fyrefly-4/MyTracer/releases/download/v1.13.0/latest.yml'
      }),
      expect.anything()
    )
    const [asset] = provider.resolveFiles(info)
    expect(asset.url.href).toBe(
      `https://github.com/Fyrefly-4/MyTracer/releases/download/${tag}/${filename}`
    )
    expect(asset.info.sha512).toBe(sha512)
  })

  it.each([
    ['1.12.0', { state: 'available', candidate: { version: '1.13.0' } }],
    ['1.13.0', { state: 'upToDate' }],
    ['1.14.0', { state: 'error', error: { code: 'unsupported-version' } }]
  ] as const)('reports the correct check result from %s', async (current, result) => {
    await expect(createService(current).check()).resolves.toMatchObject(result)
  })

  it.each([
    [403, { 'x-ratelimit-remaining': '0' }, '', 'rate-limited'],
    [403, { 'retry-after': '60' }, '', 'rate-limited'],
    [403, {}, 'You have exceeded a secondary rate limit.', 'rate-limited'],
    [429, {}, '', 'rate-limited'],
    [403, {}, 'Forbidden', 'authentication'],
    [404, {}, 'Not found', 'unavailable']
  ] as const)(
    'classifies REST status %s with headers %j and body %j as %s',
    async (status, headers, body, code) => {
      fetch.mockResolvedValueOnce(new Response(body, { status, headers }))
      await expect(createService('1.12.0').check()).resolves.toMatchObject({
        state: 'error',
        error: { code, retryable: true, retryAction: 'check' }
      })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(requestMetadata).not.toHaveBeenCalled()
    }
  )

  it.each([
    { ...release, draft: true },
    { ...release, prerelease: true },
    { ...release, tag_name: 'v1.13.0-rc.1' },
    { ...release, tag_name: 'v1.13.0/latest.yml' },
    { tag_name: tag }
  ])('rejects invalid releases before reading metadata: %j', async (invalid) => {
    fetch.mockResolvedValueOnce(Response.json(invalid))
    await expect(createProvider().getLatestVersion()).rejects.toThrow('invalid-metadata')
    expect(requestMetadata).not.toHaveBeenCalled()
  })

  it('rejects HTML, such as the old releases page, instead of accepting update metadata', async () => {
    fetch.mockResolvedValueOnce(new Response('<html>Release page</html>'))
    await expect(createProvider().getLatestVersion()).rejects.toThrow('invalid-metadata')
    expect(requestMetadata).not.toHaveBeenCalled()
  })

  it('cancels metadata retrieval without falling back to the old web endpoint', async () => {
    const controller = new AbortController()
    requestMetadata.mockImplementationOnce(async (_options, token) =>
      token!.createPromise<string>(() => controller.abort())
    )
    await expect(createProvider(controller.signal).getLatestVersion()).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(requestMetadata.mock.calls[0][1]?.cancelled).toBe(true)
  })

  it('rejects mismatched tag and metadata version, even when the installed version matches', async () => {
    fetch.mockResolvedValueOnce(Response.json({ ...release, tag_name: 'v1.14.0' }))
    await expect(createService('1.13.0').check()).resolves.toMatchObject({
      state: 'error',
      error: { code: 'invalid-metadata' }
    })
  })
})
