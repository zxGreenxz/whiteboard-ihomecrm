import { useState } from "react";
import { Link } from "react-router-dom";
import { Landmark, Wallet } from "lucide-react";
import MainLayout from "@/components/layout/MainLayout";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { useBankCashbooks } from "@/hooks/useBankCashbooks";
import { normalizeVietnamese } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export default function BankCashbooks() {
  const query = useBankCashbooks();
  const [term, setTerm] = useState("");
  const results = (query.data ?? []).filter(book =>
    normalizeVietnamese([book.name, book.code, book.bank_name, book.branch, book.suffix].join(" ")).includes(normalizeVietnamese(term.trim())));
  return <MainLayout title="Tài khoản ngân hàng" subtitle="Các sổ quỹ ngân hàng của công ty" icon={Landmark}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="outline" className="h-11"><Link to="/finance/cashbooks"><Wallet className="mr-2 size-4" />Tất cả sổ quỹ</Link></Button>
        <Input type="search" aria-label="Tìm sổ ngân hàng" placeholder="Tên sổ, ngân hàng, 4 số cuối" value={term} onChange={e => setTerm(e.target.value)} className="h-11 text-base md:max-w-sm" />
      </div>
      <QueryRegion label="sổ quỹ ngân hàng" queries={[query]} skeleton="list">
        <p role="status" className="text-sm text-muted-foreground">{results.length ? results.length + " sổ quỹ ngân hàng" : term ? "Không tìm thấy sổ phù hợp" : "Chưa có sổ quỹ nào có thông tin ngân hàng trong phạm vi bạn được xem."}</p>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {results.map(book => <article key={book.id} className="space-y-2 rounded-xl border bg-card p-4 [overflow-wrap:anywhere]">
            <div className="flex items-center gap-2 text-primary"><Landmark className="size-5 shrink-0" /><span className="text-sm font-medium">{book.bank_name || "Ngân hàng chưa cập nhật"}</span></div>
            <h2 className="font-semibold">{book.name}</h2>
            {book.branch && <p className="text-sm">{book.branch}</p>}
            <div className="flex flex-wrap justify-between gap-2 text-sm text-muted-foreground"><span>{book.code}</span><span>{book.suffix ? "•••• " + book.suffix : "Không hiển thị số tài khoản"}</span></div>
          </article>)}
        </div>
      </QueryRegion>
    </div>
  </MainLayout>;
}
