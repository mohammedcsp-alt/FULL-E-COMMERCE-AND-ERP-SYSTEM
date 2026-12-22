import 'server-only';
import { randomBytes } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import type { AccountStatus, Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import type { Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { hashPassword } from '@/lib/passwords';
import { normalizeIraqPhone } from './phone';
import { PERMISSIONS } from '@/lib/rbac';
import type { CurrentUser } from '@/lib/session';

/**
 * CUST-GRID: customer grid service (list, create, edit, archive/restore, CSV import).
 * - Creation never activates an account unless the actor also holds customer.approve (same gate as approval).
 * - Imported rows are always REGISTERED; they must go through the normal approval flow.
 * - Phone (login identifier) is set at creation and is not editable here.
 * - Price levels are changed only through the existing price-level route; this module never edits them.
 * - Business day boundaries use Asia/Baghdad (UTC+03:00, no DST).
 */

export const BAGHDAD_OFFSET = '+03:00';
export const CUSTOMER_COUNTRIES = ['IQ'] as const;
export const CREATABLE_STATUSES = ['REGISTERED', 'APPROVAL_PENDING', 'ACTIVE'] as const;
export const LIST_STATUSES: AccountStatus[] = ['REGISTERED', 'APPROVAL_PENDING', 'ACTIVE', 'REJECTED', 'SUSPENDED'];
export const IMPORT_MAX_ROWS = 500;
const ARCHIVE_MAX_IDS = 100;

const emptyToUndef = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

const optText = (max: number) => z.preprocess(emptyToUndef, z.string().trim().max(max).optional());
const phoneRe = /^\+?[0-9]{7,15}$/;
/** Login phone: normalized to +964 7XXXXXXXXX so it matches how sign-in looks accounts up. */
const loginPhoneField = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const normalized = normalizeIraqPhone(v);
    if (!normalized) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter an Iraqi mobile number, for example 07XXXXXXXXX' });
      return z.NEVER;
    }
    return normalized;
  });
/** Company and contact phones may be landlines, so only the general digit format is enforced. */
const optPhone = z.preprocess(
  emptyToUndef,
  z.string().trim().regex(phoneRe, 'Phone must be 7 to 15 digits, optionally starting with +').optional(),
);
const optEmail = z.preprocess(emptyToUndef, z.string().trim().email().max(160).optional());
const nullableUuid = z.preprocess(emptyToNull, z.string().uuid().nullable().optional());
const coordinate = (min: number, max: number) =>
  z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : Number(v)),
    z.number().min(min).max(max).nullable(),
  );

export const contactInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: optPhone,
  email: optEmail,
  isPrimary: z.boolean().optional().default(false),
});
export type ContactInput = z.infer<typeof contactInputSchema>;

const customerFieldsBase = z.object({
  displayName: z.string().trim().min(2).max(120),
  reference: optText(80),
  categoryId: nullableUuid,
  countryCode: z.enum(CUSTOMER_COUNTRIES).default('IQ'),
  governorateId: nullableUuid,
  companyPhone1: optPhone,
  companyPhone2: optPhone,
  companyEmail: optEmail,
  addressLine: optText(500),
  latitude: coordinate(-90, 90),
  longitude: coordinate(-180, 180),
  notes: optText(1000),
  contacts: z.array(contactInputSchema).max(20).default([]),
});

function fieldRefinements(
  v: { latitude: number | null; longitude: number | null; contacts: { isPrimary?: boolean }[] },
  ctx: z.RefinementCtx,
): void {
  if ((v.latitude === null) !== (v.longitude === null)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['latitude'], message: 'Latitude and longitude must be provided together' });
  }
  if (v.contacts.filter((c) => c.isPrimary).length > 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['contacts'], message: 'Only one primary contact is allowed' });
  }
}

/** Fields shared by create and edit. */
export const customerFieldsSchema = customerFieldsBase.superRefine(fieldRefinements);
export type CustomerFieldsInput = z.infer<typeof customerFieldsSchema>;

export const customerCreateSchema = customerFieldsBase
  .extend({
    phone: loginPhoneField,
    status: z.enum(CREATABLE_STATUSES).default('REGISTERED'),
    priceLevelId: nullableUuid,
  })
  .superRefine((v, ctx) => {
    fieldRefinements(v, ctx);
    if (v.status === 'ACTIVE' && !v.priceLevelId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['priceLevelId'], message: 'Select a price level before activating' });
    }
  });
export type CustomerCreateInput = z.infer<typeof customerCreateSchema>;

export const archiveSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(ARCHIVE_MAX_IDS),
  deleted: z.boolean(),
});

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');
const timeOnly = z.string().regex(/^\d{2}:\d{2}$/, 'Time must be HH:mm');

export const listQuerySchema = z.object({
  view: z.enum(['active', 'deleted']).default('active'),
  q: z.string().trim().max(80).default(''),
  status: z.enum(LIST_STATUSES as [AccountStatus, ...AccountStatus[]]).optional(),
  categoryId: z.string().uuid().optional(),
  dateField: z.enum(['created', 'updated']).default('created'),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  fromTime: timeOnly.optional(),
  toTime: timeOnly.optional(),
  sort: z.enum(['code', 'name', 'status', 'createdAt', 'updatedAt', 'phone']).default('createdAt'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

function requirePerm(actor: CurrentUser, permission: string): void {
  if (!actor.permissions.has(permission)) throw errors.forbidden();
}

function boundary(date: string, time: string | undefined, end: boolean): Date {
  // End boundaries run to the last millisecond of the minute, so "to 17:15" includes everything created during 17:15.
  const hhmm = time ?? (end ? '23:59' : '00:00');
  const ss = end ? '59.999' : '00.000';
  const d = new Date(`${date}T${hhmm}:${ss}${BAGHDAD_OFFSET}`);
  if (Number.isNaN(d.getTime())) throw errors.validation('Invalid date or time');
  return d;
}

/** Date-range predicate in Asia/Baghdad; open-ended when only one side is given. */
export function dateRangeWhere(q: Pick<ListQuery, 'dateField' | 'from' | 'to' | 'fromTime' | 'toTime'>): Prisma.UserWhereInput {
  const field = q.dateField === 'updated' ? 'updatedAt' : 'createdAt';
  if (!q.from && !q.to) return {};
  const range: Prisma.DateTimeFilter = {};
  if (q.from) range.gte = boundary(q.from, q.fromTime, false);
  if (q.to) range.lte = boundary(q.to, q.toTime, true);
  if (range.gte && range.lte && range.gte > range.lte) throw errors.validation('"From" must be before "to"');
  return { [field]: range };
}

function orderFor(sort: ListQuery['sort'], dir: ListQuery['dir']): Prisma.UserOrderByWithRelationInput[] {
  switch (sort) {
    case 'code':
      return [{ customerCode: dir }, { id: 'asc' }];
    case 'name':
      return [{ customerProfile: { displayName: dir } }, { id: 'asc' }];
    case 'status':
      return [{ status: dir }, { id: 'asc' }];
    case 'phone':
      return [{ phone: dir }, { id: 'asc' }];
    case 'updatedAt':
      return [{ updatedAt: dir }, { id: 'asc' }];
    default:
      return [{ createdAt: dir }, { id: 'asc' }];
  }
}

export async function listCustomersForGrid(actor: CurrentUser, query: ListQuery) {
  requirePerm(actor, PERMISSIONS.CUSTOMER_VIEW);
  const searchOr: Prisma.UserWhereInput[] = [];
  if (query.q) {
    searchOr.push({ phone: { contains: query.q } });
    searchOr.push({ customerProfile: { displayName: { contains: query.q, mode: 'insensitive' } } });
    if (/^\d+$/.test(query.q)) searchOr.push({ customerCode: Number(query.q) });
  }
  const where: Prisma.UserWhereInput = {
    userType: 'CUSTOMER',
    deletedAt: query.view === 'deleted' ? { not: null } : null,
    ...(query.status ? { status: query.status } : {}),
    ...(query.categoryId ? { customerProfile: { is: { categoryId: query.categoryId } } } : {}),
    ...(searchOr.length ? { OR: searchOr } : {}),
    ...dateRangeWhere(query),
  };
  const [rows, total] = await Promise.all([
    db.user.findMany({
      where,
      orderBy: orderFor(query.sort, query.dir),
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        customerProfile: { include: { priceLevel: true, category: true, governorate: true } },
        _count: { select: { customerContacts: true } },
      },
    }),
    db.user.count({ where }),
  ]);
  return {
    items: rows.map((u) => {
      const p = u.customerProfile;
      return {
        id: u.id,
        customerCode: u.customerCode,
        phone: u.phone,
        displayName: p?.displayName ?? null,
        status: u.status,
        priceLevel: p?.priceLevel ? { id: p.priceLevel.id, code: p.priceLevel.code, name: p.priceLevel.name } : null,
        category: p?.category ? { id: p.category.id, name: p.category.name } : null,
        countryCode: p?.countryCode ?? 'IQ',
        governorate: p?.governorate ? { id: p.governorate.id, name: p.governorate.nameAr } : null,
        reference: p?.reference ?? null,
        companyPhone1: p?.companyPhone1 ?? null,
        companyPhone2: p?.companyPhone2 ?? null,
        companyEmail: p?.companyEmail ?? null,
        contactsCount: u._count.customerContacts,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        deletedAt: u.deletedAt,
      };
    }),
    total,
  };
}

async function resolveReferences(tx: Tx | typeof db, input: { categoryId?: string | null; governorateId?: string | null }) {
  if (input.categoryId) {
    const c = await tx.customerCategory.findUnique({ where: { id: input.categoryId } });
    if (!c || !c.active) throw errors.validation('Select an active category');
  }
  if (input.governorateId) {
    const g = await tx.governorate.findUnique({ where: { id: input.governorateId } });
    if (!g || !g.active) throw errors.validation('Select an active city');
  }
}

function profileData(input: CustomerFieldsInput) {
  return {
    displayName: input.displayName,
    reference: input.reference ?? null,
    categoryId: input.categoryId ?? null,
    countryCode: input.countryCode,
    governorateId: input.governorateId ?? null,
    companyPhone1: input.companyPhone1 ?? null,
    companyPhone2: input.companyPhone2 ?? null,
    companyEmail: input.companyEmail ?? null,
    addressLine: input.addressLine ?? null,
    latitude: input.latitude,
    longitude: input.longitude,
    notes: input.notes ?? null,
  };
}

async function nextCustomerCode(tx: Tx): Promise<number> {
  const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT nextval('customer_code_seq')::int AS n`;
  if (!row) throw errors.conflict('Could not allocate a customer code');
  return row.n;
}

export async function createCustomer(actor: CurrentUser, input: CustomerCreateInput, ctx: { ip?: string | null } = {}) {
  requirePerm(actor, PERMISSIONS.CUSTOMER_CREATE);
  if (input.status === 'ACTIVE' && !actor.permissions.has(PERMISSIONS.CUSTOMER_APPROVE)) {
    throw errors.forbidden('Activating a customer requires the customer approval permission');
  }
  const existing = await db.user.findUnique({ where: { phone: input.phone }, select: { id: true } });
  if (existing) throw errors.conflict('A user with this phone number already exists');

  let level: { id: string; code: string } | null = null;
  if (input.priceLevelId) {
    const pl = await db.priceLevel.findUnique({ where: { id: input.priceLevelId } });
    if (!pl || !pl.active) throw errors.validation('Select an active price level');
    level = { id: pl.id, code: pl.code };
  }
  await resolveReferences(db, input);

  // Staff-created accounts get an unguessable password; the customer cannot sign in until credentials are issued.
  const passwordHash = await hashPassword(randomBytes(32).toString('base64url'));

  return db.$transaction(async (tx) => {
    const customerCode = await nextCustomerCode(tx);
    const user = await tx.user.create({
      data: {
        phone: input.phone,
        passwordHash,
        userType: 'CUSTOMER',
        status: input.status,
        customerCode,
        fullNameEn: input.displayName.slice(0, 120),
        customerProfile: {
          create: {
            ...profileData(input),
            currentPriceLevelId: level?.id ?? null,
            businessIdentityLocked: input.status === 'ACTIVE',
          },
        },
      },
    });
    if (input.contacts.length) {
      await tx.customerContact.createMany({
        data: input.contacts.map((c) => ({ customerId: user.id, name: c.name, phone: c.phone ?? null, email: c.email ?? null, isPrimary: c.isPrimary ?? false })),
      });
    }
    await tx.accountStatusHistory.create({
      data: { subjectId: user.id, fromStatus: null, toStatus: input.status, reason: 'created from customers grid', actorId: actor.id },
    });
    if (level) {
      await tx.customerPriceAssignment.create({
        data: { customerId: user.id, priceLevelId: level.id, assignedById: actor.id, reason: 'created from customers grid' },
      });
    }
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'customer.create',
      entityType: 'user',
      entityId: user.id,
      before: null,
      after: { customerCode, status: input.status, priceLevel: level?.code ?? null, contacts: input.contacts.length },
      reason: null,
      ip: ctx.ip ?? null,
    });
    return { id: user.id, customerCode };
  });
}

export async function updateCustomer(actor: CurrentUser, customerId: string, input: CustomerFieldsInput, ctx: { ip?: string | null } = {}) {
  requirePerm(actor, PERMISSIONS.CUSTOMER_EDIT_COMMERCIAL);
  await resolveReferences(db, input);
  return db.$transaction(async (tx) => {
    const u = await tx.user.findUnique({ where: { id: customerId }, include: { customerProfile: true } });
    if (!u || u.userType !== 'CUSTOMER' || !u.customerProfile) throw errors.notFound('Customer not found');
    if (u.deletedAt) throw errors.conflict('Restore this customer before editing it');
    const before = {
      displayName: u.customerProfile.displayName,
      reference: u.customerProfile.reference,
      categoryId: u.customerProfile.categoryId,
      governorateId: u.customerProfile.governorateId,
      companyPhone1: u.customerProfile.companyPhone1,
      companyPhone2: u.customerProfile.companyPhone2,
      companyEmail: u.customerProfile.companyEmail,
      addressLine: u.customerProfile.addressLine,
      notes: u.customerProfile.notes,
    };
    await tx.customerProfile.update({ where: { userId: u.id }, data: profileData(input) });
    await tx.customerContact.deleteMany({ where: { customerId: u.id } });
    if (input.contacts.length) {
      await tx.customerContact.createMany({
        data: input.contacts.map((c) => ({ customerId: u.id, name: c.name, phone: c.phone ?? null, email: c.email ?? null, isPrimary: c.isPrimary ?? false })),
      });
    }
    await writeAudit(tx, {
      actorId: actor.id,
      action: 'customer.update',
      entityType: 'user',
      entityId: u.id,
      before,
      after: { ...before, ...profileData(input), contacts: input.contacts.length },
      reason: null,
      ip: ctx.ip ?? null,
    });
    return { id: u.id };
  });
}

/** Full profile for the edit form (customer.view). Phone and price level are returned read-only. */
export async function loadCustomerProfile(actor: CurrentUser, customerId: string) {
  requirePerm(actor, PERMISSIONS.CUSTOMER_VIEW);
  const u = await db.user.findUnique({
    where: { id: customerId },
    include: { customerProfile: { include: { priceLevel: true } }, customerContacts: { orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] } },
  });
  if (!u || u.userType !== 'CUSTOMER' || !u.customerProfile) throw errors.notFound('Customer not found');
  const p = u.customerProfile;
  return {
    id: u.id,
    phone: u.phone,
    customerCode: u.customerCode,
    status: u.status,
    deletedAt: u.deletedAt,
    displayName: p.displayName,
    reference: p.reference ?? '',
    categoryId: p.categoryId ?? '',
    countryCode: p.countryCode,
    governorateId: p.governorateId ?? '',
    companyPhone1: p.companyPhone1 ?? '',
    companyPhone2: p.companyPhone2 ?? '',
    companyEmail: p.companyEmail ?? '',
    addressLine: p.addressLine ?? '',
    latitude: p.latitude === null ? null : Number(p.latitude),
    longitude: p.longitude === null ? null : Number(p.longitude),
    notes: p.notes ?? '',
    priceLevel: p.priceLevel ? { id: p.priceLevel.id, code: p.priceLevel.code, name: p.priceLevel.name } : null,
    contacts: u.customerContacts.map((c) => ({ name: c.name, phone: c.phone ?? '', email: c.email ?? '', isPrimary: c.isPrimary })),
  };
}

/** Moves customers to the deleted view (soft delete) or restores them. Active accounts must be suspended first. */
export async function setCustomersArchived(actor: CurrentUser, input: z.infer<typeof archiveSchema>, ctx: { ip?: string | null } = {}) {
  requirePerm(actor, PERMISSIONS.CUSTOMER_DELETE);
  const ids = [...new Set(input.ids)];
  return db.$transaction(async (tx) => {
    const users = await tx.user.findMany({ where: { id: { in: ids }, userType: 'CUSTOMER' }, select: { id: true, status: true, deletedAt: true } });
    if (users.length !== ids.length) throw errors.notFound('One or more customers were not found');
    if (input.deleted && users.some((u) => u.status === 'ACTIVE')) {
      throw errors.conflict('Suspend active customers before moving them to the deleted view');
    }
    const targets = users.filter((u) => (input.deleted ? u.deletedAt === null : u.deletedAt !== null));
    const now = new Date();
    for (const u of targets) {
      await tx.user.update({ where: { id: u.id }, data: { deletedAt: input.deleted ? now : null } });
      if (input.deleted) await tx.session.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: now } });
      await writeAudit(tx, {
        actorId: actor.id,
        action: input.deleted ? 'customer.archive' : 'customer.restore',
        entityType: 'user',
        entityId: u.id,
        before: { deletedAt: u.deletedAt },
        after: { deletedAt: input.deleted ? now : null },
        reason: null,
        ip: ctx.ip ?? null,
      });
    }
    return { changed: targets.length, skipped: users.length - targets.length };
  });
}

export const importRowSchema = z.object({
  phone: loginPhoneField,
  name: z.string().trim().min(2).max(120),
  reference: optText(80),
  companyPhone1: optPhone,
  companyPhone2: optPhone,
  companyEmail: optEmail,
  addressLine: optText(500),
  notes: optText(1000),
});

/**
 * Imports customers from CSV (columns: phone,name,reference,companyPhone1,companyPhone2,companyEmail,addressLine,notes).
 * All rows are validated first; any invalid row stops the import with no writes. Phones already in the system are skipped.
 */
export async function importCustomersCsv(actor: CurrentUser, csvText: string, ctx: { ip?: string | null } = {}) {
  requirePerm(actor, PERMISSIONS.CUSTOMER_CREATE);
  let records: Record<string, string>[];
  try {
    records = parse(csvText, { columns: (h: string[]) => h.map((c) => c.trim().toLowerCase()), skip_empty_lines: true, trim: true, bom: true });
  } catch {
    throw errors.validation('The CSV file could not be read. Check the column headers and quoting.');
  }
  if (records.length === 0) throw errors.validation('The CSV file has no data rows');
  if (records.length > IMPORT_MAX_ROWS) throw errors.validation(`Import at most ${IMPORT_MAX_ROWS} rows at a time`);

  const rowErrors: { line: number; message: string }[] = [];
  const rows: (z.infer<typeof importRowSchema> & { line: number })[] = [];
  const seen = new Set<string>();
  records.forEach((rec, i) => {
    const line = i + 2; // header is line 1
    const parsed = importRowSchema.safeParse(rec);
    if (!parsed.success) {
      rowErrors.push({ line, message: parsed.error.issues[0]?.message ?? 'Invalid row' });
      return;
    }
    if (seen.has(parsed.data.phone)) {
      rowErrors.push({ line, message: 'Duplicate phone within the file' });
      return;
    }
    seen.add(parsed.data.phone);
    rows.push({ ...parsed.data, line });
  });
  if (rowErrors.length) return { created: 0, skipped: [], errors: rowErrors };

  const existing = await db.user.findMany({ where: { phone: { in: rows.map((r) => r.phone) } }, select: { phone: true } });
  const existingPhones = new Set(existing.map((e) => e.phone));
  const toCreate = rows.filter((r) => !existingPhones.has(r.phone));
  const skipped = rows.filter((r) => existingPhones.has(r.phone)).map((r) => ({ line: r.line, phone: r.phone, message: 'Phone already exists' }));
  if (toCreate.length === 0) return { created: 0, skipped, errors: [] };

  const passwordHash = await hashPassword(randomBytes(32).toString('base64url'));
  const created = await db.$transaction(async (tx) => {
    let n = 0;
    for (const r of toCreate) {
      const customerCode = await nextCustomerCode(tx);
      const user = await tx.user.create({
        data: {
          phone: r.phone,
          passwordHash,
          userType: 'CUSTOMER',
          status: 'REGISTERED',
          customerCode,
          fullNameEn: r.name.slice(0, 120),
          customerProfile: {
            create: {
              displayName: r.name,
              reference: r.reference ?? null,
              companyPhone1: r.companyPhone1 ?? null,
              companyPhone2: r.companyPhone2 ?? null,
              companyEmail: r.companyEmail ?? null,
              addressLine: r.addressLine ?? null,
              notes: r.notes ?? null,
            },
          },
        },
      });
      await tx.accountStatusHistory.create({
        data: { subjectId: user.id, fromStatus: null, toStatus: 'REGISTERED', reason: 'imported from CSV', actorId: actor.id },
      });
      await writeAudit(tx, {
        actorId: actor.id,
        action: 'customer.import',
        entityType: 'user',
        entityId: user.id,
        before: null,
        after: { customerCode, status: 'REGISTERED' },
        reason: null,
        ip: ctx.ip ?? null,
      });
      n += 1;
    }
    return n;
  });
  return { created, skipped, errors: [] };
}
