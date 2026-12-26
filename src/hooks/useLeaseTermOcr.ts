// Đọc thời hạn ghi trên ảnh hợp đồng ở nhờ bằng bộ nhận dạng chữ CHẠY TRONG MÁY
// (src/lib/ocr — cùng bộ đang dùng cho CCCD). Ảnh giấy tờ không rời trình duyệt.
//
// Đọc xong thì ghi vào chính dòng ảnh đó (lease_term_from/to) để lần sau mở lại
// không phải đọc lại: nhận dạng tốn vài giây và tốn pin trên điện thoại.
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createOcrScanner } from '@/lib/ocr/client';
import type { OcrScanner } from '@/lib/ocr/types';
import { docHanHopDong, hanConHieuLuc, type HanHopDong } from '@/lib/residenceLeaseTerm';
import { createSignedUrlFromStored } from '@/lib/storage';
import { dossierStorageValue, luuHanHopDong, type ResidenceDossierFile } from '@/lib/residenceDossierFiles';

export type TrangThaiDocHan = 'nghi' | 'dang-doc' | 'xong' | 'khong-doc-duoc' | 'loi';

export interface KetQuaDocHan {
  trangThai: TrangThaiDocHan;
  han: HanHopDong | null;
  /** Đọc lại ảnh hiện tại, kể cả khi lần trước đã thất bại. */
  docLai: () => void;
}

/** Ngày đã lưu sẵn trên dòng ảnh (yyyy-mm-dd của Postgres) → dd/mm/yyyy. */
function hanDaLuu(from?: string | null, to?: string | null): HanHopDong | null {
  if (!to || !from) return null;
  const doi = (v: string) => { const [y, m, d] = v.split('-'); return `${d}/${m}/${y}`; };
  return { from: doi(from), to: doi(to), nguon: 'cap-ngay' };
}

/**
 * @param leaseFile ảnh hợp đồng ở nhờ mới nhất của khách; đổi ảnh thì đọc lại.
 * @param tuDong cho phép đọc và hiển thị hạn. Tắt khi không có quyền in hồ sơ.
 */
export function useLeaseTermOcr(
  leaseFile: ResidenceDossierFile | undefined,
  tuDong = true,
  taoScanner: () => OcrScanner = createOcrScanner,
): KetQuaDocHan {
  const [trangThai, setTrangThai] = useState<TrangThaiDocHan>('nghi');
  const [han, setHan] = useState<HanHopDong | null>(null);
  const taoScannerRef = useRef(taoScanner);
  const docHienTai = useRef<(() => void) | null>(null);
  const docLai = useCallback(() => { docHienTai.current?.(); }, []);
  const { id, bucket_id, object_name, lease_term_from, lease_term_to } = leaseFile ?? {};

  useLayoutEffect(() => { taoScannerRef.current = taoScanner; }, [taoScanner]);

  // Huỷ đồng bộ khi thay ảnh hoặc quyền, kể cả khi ảnh mới đã có hạn và không cần OCR.
  useLayoutEffect(() => {
    if (!tuDong || !id || !bucket_id || !object_name) {
      setHan(null);
      setTrangThai('nghi');
      return;
    }

    let huy: (() => void) | undefined;
    const doc = async () => {
      huy?.();
      const abort = new AbortController();
      const { signal } = abort;
      let scanner: OcrScanner | undefined;
      huy = () => {
        abort.abort();
        scanner?.dispose();
      };
      setTrangThai('dang-doc');
      setHan(null);
      try {
        const url = await createSignedUrlFromStored(dossierStorageValue({ bucket_id, object_name }));
        if (signal.aborted) return;
        const response = await fetch(url, { signal });
        if (signal.aborted) return;
        if (!response.ok) throw new Error('tai anh that bai');
        const blob = await response.blob();
        if (signal.aborted) return;
        scanner = taoScannerRef.current();
        const ket = await scanner.readText(blob, { signal });
        if (signal.aborted) return;
        if (ket.status !== 'lines') {
          setTrangThai(ket.status === 'cancelled' ? 'nghi' : 'khong-doc-duoc');
          return;
        }
        const docDuoc = docHanHopDong(ket.lines.map((l) => l.text));
        if (!docDuoc || !hanConHieuLuc(docDuoc)) { setTrangThai('khong-doc-duoc'); return; }
        setHan(docDuoc);
        setTrangThai('xong');
        // Không giữ bộ đọc trong lúc ghi bộ nhớ đệm. Ghi hụt thì lần sau đọc lại.
        void luuHanHopDong(id, docDuoc.from, docDuoc.to).catch(() => {
          // Chỉ lưu để lần sau khỏi đọc lại. Kết quả vừa đọc vẫn hợp lệ khi lưu thất bại.
        });
      } catch {
        if (!signal.aborted) setTrangThai('loi');
      } finally {
        if (!signal.aborted) {
          scanner?.dispose();
          huy = undefined;
        }
      }
    };

    docHienTai.current = () => { void doc(); };
    const daLuu = hanDaLuu(lease_term_from, lease_term_to);
    if (daLuu) { setHan(daLuu); setTrangThai('xong'); }
    else void doc();
    return () => {
      docHienTai.current = null;
      huy?.();
    };
  }, [id, bucket_id, object_name, lease_term_from, lease_term_to, tuDong]);

  return { trangThai, han, docLai };
}
