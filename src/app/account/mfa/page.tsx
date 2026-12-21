import { currentLocale, localized } from '@/lib/i18n';
import { requireSignedIn } from '@/lib/page-guards';
import { getCurrentUser } from '@/lib/session';
import { Card, PageHeader } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { getMfaStatus } from '@/modules/identity/mfa';

export const dynamic = 'force-dynamic';

/** Staff authenticator (TOTP) setup, status and disable. Customers do not use this page. */
export default async function MfaPage() {
  const locale = await currentLocale();
  const L = (ar: string, en: string) => localized(locale, ar, en);
  await requireSignedIn('/account/mfa');
  const me = await getCurrentUser();
  const isStaff = me?.userType === 'STAFF';
  const status = isStaff && me ? await getMfaStatus(me.id) : null;

  return (
    <section className="stack" style={{ maxWidth: 560 }}>
      <PageHeader title={L('المصادقة الثنائية', 'Two-step verification')} subtitle={L('رمز من تطبيق المصادقة لحسابات الموظفين.', 'Authenticator-app code for staff accounts.')} />
      {!isStaff || !status ? (
        <Card>
          <p>{L('هذه الصفحة لحسابات الموظفين فقط.', 'This page is for staff accounts only.')}</p>
        </Card>
      ) : status.enabled ? (
        <Card>
          <p>{L('المصادقة الثنائية مفعّلة. يُطلب رمز من تطبيق المصادقة عند كل تسجيل دخول.', 'Two-step verification is on. A code from your authenticator app is required at each sign-in.')}</p>
          <ApiForm
            endpoint="/api/v1/account/mfa/disable"
            successHref="/account/mfa"
            submitLabel={L('تعطيل المصادقة الثنائية', 'Turn off two-step verification')}
            busyLabel={L('جارٍ التعطيل…', 'Turning off…')}
            successMessage={L('تم تعطيل المصادقة الثنائية.', 'Two-step verification turned off.')}
            fields={[
              { name: 'password', label: L('كلمة المرور الحالية', 'Current password'), type: 'password', required: true, autoComplete: 'current-password' },
              { name: 'code', label: L('رمز التحقق الحالي', 'Current 6-digit code'), required: true, dir: 'ltr', autoComplete: 'one-time-code' },
            ]}
          />
        </Card>
      ) : status.pendingSetup ? (
        <Card>
          <p>{L('أضف الحساب إلى تطبيق المصادقة بالمفتاح التالي، ثم أدخل الرمز المعروض لتفعيل الحماية.', 'Add this account to your authenticator app with the key below, then enter the displayed code to activate protection.')}</p>
          <p>
            <strong>{L('المفتاح:', 'Key:')}</strong> <code dir="ltr">{status.pendingSetup.secret}</code>
          </p>
          <p className="muted" dir="ltr" style={{ wordBreak: 'break-all' }}>{status.pendingSetup.otpauthUri}</p>
          <ApiForm
            endpoint="/api/v1/account/mfa/confirm"
            successHref="/account/mfa"
            submitLabel={L('تفعيل', 'Activate')}
            busyLabel={L('جارٍ التفعيل…', 'Activating…')}
            successMessage={L('تم تفعيل المصادقة الثنائية.', 'Two-step verification activated.')}
            fields={[{ name: 'code', label: L('الرمز المكوّن من 6 أرقام', '6-digit code'), required: true, dir: 'ltr', autoComplete: 'one-time-code' }]}
          />
        </Card>
      ) : (
        <Card>
          <p>{L('المصادقة الثنائية غير مفعّلة.', 'Two-step verification is off.')}</p>
          <ApiForm
            endpoint="/api/v1/account/mfa"
            successHref="/account/mfa"
            submitLabel={L('بدء الإعداد', 'Start setup')}
            busyLabel={L('جارٍ الإعداد…', 'Starting…')}
            successMessage={L('أضف المفتاح إلى تطبيقك ثم فعّل.', 'Add the key to your app, then activate.')}
            fields={[]}
          />
        </Card>
      )}
    </section>
  );
}
