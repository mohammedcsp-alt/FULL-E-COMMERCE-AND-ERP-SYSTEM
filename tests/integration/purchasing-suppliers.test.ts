import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { db } from '@/lib/db';
import { AppError } from '@/lib/errors';
import { actorFor, createActiveCustomer, STAFF } from '../helpers/fixtures';
import { makeSku, uniq } from './req-helpers';
import {
  createSupplier,
  getSupplier,
  linkSupplierSku,
  listSuppliers,
  updateSupplier,
} from '@/modules/purchasing/suppliers';

const baseInput = (tag: string) => ({
  nameAr: `مورد ${tag}`,
  nameEn: uniq(`PUR SUP ${tag} `),
  defaultCurrency: 'USD' as const,
  paymentTermsDays: 30,
});

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AppError);
  expect((err as AppError).code).toBe(code);
}

describe('PUR-01 suppliers', () => {
  it('assigns sequential SUP numbers and writes an audit row for each creation', async () => {
    const manager = await actorFor(STAFF.manager);
    const a = await createSupplier(manager, baseInput('A'));
    const b = await createSupplier(manager, baseInput('B'));
    expect(a.supplierNumber).toMatch(/^SUP-\d{6}$/);
    expect(b.supplierNumber).toMatch(/^SUP-\d{6}$/);
    expect(Number(b.supplierNumber.slice(4))).toBeGreaterThan(Number(a.supplierNumber.slice(4)));
    const audit = await db.auditLog.findFirst({ where: { action: 'supplier.create', entityId: a.id } });
    expect(audit?.actorId).toBe(manager.id);
  });

  it('refuses creation to a user without purchase.manage (accountant has view only)', async () => {
    const accountant = await actorFor(STAFF.accountant);
    expect(accountant.permissions.has('purchase.view')).toBe(true);
    expect(accountant.permissions.has('purchase.manage')).toBe(false);
    await expectCode(createSupplier(accountant, baseInput('X')), 'FORBIDDEN');
    const listed = await listSuppliers(accountant, { page: 1, pageSize: 5 });
    expect(Array.isArray(listed.items)).toBe(true);
  });

  it('refuses access to a customer account', async () => {
    const customer = await createActiveCustomer('LEVEL_A');
    const actor = { ...(await actorFor(STAFF.manager)), id: customer.userId, permissions: new Set<string>() };
    await expectCode(createSupplier(actor, baseInput('C')), 'FORBIDDEN');
    await expectCode(listSuppliers(actor, { page: 1, pageSize: 5 }), 'FORBIDDEN');
  });

  it('validates input and rejects an unknown currency or malformed email', async () => {
    const manager = await actorFor(STAFF.manager);
    await expect(createSupplier(manager, { ...baseInput('V'), nameEn: 'x' })).rejects.toBeInstanceOf(ZodError);
    await expect(createSupplier(manager, { ...baseInput('V'), defaultCurrency: 'XYZ' })).rejects.toBeInstanceOf(ZodError);
    await expect(createSupplier(manager, { ...baseInput('V'), email: 'not-an-email' })).rejects.toBeInstanceOf(ZodError);
  });

  it('updates a profile and records before and after values in the audit log', async () => {
    const manager = await actorFor(STAFF.manager);
    const s = await createSupplier(manager, baseInput('U'));
    await updateSupplier(manager, s.id, { paymentTermsDays: 45, status: 'INACTIVE' }, 'terms renegotiated');
    const audit = await db.auditLog.findFirst({ where: { action: 'supplier.update', entityId: s.id }, orderBy: { occurredAt: 'desc' } });
    expect(audit?.before).toMatchObject({ paymentTermsDays: 30, status: 'ACTIVE' });
    expect(audit?.after).toMatchObject({ paymentTermsDays: 45, status: 'INACTIVE' });
    expect(audit?.reason).toBe('terms renegotiated');
  });

  it('links an existing SKU once; re-linking updates the terms instead of duplicating', async () => {
    const manager = await actorFor(STAFF.manager);
    const s = await createSupplier(manager, baseInput('L'));
    const sku = await makeSku({ nameEn: uniq('PUR LINK SKU '), physical: 5 });
    const first = await linkSupplierSku(manager, s.id, { skuId: sku.skuId, leadTimeDays: 7, lastUnitCost: '12.5', lastCurrency: 'USD' });
    const second = await linkSupplierSku(manager, s.id, { skuId: sku.skuId, leadTimeDays: 10, lastUnitCost: '11.2500', lastCurrency: 'USD' });
    expect(second.id).toBe(first.id);
    const detail = await getSupplier(manager, s.id);
    expect(detail.skuLinks).toHaveLength(1);
    expect(detail.skuLinks[0].leadTimeDays).toBe(10);
    expect(detail.skuLinks[0].lastUnitCost?.toFixed(4)).toBe('11.2500');
    const audit = await db.auditLog.findFirst({ where: { action: 'supplier.sku_link.update', entityId: s.id } });
    expect(audit).not.toBeNull();
  });

  it('rejects SKU links for inactive suppliers and for unknown SKUs', async () => {
    const manager = await actorFor(STAFF.manager);
    const s = await createSupplier(manager, baseInput('I'));
    const sku = await makeSku({ nameEn: uniq('PUR INACT SKU '), physical: 5 });
    await updateSupplier(manager, s.id, { status: 'INACTIVE' });
    await expectCode(linkSupplierSku(manager, s.id, { skuId: sku.skuId, leadTimeDays: 1 }), 'CONFLICT');
    const active = await createSupplier(manager, baseInput('K'));
    await expectCode(linkSupplierSku(manager, active.id, { skuId: '00000000-0000-4000-8000-000000000000', leadTimeDays: 1 }), 'NOT_FOUND');
  });

  it('finds suppliers by number and by English name', async () => {
    const manager = await actorFor(STAFF.manager);
    const name = uniq('PUR FIND ');
    const s = await createSupplier(manager, { ...baseInput('F'), nameEn: name });
    const byNumber = await listSuppliers(manager, { q: s.supplierNumber, page: 1, pageSize: 25 });
    expect(byNumber.items.map((i) => i.id)).toContain(s.id);
    const byName = await listSuppliers(manager, { q: name, page: 1, pageSize: 25 });
    expect(byName.items.map((i) => i.id)).toContain(s.id);
  });
});
