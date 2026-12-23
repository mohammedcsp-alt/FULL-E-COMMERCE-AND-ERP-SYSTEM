import { PERMISSIONS } from '@/lib/rbac';
import { gatePage } from '@/app/admin/_lib/gate';
import { DeliveryNotesGrid } from '../_components/DeliveryNotesGrid';
import '../../css/quotations.css';

export const dynamic = 'force-dynamic';

/** Delivery notification register. The list, filters, counters and actions all call the /api/v1/sales/delivery-notes routes. */
export default async function DeliveryNotesPage() {
  const g = await gatePage(PERMISSIONS.DELIVERY_NOTE_VIEW, '/admin/sales/delivery-notes');
  if (!g.ok) return g.node;
  return (
    <div className="qt-page">
      <div className="qt-page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h1 style={{ margin: 0 }}>{g.L('المبيعات', 'Sales')}</h1>
        <span className="qt-sub">{g.L('إشعارات التسليم', 'Delivery notifications')}</span>
      </div>
      <DeliveryNotesGrid locale={g.locale} />
    </div>
  );
}
