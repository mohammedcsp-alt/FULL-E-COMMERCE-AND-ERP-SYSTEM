/** Bilingual labels for the supplier forms (server-built, passed to client components). */
export function formLabels(L: (ar: string, en: string) => string) {
  return {
    nameAr: L('الاسم بالعربية', 'Name (Arabic)'),
    nameEn: L('الاسم بالإنجليزية', 'Name (English)'),
    contactName: L('جهة الاتصال', 'Contact person'),
    phone: L('الهاتف', 'Phone'),
    email: L('البريد الإلكتروني', 'Email'),
    address: L('العنوان', 'Address'),
    country: L('الدولة', 'Country'),
    defaultCurrency: L('العملة الافتراضية للشراء', 'Default purchasing currency'),
    paymentTermsDays: L('مدة السداد (أيام)', 'Payment terms (days)'),
    status: L('الحالة', 'Status'),
    active: L('نشط', 'Active'),
    inactive: L('غير نشط', 'Inactive'),
    save: L('حفظ التغييرات', 'Save changes'),
    create: L('إنشاء المورد', 'Create supplier'),
    saved: L('تم الحفظ.', 'Saved.'),
    genericError: L('تعذر حفظ المورد.', 'Could not save the supplier.'),
    skuId: L('معرّف الصنف (SKU)', 'SKU id'),
    supplierSkuCode: L('رمز المورد للصنف', 'Supplier item code'),
    leadTimeDays: L('مدة التوريد (أيام)', 'Lead time (days)'),
    lastUnitCost: L('آخر سعر وحدة', 'Last unit cost'),
    lastCurrency: L('عملة السعر', 'Cost currency'),
    linkSku: L('ربط الصنف', 'Link SKU'),
  };
}
