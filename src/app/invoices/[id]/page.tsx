import { Suspense } from "react";
import InvoiceView from "./InvoiceView";

// The invoice id is only known at request time, so the client view streams in under Suspense.
export default function InvoicePage() {
  return (
    <Suspense fallback={<p className="muted">Loading invoice…</p>}>
      <InvoiceView />
    </Suspense>
  );
}
