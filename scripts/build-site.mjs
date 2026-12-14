import { spawnSync } from 'node:child_process'
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = fileURLToPath(new URL('../', import.meta.url))
const { values } = parseArgs({ options: {
  out: { type: 'string', default: 'site-dist' },
  'skip-release-fetch': { type: 'boolean' }
} })
const output = resolve(values.out)
const source = join(root, 'docs/images')
const images = join(output, 'images')
const repo = 'minipaper/photokkumi'
const releases = 'https://github.com/' + repo + '/releases'
const fallback = { url: releases + '/latest', label: '최신 버전 확인하기', meta: '' }

async function latestRelease() {
  if (values['skip-release-fetch']) return fallback
  try {
    const headers = { Accept: 'application/vnd.github+json' }
    if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN
    const response = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
      headers, signal: AbortSignal.timeout(10000), redirect: 'error'
    })
    if (!response.ok) throw new Error('GitHub HTTP ' + response.status)
    const { draft, prerelease, tag_name: tag, assets } = await response.json()
    if (draft !== false || prerelease !== false || !/^v\d+\.\d+\.\d+$/.test(tag)) {
      throw new Error('Expected a published stable release')
    }
    const name = 'PhotoKkumi-Setup-' + tag.slice(1) + '.exe'
    const url = releases + '/download/' + tag + '/' + name
    const asset = assets.find(item => item.name === name && item.browser_download_url === url)
    if (!Number.isSafeInteger(asset?.size) || asset.size <= 0) throw new Error('Missing matching installer')
    return { url, label: 'Windows용 무료 다운로드', meta: ' · ' + tag + ' · ' + (asset.size / 1e6).toFixed(1) + ' MB' }
  } catch (error) {
    console.warn('Using release page:', error.message)
    return fallback
  }
}

const webp = spawnSync('cwebp', ['-version']).status === 0
if (!webp) console.warn('cwebp unavailable, using PNG')
function variants(input, name, width) {
  if (!webp || name.startsWith('demoire-')) return []
  const widths = [...new Set([Math.min(width, 640), Math.min(width, 1280), Math.min(width, 1600)])].sort((a, b) => a - b)
  const results = []
  for (const size of widths) {
    const file = name.replace(/\.png$/, '-' + size + '.webp')
    const encoded = spawnSync('cwebp', ['-quiet', '-q', '86', '-resize', String(size), '0', input, '-o', join(images, file)])
    if (encoded.status !== 0) {
      console.warn('Using PNG for', name)
      return []
    }
    results.push({ path: './images/' + file, descriptor: './images/' + file + ' ' + size + 'w' })
  }
  return results
}

await mkdir(images, { recursive: true })
await cp(join(root, 'site'), output, { recursive: true })
await cp(join(root, 'build/icon.png'), join(output, 'icon.png'))
await mkdir(join(output, 'fonts/suit'), { recursive: true })
for (const fontFile of ['SUIT-Regular.woff2', 'SUIT-Bold.woff2', 'OFL.txt']) {
  await cp(join(root, 'src/renderer/public/fonts/suit', fontFile), join(output, 'fonts/suit', fontFile))
}
let html = await readFile(join(root, 'site/index.html'), 'utf8')
if (webp && spawnSync('cwebp', ['-quiet', '-resize', '96', '0', join(output, 'icon.png'),
  '-o', join(output, 'icon.webp')]).status === 0) {
  html = html.replaceAll('./icon.png', './icon.webp')
}

const files = (await readdir(source)).filter(name => name.endsWith('.png'))
const referenced = new Set()
for (const [, name] of html.matchAll(/(?:src|href)="\.\/images\/([^"]+)"/g)) referenced.add(name)
for (const [, name] of html.matchAll(/photokkumi\/images\/([^"]+)/g)) referenced.add(name)
for (const name of referenced) {
  if (!files.includes(name)) throw new Error('Missing screenshot: ' + name)
}

for (const name of referenced) {
  const input = join(source, name)
  const png = await readFile(input)
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const sources = variants(input, name, width)
  const keepPng = !sources.length || html.includes('photokkumi/images/' + name + '"')
  if (keepPng) {
    await cp(input, join(images, name))
  }

  // Rewrite full-size image links (href="./images/<name>.png") to the sharpest generated WebP unless PNG is kept.
  if (sources.length && !keepPng) {
    const largest = sources[sources.length - 1].path
    html = html.replaceAll('href="./images/' + name + '"', 'href="' + largest + '"')
  }

  // Upgrade <img ... src="./images/<name>" ...> while preserving any explicit sizes="..." attribute in HTML.
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const imgPattern = new RegExp(`<img\\b[^>]*\\bsrc="\\./images/${escaped}"[^>]*>`, 'g')
  html = html.replace(imgPattern, tag => {
    const hasSizes = /\bsizes=/.test(tag)
    const hasWidth = /\bwidth=/.test(tag)
    const hasHeight = /\bheight=/.test(tag)
    const defaultSizes = name === 'thumb-result.png' ? '(max-width: 900px) 92vw, 520px' : '(max-width: 960px) 92vw, 660px'
    const dims = (hasWidth ? '' : ' width="' + width + '"') + (hasHeight ? '' : ' height="' + height + '"')
    if (sources.length) {
      const fallbackSrc = sources[Math.min(1, sources.length - 1)].path
      const srcset = sources.map(item => item.descriptor).join(', ')
      const sizeAttr = hasSizes ? '' : ' sizes="' + defaultSizes + '"'
      return tag.replace('src="./images/' + name + '"', 'src="' + fallbackSrc + '" srcset="' + srcset + '"' + sizeAttr + dims)
    }
    return tag.replace('src="./images/' + name + '"', 'src="./images/' + name + '"' + dims)
  })
}

const release = await latestRelease()
html = html.replaceAll('__RELEASE_URL__', release.url)
  .replaceAll('__RELEASE_LABEL__', release.label)
  .replaceAll('__RELEASE_META__', release.meta)
await writeFile(join(output, 'index.html'), html)
console.log('Built', output, release.url)
