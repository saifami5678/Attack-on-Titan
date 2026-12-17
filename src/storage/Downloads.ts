/**
 * Fetches large files once and keeps them on this computer, so that later starts need no
 * download. Uses the browser's Cache Storage; where that is missing, files are simply
 * fetched again.
 */
const CACHE_NAME = 'titan-world-materials';

export interface Download {
  url: string;
  /** Size in bytes, to show progress. */
  bytes: number;
  /** Changes whenever the content does. */
  mark: string;
}

async function openCache(): Promise<Cache | null> {
  try {
    return 'caches' in globalThis ? await caches.open(CACHE_NAME) : null;
  } catch {
    return null;
  }
}

/** Reads a response piece by piece, reporting how many bytes have arrived. */
async function readAll(response: Response, expected: number, onProgress: (received: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const result = new Uint8Array(expected);
  const reader = response.body.getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > expected) throw new Error('A downloaded file is larger than expected');
    result.set(value, received);
    received += value.length;
    onProgress(received);
  }
  if (received !== expected) throw new Error('A download stopped early. Please check the internet connection and reload.');
  return result;
}

/** @param onProgress only called while something really has to be downloaded */
export async function download(
  { url, bytes, mark }: Download,
  onProgress: (received: number) => void = () => {},
): Promise<Uint8Array<ArrayBuffer>> {
  const address = `${url}?${mark}`;
  const cache = await openCache();
  const kept = await cache?.match(address);
  if (kept) {
    const data = new Uint8Array(await kept.arrayBuffer());
    if (data.length === bytes) return data;
  }
  const response = await fetch(address);
  if (!response.ok) throw new Error(`Could not load ${url} (status ${response.status})`);
  const data = await readAll(response, bytes, onProgress);
  if (cache) {
    try {
      // Older versions of the same file are of no use any more.
      for (const request of await cache.keys()) {
        if (request.url.split('?')[0] === url) await cache.delete(request);
      }
      await cache.put(address, new Response(data));
    } catch (error) {
      // Without room on the disk the game still works; it only has to fetch the file again.
      console.info('A downloaded file could not be kept:', error);
    }
  }
  return data;
}
