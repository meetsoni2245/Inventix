import jwt, { type JwtPayload } from 'jsonwebtoken';

export function verifyTokenSubject(token: string, secret: string): string | undefined {
  let payload: string | JwtPayload;
  try {
    payload = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      ignoreExpiration: false,
    });
  } catch {
    return undefined;
  }

  if (typeof payload !== 'object' || typeof payload.sub !== 'string' || !payload.sub.trim()) {
    return undefined;
  }

  // Require an expiration claim. jsonwebtoken accepts tokens without `exp` even
  // when ignoreExpiration is false, so enforce presence explicitly to ensure
  // no token can be accepted without an expiry.
  if (typeof payload.exp !== 'number') {
    return undefined;
  }

  return payload.sub;
}
