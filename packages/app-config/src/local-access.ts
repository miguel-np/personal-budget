import { createHash, timingSafeEqual } from 'node:crypto';

export const localAccessChallenge = 'Basic realm="Personal Budget", charset="UTF-8"';

export function parseLocalAccessToken(value: string | undefined, magicDnsOrigin: string | undefined): string | undefined {
  if (!value) {
    if (magicDnsOrigin) throw new Error('APP_ACCESS_TOKEN is required with APP_MAGICDNS_ORIGIN.');
    return undefined;
  }
  if (!/^[a-f0-9]{64}$/.test(value)) {
    throw new Error('APP_ACCESS_TOKEN must contain 64 lowercase hexadecimal characters.');
  }
  return value;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export function acceptsLocalCredential(token: string): (authorization: string | undefined) => boolean {
  const basic = digest(Buffer.from('budget:' + token, 'utf8').toString('base64'));
  const bearer = digest(token);
  return (authorization) => {
    const [scheme, credential, extra] = authorization?.split(' ') ?? [];
    if (!credential || extra !== undefined) return false;
    switch (scheme?.toLowerCase()) {
      case 'basic': return timingSafeEqual(basic, digest(credential));
      case 'bearer': return timingSafeEqual(bearer, digest(credential));
      default: return false;
    }
  };
}
