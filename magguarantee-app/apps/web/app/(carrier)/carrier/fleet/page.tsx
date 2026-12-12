// 2026-06-26 — unified carrier fleet page. Renders the single planista-style
// `<CarrierFleetPanel>` (KPI strip + in-page Auta/Kierowcy/Naczepy tabs),
// replacing the three former route-based sub-pages. The route-group
// `layout.tsx` already guards + wraps in the carrier shell, so this page does
// not re-guard. READ-ONLY throughout.
//
// docs/42 stage 4 (docs/14 §27.3): the portal frame <CarrierPage> is here; the
// panel has no frame of its own.

import { CarrierFleetPanel } from '@/components/carrier/CarrierFleetPanel';
import { CarrierPage } from '@/components/carrier/CarrierPage';

export default function CarrierFleetPage() {
  return (
    <CarrierPage>
      <CarrierFleetPanel />
    </CarrierPage>
  );
}
