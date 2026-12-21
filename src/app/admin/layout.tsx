import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { currentLocale, localized } from '@/lib/i18n';
import { getCurrentUser } from '@/lib/session';
import { PERMISSIONS } from '@/lib/rbac';
import { getSalesCounters, type SalesCounterKey } from '@/modules/sales/counters';
import './admin.css';

export const dynamic = 'force-dynamic';

/** `href` is omitted for submodules whose page is not built yet; those render disabled, never as a placeholder page. */
type NavItem = { href?: string; ar: string; en: string; perm?: string; counter?: SalesCounterKey };
type NavGroup = { key: string; ar: string; en: string; items: NavItem[] };

/**
 * V3.4 Sales group (mandatory order from the reference screenshot). Entries link to the authoritative existing page
 * for that submodule; submodules still under construction are disabled until their page exists.
 */
const SALES_GROUP: NavGroup = {
  key: 'sales',
  ar: 'المبيعات',
  en: 'Sales',
  items: [
    { href: '/admin/customers', ar: 'العملاء', en: 'Customers', perm: PERMISSIONS.CUSTOMER_VIEW, counter: 'customersAwaitingApproval' },
    { href: '/admin/sales/analytics', ar: 'التحليلات', en: 'Sales Analytics', perm: PERMISSIONS.REPORT_VIEW },
    { href: '/admin/sales/quotations', ar: 'عروض الأسعار', en: 'Quotations', perm: PERMISSIONS.QUOTATION_VIEW },
    { href: '/admin/orders', ar: 'أوامر البيع', en: 'Sales Orders', perm: PERMISSIONS.ORDER_VIEW, counter: 'salesOrdersRequiringAction' },
    { href: '/admin/sales/delivery-notes', ar: 'إشعارات التسليم', en: 'Delivery Notes', perm: PERMISSIONS.DELIVERY_NOTE_VIEW },
    { href: '/admin/sales/invoices', ar: 'الفواتير', en: 'Sales Invoices', perm: PERMISSIONS.FINANCE_VIEW },
    { href: '/admin/sales/returns', ar: 'المرتجعات', en: 'Sales Returns', perm: PERMISSIONS.RETURN_VIEW },
    { href: '/admin/sales/credit-notes', ar: 'الإشعارات الدائنة', en: 'Credit Notes', perm: PERMISSIONS.CREDIT_NOTE_VIEW, counter: 'creditNotesAwaitingApproval' },
    { href: '/admin/sales/payments', ar: 'مدفوعات العملاء', en: 'Customer Payments', perm: PERMISSIONS.PAYMENT_VIEW },
    { href: '/accounting/shipments', ar: 'محاضر التسليم', en: 'Delivery Records', perm: PERMISSIONS.FINANCE_VIEW },
    { href: '/accounting/shipping-balances', ar: 'أرصدة الشحن', en: 'Shipping Balances', perm: PERMISSIONS.FINANCE_VIEW },
    { href: '/admin/sales/backorders', ar: 'طلبات بانتظار التوريد', en: 'Backorders', perm: PERMISSIONS.BACKORDER_VIEW, counter: 'backordersOpen' },
  ],
};

/**
 * V3.5 Purchases group (approved order, reference screenshot). Only submodules with a built page link out; the rest
 * are shown disabled as 'coming soon' until their page exists. Nothing here is a placeholder page.
 */
const PURCHASES_GROUP: NavGroup = {
  key: 'purchases',
  ar: 'المشتريات',
  en: 'Purchases',
  items: [
    { href: '/admin/purchasing/suppliers', ar: 'الموردون', en: 'Suppliers', perm: PERMISSIONS.PURCHASE_VIEW },
    { href: '/admin/purchasing/orders', ar: 'أوامر الشراء', en: 'Purchase orders', perm: PERMISSIONS.PURCHASE_VIEW },
    { href: '/admin/purchasing/bills', ar: 'فواتير الموردين', en: 'Supplier bills', perm: PERMISSIONS.PURCHASE_VIEW },
    { href: '/admin/purchasing/requests', ar: 'طلبات الشراء', en: 'Purchase requests', perm: PERMISSIONS.PURCHASE_VIEW },
    { href: '/admin/purchasing/rfqs', ar: 'عروض الأسعار للموردين', en: 'RFQs', perm: PERMISSIONS.PURCHASE_VIEW },
    { href: '/admin/purchasing/returns', ar: 'مرتجعات الشراء', en: 'Purchase returns', perm: PERMISSIONS.PURCHASE_VIEW },
    { href: '/admin/purchasing/reorder', ar: 'إعادة الطلب', en: 'Reorder suggestions', perm: PERMISSIONS.PURCHASE_VIEW },
    { ar: 'إعادة الطلب', en: 'Reordering', perm: PERMISSIONS.PURCHASE_VIEW },
    { ar: 'طلبات الشراء', en: 'Purchase Requests', perm: PERMISSIONS.PURCHASE_VIEW },
    { ar: 'طلبات عروض الأسعار', en: 'Requests for Quotation', perm: PERMISSIONS.PURCHASE_VIEW },
    { ar: 'أوامر الشراء', en: 'Purchase Orders', perm: PERMISSIONS.PURCHASE_VIEW },
    { ar: 'فواتير الموردين', en: 'Supplier Invoices', perm: PERMISSIONS.PURCHASE_VIEW },
  ],
};

/**
 * Administration navigation (AD-01), grouped by work area. Each link is shown only when the viewer holds the matching
 * permission (UI hint only; every page and API still enforces the permission). Groups with no visible link are hidden.
 * Groups are native <details> elements, so they collapse and expand without JavaScript.
 */
const GROUPS: NavGroup[] = [
  {
    key: 'operations',
    ar: 'العمليات',
    en: 'Operations',
    items: [
      { href: '/admin/orders', ar: 'الطلبات', en: 'Orders', perm: PERMISSIONS.ORDER_VIEW },
      { href: '/admin/reservations', ar: 'الحجوزات', en: 'Reservations', perm: PERMISSIONS.RESERVATION_VIEW },
      { href: '/admin/inventory', ar: 'المخزون', en: 'Inventory', perm: PERMISSIONS.INVENTORY_VIEW },
      { href: '/admin/inventory/counts', ar: 'جرد المخزون', en: 'Stock counts', perm: PERMISSIONS.INVENTORY_VIEW },
      { href: '/admin/shipping', ar: 'الشحن', en: 'Shipping', perm: PERMISSIONS.SHIPPING_MANAGE },
    ],
  },
  {
    key: 'catalog',
    ar: 'الكتالوج',
    en: 'Catalogue',
    items: [
      { href: '/admin/catalog', ar: 'المنتجات والأصناف', en: 'Products & SKUs', perm: PERMISSIONS.CATALOG_VIEW },
      { href: '/admin/merchandising', ar: 'المنتجات المميزة', en: 'Featured products', perm: PERMISSIONS.CATALOG_VIEW },
      { href: '/admin/categories', ar: 'الفئات والعلامات', en: 'Categories & brands', perm: PERMISSIONS.CATALOG_VIEW },
      { href: '/admin/imports', ar: 'الاستيراد', en: 'Imports', perm: PERMISSIONS.IMPORT_PREVIEW },
    ],
  },
  {
    key: 'customers',
    ar: 'العملاء',
    en: 'Customers',
    items: [{ href: '/admin/customers', ar: 'العملاء والموافقات', en: 'Customers & approvals', perm: PERMISSIONS.CUSTOMER_VIEW }],
  },
  {
    key: 'content',
    ar: 'المحتوى والتقارير',
    en: 'Content & reports',
    items: [
      { href: '/admin/cms', ar: 'المحتوى', en: 'Content (CMS)', perm: PERMISSIONS.CONTENT_EDIT },
      { href: '/admin/reports', ar: 'التقارير', en: 'Reports', perm: PERMISSIONS.REPORT_VIEW },
    ],
  },
  {
    key: 'administration',
    ar: 'الإدارة',
    en: 'Administration',
    items: [
      { href: '/admin/roles', ar: 'الأدوار والموظفون', en: 'Roles & staff', perm: PERMISSIONS.ROLE_MANAGE },
      { href: '/admin/audit', ar: 'سجل التدقيق', en: 'Audit log', perm: PERMISSIONS.AUDIT_VIEW },
      { href: '/admin/settings', ar: 'الإعدادات', en: 'Settings', perm: PERMISSIONS.SETTINGS_MANAGE },
      { href: '/admin/backup', ar: 'النسخ الاحتياطي', en: 'Backup', perm: PERMISSIONS.BACKUP_MANAGE },
      { href: '/admin/integrations', ar: 'التكاملات (WMS)', en: 'Integrations (WMS)', perm: PERMISSIONS.INTEGRATION_VIEW },
    ],
  },
];

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const locale = await currentLocale();
  const user = await getCurrentUser();
  // Staff who still owe MFA (not enrolled, or this session has not passed a code) are sent to enrollment first.
  if (user?.mfaPending) redirect('/account/mfa');
  if (!user || !user.permissions.has(PERMISSIONS.ADMIN_ACCESS)) return <>{children}</>;
  const label = localized(locale, 'قائمة الإدارة', 'Administration menu');
  const groups = [SALES_GROUP, PURCHASES_GROUP, ...GROUPS]
    .map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || user.permissions.has(i.perm)) }))
    .filter((g) => g.items.length > 0);
  const counters = await getSalesCounters(user.permissions);
  return (
    <div className="admin-layout">
      <nav className="admin-nav" aria-label={label}>
        <Link className="admin-nav-home" href="/admin">
          {localized(locale, 'لوحة التحكم', 'Dashboard')}
        </Link>
        {groups.map((g) => (
          <details key={g.key} className="admin-nav-group" open>
            <summary>{localized(locale, g.ar, g.en)}</summary>
            <ul>
              {g.items.map((i) => (
                <li key={`${g.key}-${i.en}`}>
                  {i.href ? (
                    <Link href={i.href}>
                      {localized(locale, i.ar, i.en)}
                      {i.counter && counters[i.counter] ? (
                        <span className="admin-nav-count" aria-label={localized(locale, 'بانتظار الإجراء', 'Needs action')}>
                          {counters[i.counter]}
                        </span>
                      ) : null}
                    </Link>
                  ) : (
                    <span className="admin-nav-disabled" aria-disabled="true">
                      {localized(locale, i.ar, i.en)}
                      <small>{localized(locale, 'قريباً', 'Coming soon')}</small>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </nav>
      <div className="admin-main" style={{ minWidth: 0 }}>
        {children}
      </div>
    </div>
  );
}
