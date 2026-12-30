// Khung hợp đồng — phiên D viết phần thân. Phần «Việc đã xong» trong tab «Cần ghi».
import type { MaterialFlowInbox, MaterialMatchData } from '@/types/materialFlow';

export interface MaterialJobsToAnswerProps {
  inbox: MaterialFlowInbox;
  matchData: MaterialMatchData | undefined;
  /** Mở bảng nhập kho của một phiếu chi (khung ngoài lo). */
  onOpenVoucher: (voucherId: string) => void;
}

export default function MaterialJobsToAnswer(_props: MaterialJobsToAnswerProps) {
  return null;
}
