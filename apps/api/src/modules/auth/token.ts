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
  return payload.sub;
}
