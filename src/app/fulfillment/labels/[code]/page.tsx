import { currentLocale, localized } from '@/lib/i18n';
import { userWithPermission } from '@/lib/page-guards';
import { PERMISSIONS } from '@/lib/rbac';
import { ForbiddenNotice, PageHeader, Card } from '@/components/ui';
import { code128Svg } from '@/lib/code128';
import { scanParcel } from '@/modules/fulfillment/service';
import { getCurrentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

/** Shipping label for one parcel: Code 128 barcode of the parcel code plus readable details. */
export default async function ParcelLabelPage({ params }: { params: Promise<{ code: string }> }) {
  const locale = await currentLocale();
  const L = (ar: string, en: string) => localized(locale, ar, en);
  const user = await userWithPermission(PERMISSIONS.FULFILLMENT_VIEW);
  if (!user) return <ForbiddenNotice locale={locale} />;
  const { code } = await params;
  const actor = await getCurrentUser();
  if (!actor) return <ForbiddenNotice locale={locale} />;
  const pkg = await scanParcel(actor, decodeURIComponent(code));
  const svg = code128Svg(pkg.parcelBarcode!, { height: 90, module: 2 });

  return (
    <section className="stack" style={{ maxWidth: 480 }}>
      <PageHeader title={L('ملصق الشحنة', 'Parcel label')} subtitle={pkg.label} />
      <Card>
        <div dir="ltr" dangerouslySetInnerHTML={{ __html: svg }} />
        <dl>
          <dt>{L('رمز الطرد', 'Parcel code')}</dt>
          <dd dir="ltr"><code>{pkg.parcelBarcode}</code></dd>
          <dt>{L('مستند التجهيز', 'Preparation document')}</dt>
          <dd dir="ltr">{pkg.job.prepDocumentNo}</dd>
          <dt>{L('رقم الطرد في الطلب', 'Package number')}</dt>
          <dd>{pkg.packageNo}</dd>
          <dt>{L('الوزن (غرام)', 'Weight (g)')}</dt>
          <dd>{pkg.weightGrams ?? '—'}</dd>
          <dt>{L('رمز التتبع', 'Tracking code')}</dt>
          <dd dir="ltr">{pkg.trackingCode ?? '—'}</dd>
        </dl>
      </Card>
    </section>
  );
}
