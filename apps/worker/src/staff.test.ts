import { describe, expect, it } from 'vitest';
import { loadStaffActor, normalizeStaffPermissions, parseStaffPermissions, staffHasPermission, staffIsAdmin } from './staff';

describe('staff permissions', () => {
  it('keeps only supported permissions, removes duplicates and uses canonical order', () => {
    expect(parseStaffPermissions('["content.manage","payments.review","content.manage","root"]')).toEqual([
      'payments.review',
      'content.manage',
    ]);
    expect(parseStaffPermissions('not json')).toEqual([]);
    expect(parseStaffPermissions(['content.manage'])).toEqual(['content.manage']);
  });

  it('gives the owner every permission and treats restricted rows as sub admin', () => {
    expect(normalizeStaffPermissions('admin', [])).toEqual(['payments.review', 'content.manage']);
    expect(normalizeStaffPermissions('sub_admin', ['content.manage'])).toEqual(['content.manage']);
  });

  it('denies by default and never treats a sub admin as the owner', () => {
    expect(staffHasPermission(null, 'payments.review')).toBe(false);
    expect(staffHasPermission({ role: 'sub_admin', permissions: [] }, 'payments.review')).toBe(false);
    expect(staffHasPermission({ role: 'sub_admin', permissions: ['payments.review'] }, 'payments.review')).toBe(true);
    expect(staffHasPermission({ role: 'sub_admin', permissions: ['payments.review'] }, 'content.manage')).toBe(false);
    expect(staffHasPermission({ role: 'admin', permissions: [] }, 'content.manage')).toBe(true);
    expect(staffIsAdmin({ role: 'sub_admin' })).toBe(false);
    expect(staffIsAdmin({ role: 'admin' })).toBe(true);
  });
});

describe('loadStaffActor', () => {
  function envFor(user: { id: number; telegram_id: number; status?: string } | null, staff: { role: string; permissions: string; active: number } | null, ownerId?: string) {
    const db = {
      prepare(sql: string) {
        const statement = {
          bind: () => statement,
          first: async () => {
            if (sql.includes('FROM users WHERE id = ?')) return user ? { ...user, status: user.status || 'active', first_name: 'Test', username: null, web_username: null } : null;
            if (sql.includes('FROM staff_members WHERE telegram_id = ?')) return staff;
            return null;
          },
        };
        return statement;
      },
    };
    return { DB: db, SUPER_ADMIN_TELEGRAM_ID: ownerId } as never;
  }

  it('grants full access only to the environment owner', async () => {
    const actor = await loadStaffActor(envFor({ id: 1, telegram_id: 9001 }, { role: 'sub_admin', permissions: '[]', active: 1 }, '9001'), 1);
    expect(actor).toMatchObject({ role: 'admin', permissions: ['payments.review', 'content.manage'] });
  });

  it('downgrades a stray admin database row to restricted staff', async () => {
    const actor = await loadStaffActor(envFor({ id: 2, telegram_id: 9002 }, { role: 'admin', permissions: '["content.manage"]', active: 1 }, '9001'), 2);
    expect(actor).toMatchObject({ role: 'sub_admin', permissions: ['content.manage'] });
  });

  it('rejects inactive users, inactive staff and unknown staff', async () => {
    expect(await loadStaffActor(envFor({ id: 3, telegram_id: 9003, status: 'blocked' }, { role: 'sub_admin', permissions: '[]', active: 1 }, '9001'), 3)).toBeNull();
    expect(await loadStaffActor(envFor({ id: 4, telegram_id: 9004 }, { role: 'sub_admin', permissions: '[]', active: 0 }, '9001'), 4)).toBeNull();
    expect(await loadStaffActor(envFor({ id: 5, telegram_id: 9005 }, null, '9001'), 5)).toBeNull();
  });
});
