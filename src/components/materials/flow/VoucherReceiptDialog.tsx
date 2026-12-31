import type { UseReceiptFlowArgs } from "./useReceiptFlow";
import { useReceiptFlow } from "./useReceiptFlow";
import ReceiptDialogView from "./ReceiptDialogView";

export type VoucherReceiptDialogProps = UseReceiptFlowArgs;

function OpenVoucherReceiptDialog(props: VoucherReceiptDialogProps) {
  const flow = useReceiptFlow(props);
  return <ReceiptDialogView flow={flow} open={props.open} onOpenChange={props.onOpenChange} />;
}

export default function VoucherReceiptDialog(props: VoucherReceiptDialogProps) {
  return props.open ? <OpenVoucherReceiptDialog {...props} /> : null;
}
