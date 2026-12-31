import { lazy, Suspense } from "react";
import { ReconcileBoundary } from "@/components/bank-reconcile/ReconcileBoundary";
import { importInBackground } from "@/lib/chunkReload";
import type { MaterialReceiptHostProps } from "./MaterialReceiptHost";
import type { VoucherMaterialBlockProps } from "./VoucherMaterialBlock";

const VoucherMaterialBlock = lazy(() => importInBackground(() => import("./VoucherMaterialBlock")));
const MaterialReceiptHost = lazy(() => importInBackground(() => import("./MaterialReceiptHost")));

export function VoucherMaterialSlot(props: VoucherMaterialBlockProps) {
  return <ReconcileBoundary><Suspense fallback={null}><VoucherMaterialBlock {...props} /></Suspense></ReconcileBoundary>;
}

export function MaterialReceiptSlot(props: MaterialReceiptHostProps) {
  return <ReconcileBoundary><Suspense fallback={null}><MaterialReceiptHost {...props} /></Suspense></ReconcileBoundary>;
}
