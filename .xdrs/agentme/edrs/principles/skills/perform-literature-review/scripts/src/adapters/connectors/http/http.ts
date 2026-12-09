import type { HttpPort } from '../../../app/ports';

const TIMEOUT_MS = 120_000;

const readLimited = async (
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | undefined> => {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) return undefined;
  const buffer = new Uint8Array(await response.arrayBuffer());
  return buffer.byteLength > maxBytes ? undefined : buffer;
};

// Credential-less GET; redirects are followed only while they stay on https.
export const httpConnector: HttpPort = {
  download: async (url, maxBytes) => {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.url !== '' && !response.url.startsWith('https://')) {
      throw new Error('download redirected away from https; refused');
    }
    const contentType = response.headers.get('content-type') ?? undefined;
    if (response.status !== 200)
      return { status: response.status, contentType, bytes: undefined, tooLarge: false };
    const bytes = await readLimited(response, maxBytes);
    return { status: 200, contentType, bytes, tooLarge: bytes === undefined };
  },
};
