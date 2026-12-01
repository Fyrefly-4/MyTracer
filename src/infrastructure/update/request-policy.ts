const REPO_PATH = '/Fyrefly-4/MyTracer'
const RELEASES_PATH = `${REPO_PATH}/releases`
const API_PATH = `/repos${RELEASES_PATH}/latest`
export const GITHUB_LATEST_RELEASE_URL = `https://api.github.com${API_PATH}`
const STABLE_VERSION = '(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)'
export const STABLE_RELEASE_TAG = new RegExp(`^v${STABLE_VERSION}$`)
const RELEASE_ASSET_PATH = new RegExp(`^${RELEASES_PATH}/download/v(${STABLE_VERSION})/([^/]+)$`)

export function releaseDownloadBase(tag: string): string {
  return `https://github.com${RELEASES_PATH}/download/${tag}/`
}

const ASSET_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
])

export function isAllowedUpdaterUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash)
      return false
    if (url.hostname === 'api.github.com') return url.href === GITHUB_LATEST_RELEASE_URL
    if (url.hostname === 'github.com') {
      if (url.search) return false
      const match = RELEASE_ASSET_PATH.exec(url.pathname)
      if (!match) return false
      return match[2] === 'latest.yml' || match[2] === `MyTracer-${match[1]}-x64-setup.exe`
    }
    // Preserve GitHub's existing signed CDN redirect boundary; no arbitrary remote hosts.
    return ASSET_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}
