/**
 * TEST-ONLY verification accounts for authenticated browser verification of the V3.5 Purchase module.
 *
 * Safety:
 * - Refuses to run unless DATABASE_URL is the dedicated isolated test database (b2b_store_test on 127.0.0.1:5440).
 * - Creates only the four accounts below, each labelled as a test account in its name. Nothing is changed for existing
 *   accounts (Owner, Dev Manager, customers, seeded staff). Passwords come from the existing dev-secret helper and are
 *   never printed.
 * - Each role carries only the permissions that the verification scenario needs (least privilege).
 *
 * Run: npx dotenv -e .env.test -- tsx --conditions=react-server scripts/create-verification-accounts.ts
 */
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/passwords';
import { PERMISSION_DESCRIPTIONS, type PermissionCode } from '../src/lib/rbac';
import { assertTestDatabase } from '../tests/setup/testdb';
import { devPassword } from '../prisma/seed/dev-secret';

assertTestDatabase(process.env.DATABASE_URL);
const db = new PrismaClient();

type Account = { phone: string; name: string; role: string; roleAr: string; permissions: PermissionCode[] };

const BASE_ADMIN: PermissionCode[] = ['admin.access'];
export const VERIFICATION_ACCOUNTS: Account[] = [
  {
    phone: '+9647700009101',
    name: 'TEST ACCOUNT - Purchase maker (verification)',
    role: 'VERIFY_PURCHASE_MAKER',
    roleAr: 'اختبار - منشئ مشتريات',
    permissions: [...BASE_ADMIN, 'purchase.view', 'purchase.manage', 'catalog.view', 'inventory.view'],
  },
  {
    phone: '+9647700009102',
    name: 'TEST ACCOUNT - Purchase checker (verification)',
    role: 'VERIFY_PURCHASE_CHECKER',
    roleAr: 'اختبار - مدقق مشتريات',
    permissions: [...BASE_ADMIN, 'purchase.view', 'purchase.approve', 'approval.decide', 'catalog.view', 'inventory.view'],
  },
  {
    phone: '+9647700009103',
    name: 'TEST ACCOUNT - Purchase viewer, restricted (verification)',
    role: 'VERIFY_PURCHASE_VIEWER',
    roleAr: 'اختبار - مشاهد مشتريات',
    permissions: [...BASE_ADMIN, 'purchase.view'],
  },
  {
    phone: '+9647700009104',
    name: 'TEST ACCOUNT - No purchase access (verification)',
    role: 'VERIFY_NO_PURCHASE',
    roleAr: 'اختبار - بدون صلاحيات مشتريات',
    permissions: [...BASE_ADMIN, 'catalog.view'],
  },
];

async function main() {
  const passwordHash = await hashPassword(devPassword());
  const permRows = new Map((await db.permission.findMany({ select: { id: true, code: true } })).map((p) => [p.code, p.id]));
  for (const acc of VERIFICATION_ACCOUNTS) {
    for (const code of acc.permissions) {
      if (!PERMISSION_DESCRIPTIONS[code]) throw new Error(`Unknown permission ${code}`);
    }
    const role = await db.role.upsert({
      where: { name: acc.role },
      update: { nameAr: acc.roleAr, isSystem: false },
      create: { name: acc.role, nameAr: acc.roleAr, isSystem: false },
    });
    for (const code of acc.permissions) {
      const permissionId = permRows.get(code);
      if (!permissionId) throw new Error(`Permission row missing: ${code} (run npm run rbac:sync against the test database)`);
      await db.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId } },
        update: {},
        create: { roleId: role.id, permissionId },
      });
    }
    const user = await db.user.upsert({
      where: { phone: acc.phone },
      update: { fullNameEn: acc.name, passwordHash, status: 'ACTIVE' },
      create: { phone: acc.phone, passwordHash, userType: 'STAFF', status: 'ACTIVE', fullNameEn: acc.name, phoneVerifiedAt: new Date() },
    });
    await db.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId: role.id } },
      update: {},
      create: { userId: user.id, roleId: role.id },
    });
    console.log(`[verify-accounts] ready: ${acc.role} (${acc.permissions.length} permissions)`);
  }
}

main()
  .catch((e) => {
    console.error('[verify-accounts] failed:', e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
