export type Role = 'admin' | 'analyst';

export interface AuthContext {
  userId: string;
  tenantId: string;
  role: Role;
}

declare global {
  namespace Express {
    interface Request {
      /** Set by requireAuth from the verified JWT. Never from client-supplied fields. */
      auth?: AuthContext;
    }
  }
}
