/**
 * Idempotent RBAC sync for an existing database (V3.4). Applies the same permission and system-role upserts as the
 * development seed (prisma/seed/index.ts), without touching users, sessions, customers, orders, or financial records.
 * Run: npm run rbac:sync
 */
import { PrismaClient } from '@prisma/client';
import { PERMISSION_DESCRIPTIONS, SYSTEM_ROLES, type PermissionCode } from '../src/lib/rbac';

const db = new PrismaClient();

async function main() {
  const permRows = new Map<string, string>();
  for (const [code, description] of Object.entries(PERMISSION_DESCRIPTIONS)) {
    const p = await db.permission.upsert({ where: { code }, update: { description }, create: { code, description } });
    permRows.set(code, p.id);
  }
  const allCodes = [...permRows.keys()] as PermissionCode[];
  let granted = 0;
  for (const [name, def] of Object.entries(SYSTEM_ROLES)) {
    const role = await db.role.upsert({
      where: { name },
      update: { nameAr: def.nameAr, isSystem: true },
      create: { name, nameAr: def.nameAr, isSystem: true },
    });
    const codes = def.permissions === 'ALL' ? allCodes : def.permissions;
    for (const code of codes) {
      const permissionId = permRows.get(code);
      if (!permissionId) throw new Error(`Unknown permission in SYSTEM_ROLES: ${code}`);
      const before = await db.rolePermission.findUnique({ where: { roleId_permissionId: { roleId: role.id, permissionId } } });
      if (!before) granted += 1;
      await db.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId } },
        update: {},
        create: { roleId: role.id, permissionId },
      });
    }
  }
  console.log(`[rbac:sync] permissions: ${permRows.size}, new role grants: ${granted}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
