import { currentLocale, localized } from '@/lib/i18n';
import { requireSignedIn } from '@/lib/page-guards';
import { getCurrentUser } from '@/lib/session';
import { Card, PageHeader } from '@/components/ui';
import { ApiForm } from '@/components/forms';
import { getMfaStatus } from '@/modules/identity/mfa';
import { ActivateMfaForm, RegenerateRecoveryForm } from './mfa-forms';

export const dynamic = 'force-dynamic';

/**
 * Staff authenticator (TOTP), recovery codes, and enforcement notices. Customers do not use this page.
 * This page stays reachable for pending staff sessions, so enrollment is never blocked by the enforcement itself.
 */
export default async function MfaPage() {
  const locale = await currentLocale();
  const L = (ar: string, en: string) => localized(locale, ar, en);
  await requireSignedIn('/account/mfa');
  const me = await getCurrentUser();
  const isStaff = me?.userType === 'STAFF';
  const status = isStaff && me ? await getMfaStatus(me.id) : null;

  const codeLabels = {
    codesHeading: L('رموز الاسترداد (تظهر مرة واحدة)', 'Recovery codes (shown once)'),
    codesNote: L('احفظها في مكان آمن. كل رمز يصلح لمرة واحدة فقط، ويُستخدم بدلاً من رمز التطبيق عند فقدان الهاتف.', 'Store these somewhere safe. Each code works once, in place of your app code if you lose your phone.'),
    code: L('الرمز المكوّن من 6 أرقام', '6-digit code'),
    password: L('كلمة المرور الحالية', 'Current password'),
  };

  return (
    <section className="stack" style={{ maxWidth: 560 }}>
      <PageHeader title={L('المصادقة الثنائية', 'Two-step verification')} subtitle={L('رمز من تطبيق المصادقة لحسابات الموظفين.', 'Authenticator-app code for staff accounts.')} />
      {!isStaff || !status ? (
        <Card>
          <p>{L('هذه الصفحة لحسابات الموظفين فقط.', 'This page is for staff accounts only.')}</p>
        </Card>
      ) : status.enabled ? (
        <>
          {me?.mfaPending && (
            <Card>
              <p>{L('لإكمال تسجيل الدخول، أعد تسجيل الدخول وأدخل رمز التطبيق أو رمز استرداد.', 'To continue, sign out and sign in again with your app code or a recovery code.')}</p>
            </Card>
          )}
          <Card title={L('الحالة', 'Status')}>
            <p>{L('المصادقة الثنائية مفعّلة. يُطلب رمز من تطبيق المصادقة عند كل تسجيل دخول.', 'Two-step verification is on. A code from your authenticator app is required at each sign-in.')}</p>
            <p className="muted">
              {L('رموز الاسترداد المتبقية:', 'Recovery codes remaining:')} {status.recoveryCodesRemaining}
            </p>
          </Card>
          <Card title={L('إعادة إنشاء رموز الاسترداد', 'Regenerate recovery codes')}>
            <p className="muted">{L('يُبطل هذا كل الرموز غير المستخدمة.', 'This invalidates every unused code.')}</p>
            <RegenerateRecoveryForm
              labels={{ ...codeLabels, submit: L('إنشاء رموز جديدة', 'Generate new codes'), busy: L('جارٍ الإنشاء…', 'Generating…'), success: L('تم إنشاء رموز جديدة.', 'New recovery codes generated.') }}
            />
          </Card>
          {!status.required && (
            <Card title={L('إيقاف المصادقة الثنائية', 'Turn off two-step verification')}>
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
          )}
        </>
      ) : status.pendingSetup ? (
        <Card title={L('إعداد تطبيق المصادقة', 'Set up your authenticator app')}>
          {status.required && <p>{L('المصادقة الثنائية إلزامية لحسابات الموظفين. أكمل الإعداد لمتابعة استخدام النظام.', 'Two-step verification is mandatory for staff. Complete setup to continue using the system.')}</p>}
          <p>{L('أضف الحساب إلى تطبيق المصادقة بالمفتاح التالي، ثم أدخل الرمز المعروض لتفعيل الحماية.', 'Add this account to your authenticator app with the key below, then enter the displayed code to activate protection.')}</p>
          <p>
            <strong>{L('المفتاح:', 'Key:')}</strong> <code dir="ltr">{status.pendingSetup.secret}</code>
          </p>
          <p className="muted" dir="ltr" style={{ wordBreak: 'break-all' }}>{status.pendingSetup.otpauthUri}</p>
          <ActivateMfaForm labels={{ ...codeLabels, submit: L('تفعيل', 'Activate'), busy: L('جارٍ التفعيل…', 'Activating…'), success: L('تم تفعيل المصادقة الثنائية.', 'Two-step verification activated.') }} />
        </Card>
      ) : (
        <Card title={L('المصادقة الثنائية', 'Two-step verification')}>
          {status.required ? (
            <p>{L('المصادقة الثنائية إلزامية لحسابات الموظفين. ابدأ الإعداد الآن.', 'Two-step verification is mandatory for staff. Start setup now.')}</p>
          ) : (
            <p>{L('المصادقة الثنائية غير مفعّلة.', 'Two-step verification is off.')}</p>
          )}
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
