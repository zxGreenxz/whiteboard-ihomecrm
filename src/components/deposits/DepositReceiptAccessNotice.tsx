import { Button } from '@/components/ui/button';

export function DepositReceiptAccessNotice({ message, retry }: { message: string | null; retry?: () => void }) {
  if (!message) return null;
  return <p role="alert" className="text-sm text-destructive">
    {message} {retry && <Button type="button" variant="link" onClick={() => retry()}>Thử lại</Button>}
  </p>;
}
