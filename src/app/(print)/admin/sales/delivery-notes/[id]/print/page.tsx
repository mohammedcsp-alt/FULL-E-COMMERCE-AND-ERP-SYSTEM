import { notFound } from 'next/navigation';
import { PERMISSIONS } from '@/lib/rbac';
import { gatePage, isUuid } from '@/app/admin/_lib/gate';
import { getCurrentUser } from '@/lib/session';
import { getDeliveryNote, recordDeliveryNotePrint } from '@/modules/sales/delivery-notes';
import { renderDeliveryNoteDocument } from '@/modules/sales/delivery-note-export';
import { PrintButton } from '@/app/admin/_components/PrintButton';

export const dynamic = 'force-dynamic';

/** Printable delivery notification. Outside the admin layout. Each render counts one printed copy; printing changes no stock or money. */
export default async function DeliveryNotePrint({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const g = await gatePage(PERMISSIONS.DELIVERY_NOTE_VIEW, `/admin/sales/delivery-notes/${id}`);
  if (!g.ok) return g.node;
  if (!isUuid(id)) notFound();
  const user = await getCurrentUser();
  if (!user) notFound();
  const lang = sp.lang === 'en' ? 'en' : 'ar';
  const detail = await getDeliveryNote(user, id);
  await recordDeliveryNotePrint(user, id);
  const html = renderDeliveryNoteDocument([detail], lang);
  return (
    <div>
      <div className="no-print" style={{ padding: 8 }}><PrintButton label={lang === 'ar' ? 'طباعة' : 'Print'} /></div>
      {/* Generated only from escaped values in renderDeliveryNoteDocument; no user HTML is passed through. */}
      <style>{html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? ''}</style>
      <div dangerouslySetInnerHTML={{ __html: html.replace(/^[\s\S]*?<body>/, '').replace(/<\/body>[\s\S]*$/, '') }} />
    </div>
  );
}
