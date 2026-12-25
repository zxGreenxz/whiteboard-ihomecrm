import { ngayHienPhieu, type NgayPhieu } from '@/lib/thuChi/ngayPhieu';

/** Ô ngày trong bảng Thu chi: ngày tiền vào sổ, thêm dòng nhỏ khi ngày ghi trên phiếu khác. */
export function NgayPhieuCell({ phieu }: { phieu: NgayPhieu }) {
  const { chinh, ghi } = ngayHienPhieu(phieu);
  return (
    <div className="flex flex-col leading-tight">
      <span>{chinh}</span>
      {ghi && <span className="text-xs text-muted-foreground">ghi {ghi}</span>}
    </div>
  );
}
