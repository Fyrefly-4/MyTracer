import { session } from 'electron'
import {
  CancellationToken,
  HttpError,
  type CustomPublishOptions,
  type UpdateInfo
} from 'builder-util-runtime'
import type { AppUpdater } from 'electron-updater'
import {
  parseUpdateInfo,
  Provider,
  type ProviderRuntimeOptions
} from 'electron-updater/out/providers/Provider.js'
import { UpdatePortError } from '../../application/ports/update'
import { validatePublicRelease } from './release-metadata'
import {
  GITHUB_LATEST_RELEASE_URL,
  STABLE_RELEASE_TAG,
  releaseDownloadBase
} from './request-policy'

type GithubUpdateInfo = UpdateInfo & { readonly tag: string }

export function getUpdaterSession(): Electron.Session {
  return session.fromPartition('electron-updater', { cache: false })
}

async function discoverRelease(signal: AbortSignal): Promise<{ tag: string; notes: string }> {
  const response = await getUpdaterSession().fetch(GITHUB_LATEST_RELEASE_URL, {
    headers: { Accept: 'application/vnd.github+json' },
    credentials: 'omit',
    redirect: 'error',
    signal
  })
  if (response.status === 404) throw new UpdatePortError('unavailable')
  if (response.status === 401) throw new UpdatePortError('authentication')
  if (response.status === 429) throw new UpdatePortError('rate-limited')
  if (response.status === 403) {
    const limited =
      response.headers.get('x-ratelimit-remaining') === '0' ||
      response.headers.has('retry-after') ||
      /rate limit/i.test(await response.text())
    throw new UpdatePortError(limited ? 'rate-limited' : 'authentication')
  }
  if (!response.ok) throw new UpdatePortError('network')

  let release: { tag_name?: unknown; draft?: unknown; prerelease?: unknown; body?: unknown } | null
  try {
    release = await response.json()
  } catch (error) {
    if (signal.aborted) throw error
    throw new UpdatePortError('invalid-metadata')
  }
  if (
    !release ||
    release.draft !== false ||
    release.prerelease !== false ||
    typeof release.tag_name !== 'string' ||
    !STABLE_RELEASE_TAG.test(release.tag_name)
  ) {
    throw new UpdatePortError('invalid-metadata')
  }
  return { tag: release.tag_name, notes: typeof release.body === 'string' ? release.body : '' }
}

// Replace discovery only; NsisUpdater still owns the installer download and handoff.
export class GithubReleaseProvider extends Provider<GithubUpdateInfo> {
  private readonly signal: AbortSignal

  constructor(
    options: CustomPublishOptions,
    _updater: AppUpdater,
    runtimeOptions: ProviderRuntimeOptions
  ) {
    super(runtimeOptions)
    const signal: unknown = options.signal
    if (!(signal instanceof AbortSignal)) throw new UpdatePortError('internal')
    this.signal = signal
  }

  async getLatestVersion(): Promise<GithubUpdateInfo> {
    const { signal } = this
    const { tag, notes } = await discoverRelease(signal)
    if (signal.aborted) throw new UpdatePortError('cancelled')
    const url = new URL('latest.yml', releaseDownloadBase(tag))
    const token = new CancellationToken()
    const cancel = (): void => token.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const raw = await this.httpRequest(url, null, token)
      const info = {
        ...parseUpdateInfo(raw, 'latest.yml', url),
        tag,
        releaseNotes: notes
      }
      validatePublicRelease(info)
      return info
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 404) {
        throw new UpdatePortError('invalid-metadata')
      }
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  resolveFiles(info: GithubUpdateInfo): ReturnType<Provider<GithubUpdateInfo>['resolveFiles']> {
    const { version, file } = validatePublicRelease(info)
    return [{ url: new URL(file.name, releaseDownloadBase(`v${version}`)), info: info.files[0] }]
  }
}
