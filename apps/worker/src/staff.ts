export const STAFF_PERMISSIONS = ['payments.review', 'content.manage'] as const;
export type StaffPermission = (typeof STAFF_PERMISSIONS)[number];
export type StaffRole = 'admin' | 'sub_admin';

export type StaffActor = {
  userId: number;
  telegramId: number;
  role: StaffRole;
  permissions: StaffPermission[];
  name: string;
  username: string | null;
};

type StaffEnv = {
  DB: D1Database;
  SUPER_ADMIN_TELEGRAM_ID?: string;
};

const permissionSet = new Set<string>(STAFF_PERMISSIONS);

export function parseStaffPermissions(value: unknown): StaffPermission[] {
  let raw: unknown = value;
  if (typeof value === 'string') {
    try { raw = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(raw)) return [];
  const unique = new Set<StaffPermission>();
  for (const entry of raw) {
    if (typeof entry === 'string' && permissionSet.has(entry)) unique.add(entry as StaffPermission);
  }
  return STAFF_PERMISSIONS.filter((permission) => unique.has(permission));
}

export function normalizeStaffPermissions(role: StaffRole, value: unknown): StaffPermission[] {
  if (role === 'admin') return [...STAFF_PERMISSIONS];
  return parseStaffPermissions(value);
}

export function staffHasPermission(actor: Pick<StaffActor, 'role' | 'permissions'> | null | undefined, permission: StaffPermission): boolean {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  return actor.permissions.includes(permission);
}

export function staffIsAdmin(actor: Pick<StaffActor, 'role'> | null | undefined): boolean {
  return actor?.role === 'admin';
}

export async function loadStaffActor(env: StaffEnv, userId: number): Promise<StaffActor | null> {
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  const user = await env.DB.prepare(`SELECT id, telegram_id, first_name, username, web_username, status
    FROM users WHERE id = ?`).bind(userId).first<{
      id: number; telegram_id: number; first_name: string; username: string | null; web_username: string | null; status: string;
    }>();
  if (!user || user.status !== 'active' || !Number.isSafeInteger(user.telegram_id) || user.telegram_id <= 0) return null;
  const name = user.web_username || (user.username ? `@${user.username}` : user.first_name) || 'Staff';
  if (env.SUPER_ADMIN_TELEGRAM_ID && String(user.telegram_id) === env.SUPER_ADMIN_TELEGRAM_ID) {
    return { userId: user.id, telegramId: user.telegram_id, role: 'admin', permissions: [...STAFF_PERMISSIONS], name, username: user.username };
  }
  const row = await env.DB.prepare(`SELECT role, permissions, active FROM staff_members WHERE telegram_id = ?`)
    .bind(user.telegram_id)
    .first<{ role: string; permissions: string; active: number }>();
  if (!row || row.active !== 1) return null;
  // Only the environment owner is a full admin. A stray admin row is treated as
  // restricted staff so a database edit cannot silently create a second owner.
  const role: StaffRole = 'sub_admin';
  return {
    userId: user.id,
    telegramId: user.telegram_id,
    role,
    permissions: normalizeStaffPermissions(role, row.permissions),
    name,
    username: user.username,
  };
}
