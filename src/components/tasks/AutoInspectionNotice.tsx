import { Link } from "react-router-dom";
import { Home } from "lucide-react";
import { AUTO_INSPECTION_NOTE, INSPECTION_ENTRY_PATH } from "@/lib/autoInspectionJob";

/** Thay nút «Hoàn thành» của việc kiểm tra nhà máy sinh: câu giải thích và lối vào lượt kiểm tra. */
export function AutoInspectionNotice({ className = "" }: { className?: string }) {
  return (
    <div role="note" className={"grid w-full gap-2 rounded-lg bg-sky-50 p-3 text-[13px] text-sky-900 " + className}>
      <p>{AUTO_INSPECTION_NOTE}.</p>
      <Link
        to={INSPECTION_ENTRY_PATH}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-sky-700 px-3 text-sm font-medium text-white hover:bg-sky-800"
      >
        <Home className="h-4 w-4" aria-hidden />
        Mở lượt kiểm tra ở Hôm nay
      </Link>
    </div>
  );
}
