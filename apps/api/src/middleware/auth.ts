import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { unauthorized } from '../lib/errors.js';
import type { AuthContext, Role } from '../types.js';

export const JWT_ISSUER = 'querypilot-api';
export const JWT_AUDIENCE = 'querypilot-web';

interface TokenClaims {
  sub: string;
  tid: string;
  role: Role;
}

export function signToken(auth: AuthContext, secret: string, expiresIn: string): string {
  const claims: Omit<TokenClaims, 'sub'> = { tid: auth.tenantId, role: auth.role };
  return jwt.sign(claims, secret, {
    algorithm: 'HS256',
    subject: auth.userId,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: expiresIn as jwt.SignOptions['expiresIn'],
  });
}

export function requireAuth(secret: string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
    if (!token) {
      next(unauthorized());
      return;
    }
    try {
      const payload = jwt.verify(token, secret, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      if (
        typeof payload !== 'object' ||
        typeof payload.sub !== 'string' ||
        typeof payload.tid !== 'string' ||
        (payload.role !== 'admin' && payload.role !== 'analyst')
      ) {
        next(unauthorized('Invalid token'));
        return;
      }
      req.auth = { userId: payload.sub, tenantId: payload.tid, role: payload.role };
      next();
    } catch {
      next(unauthorized('Invalid or expired token'));
    }
  };
}

/** For handlers mounted behind requireAuth. */
export function authOf(req: Request): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
