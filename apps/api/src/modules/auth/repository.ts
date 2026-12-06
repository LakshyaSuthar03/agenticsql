import type { Pool } from '../../db/pool.js';
import type { Role } from '../../types.js';

export interface User {
  id: string;
  tenantId: string;
  email: string;
  name: string;
  role: Role;
  createdAt: Date;
}

export interface UserWithPassword extends User {
  passwordHash: string;
}

export class EmailTakenError extends Error {}

export interface UserRepository {
  findByEmail(email: string): Promise<UserWithPassword | null>;
  findById(id: string): Promise<User | null>;
  /** Throws EmailTakenError if the email exists, or Error if the tenant slug is unknown. */
  create(input: { tenantSlug: string; email: string; name: string; passwordHash: string }): Promise<User>;
}

interface UserRow {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  role: Role;
  created_at: Date;
  password_hash: string;
}

const toUser = (r: UserRow): User => ({
  id: r.id,
  tenantId: r.tenant_id,
  email: r.email,
  name: r.name,
  role: r.role,
  createdAt: r.created_at,
});

export class PgUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async findByEmail(email: string): Promise<UserWithPassword | null> {
    const { rows } = await this.pool.query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
    const row = rows[0];
    return row ? { ...toUser(row), passwordHash: row.password_hash } : null;
  }

  async findById(id: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async create(input: { tenantSlug: string; email: string; name: string; passwordHash: string }) {
    try {
      const { rows } = await this.pool.query<UserRow>(
        `INSERT INTO users (tenant_id, email, name, password_hash)
         SELECT t.id, $2, $3, $4 FROM tenants t WHERE t.slug = $1
         RETURNING *`,
        [input.tenantSlug, input.email, input.name, input.passwordHash],
      );
      if (!rows[0]) throw new Error(`tenant not found: ${input.tenantSlug}`);
      return toUser(rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new EmailTakenError();
      throw error;
    }
  }
}
