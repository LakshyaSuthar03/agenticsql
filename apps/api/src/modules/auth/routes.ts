import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config.js';
import { AppError, unauthorized } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { authOf, requireAuth, signToken } from '../../middleware/auth.js';
import { EmailTakenError, type User, type UserRepository } from './repository.js';

const email = z.email().max(254).transform((v) => v.trim().toLowerCase());
// bcrypt only uses the first 72 bytes of a password.
const password = z.string().min(8, 'Password must be at least 8 characters').max(72);

const registerSchema = z.object({
  email,
  password,
  name: z.string().trim().min(1).max(100),
});
const loginSchema = z.object({ email, password: z.string().min(1).max(72) });

// Compared against when the email is unknown, so both paths cost one bcrypt check.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer', 10);

export const toPublicUser = (u: User) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  tenantId: u.tenantId,
  createdAt: u.createdAt.toISOString(),
});

export function authRouter(config: Config, users: UserRepository): Router {
  const router = Router();
  const issue = (user: User) =>
    signToken({ userId: user.id, tenantId: user.tenantId, role: user.role }, config.jwt.secret, config.jwt.expiresIn);

  router.post('/register', async (req, res) => {
    const body = registerSchema.parse(req.body);
    const passwordHash = await bcrypt.hash(body.password, config.bcryptRounds);
    try {
      // v0.1: every self-registered user joins the demo tenant. Tenant comes from
      // server config, never from the request.
      const user = await users.create({
        tenantSlug: config.defaultTenantSlug,
        email: body.email,
        name: body.name,
        passwordHash,
      });
      sendData(res, { user: toPublicUser(user), token: issue(user) }, 201);
    } catch (error) {
      if (error instanceof EmailTakenError) {
        throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
      }
      throw error;
    }
  });

  router.post('/login', async (req, res) => {
    const body = loginSchema.parse(req.body);
    const user = await users.findByEmail(body.email);
    const valid = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }
    sendData(res, { user: toPublicUser(user), token: issue(user) });
  });

  router.get('/me', requireAuth(config.jwt.secret), async (req, res) => {
    const user = await users.findById(authOf(req).userId);
    if (!user) throw unauthorized('User no longer exists');
    sendData(res, { user: toPublicUser(user) });
  });

  return router;
}
