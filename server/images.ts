export function imageContentType(data: Buffer): string | null {
  if (data.length < 12) return null
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (/^GIF8[79]a$/.test(data.toString('ascii', 0, 6))) return 'image/gif'
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

const imageLimit = 5 * 1024 * 1024

export class ArtworkDownloadError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function downloadArtwork(url: URL, provider: 'AsianWiki' | 'Wikimedia Commons') {
  try {
    const response = await fetch(url, {
      headers: { Accept: 'image/*', 'User-Agent': 'SceneMap/0.4 (https://github.com/swilcox/kdrama-graph)' },
      redirect: 'manual', signal: AbortSignal.timeout(12_000),
    })
    if (response.status === 403 || response.headers.get('cf-mitigated') === 'challenge') {
      await response.body?.cancel()
      throw new ArtworkDownloadError(`${provider} blocked the image download. Open the image in your browser and upload the saved file.`, 403)
    }
    if (response.status === 429) {
      await response.body?.cancel()
      throw new ArtworkDownloadError(`${provider} is limiting image downloads. Try again later.`, 429)
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new ArtworkDownloadError(`${provider} returned HTTP ${response.status} for this image.`, 502)
    }
    if (Number(response.headers.get('content-length')) > imageLimit) {
      await response.body.cancel()
      throw new ArtworkDownloadError('This image exceeds the 5 MB limit.', 413)
    }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > imageLimit) throw new ArtworkDownloadError('This image exceeds the 5 MB limit.', 413)
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks, size)
    const contentType = imageContentType(data)
    if (!contentType) throw new ArtworkDownloadError(`${provider} did not return a supported image file.`, 422)
    return { data, contentType }
  } catch (error) {
    if (error instanceof ArtworkDownloadError) throw error
    throw new ArtworkDownloadError(`Could not download this ${provider} image. Try again or upload the saved file.`, 502)
  }
}
