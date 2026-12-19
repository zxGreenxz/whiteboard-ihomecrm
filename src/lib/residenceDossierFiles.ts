// Tệp hồ sơ tạm trú: ảnh CT01/hợp đồng đã ký khi đăng ký và ảnh CT01 huỷ/biên bản
// thanh lý đã ký khi xoá đăng ký (theo khách), cùng giấy tờ chứng minh chỗ ở hợp
// pháp (theo toà). Lưu ở bucket private residence-docs,
// đọc qua signed URL; quyền do RLS quyết định (customers.print / buildings.edit).
import { supabase } from '@/integrations/supabase/client';
import { deleteFile, getPublicUrl, sanitizeStorageFileName, uploadFileDetailed, type StoredUpload } from '@/lib/storage';
import { MAX_IMAGE_SOURCE_BYTES } from './evidenceUpload';
import { compressImage, isHeic } from './imageCompress';
import { getSessionUser } from '@/lib/authSession';
import { withAuthBootstrapTimeout } from './authBootstrap';
import { storedObjectSize, type UploadProgress } from './storage/resilientUpload';
import { UploadRejectedError } from './uploadDeadline';
import { persistentFinancialWorkflow } from './persistentFinancialWorkflow';
import { FinancialWorkflowError, isConfirmedFinancialRejection, type FinancialWorkflowProgress } from './financialWorkflow';
import { financialPending, isAttemptRunning, type FinancialPendingRecord } from './financialPending';
import { confirmedRecordId } from './recordWriteOutcome';
import type { Database } from '@/integrations/supabase/types';

export type DossierKind = 'CT01' | 'LEASE' | 'OWNERSHIP' | 'CT01_XOA' | 'THANH_LY';
export const RESIDENCE_DOCS_BUCKET = 'residence-docs';
export const DOSSIER_KIND_LABEL: Record<DossierKind, string> = {
  CT01: 'Tờ khai CT01 đã ký',
  LEASE: 'Hợp đồng thuê đã ký',
  OWNERSHIP: 'Giấy tờ chứng minh chỗ ở hợp pháp',
  CT01_XOA: 'Tờ khai CT01 huỷ tạm trú đã ký',
  THANH_LY: 'Biên bản thanh lý đã ký',
};
const TEN_THEO_LOAI: Record<Exclude<DossierKind, 'OWNERSHIP'>, string> = {
  CT01: 'ct01', LEASE: 'hopdong', CT01_XOA: 'ct01huy', THANH_LY: 'thanhly',
};
type Row = Database['public']['Tables']['residence_dossier_files']['Row'];
export type ResidenceDossierFile = Pick<Row, 'id' | 'organization_id' | 'building_id' | 'customer_id' | 'contract_id'
  | 'bucket_id' | 'object_name' | 'file_name' | 'content_type' | 'size_bytes' | 'sort_order' | 'created_at'
  | 'lease_term_from' | 'lease_term_to' | 'lease_term_source'> & { kind: DossierKind };
export class DossierFileError extends Error {
  constructor(message: string, public objectName?: string) { super(message); }
}
/** Lỗi do CHÍNH TỆP (sai định dạng, quá cỡ): gửi lại đúng tệp đó vẫn hỏng — phải chọn tệp khác. */
export class DossierFileRejectedError extends DossierFileError {}
/**
 * Lượt ghi trước của CHÍNH mục này còn đang chạy trong tab (ô ảnh bị dỡ rồi dựng lại giữa lượt
 * gửi: đóng rồi mở lại thẻ khách, đổi phòng). Lượt này CHƯA gửi gì nên là `failure`; lượt kia xong
 * thì làm lại được. Kế thừa lỗi ghi chung để mọi nơi hiện lỗi ghi của khối này (ô ảnh, ô sửa hạn
 * hợp đồng, ô thời hạn tạm trú, thông báo nổi) hiện đúng câu này, không rơi về câu «chưa xác định
 * được nguyên nhân… liên hệ quản trị viên».
 */
export class DossierBusyError extends FinancialWorkflowError {
  constructor(message: string) { super(message, 'failure', []); }
}

const COLUMNS = 'id,kind,organization_id,building_id,customer_id,contract_id,bucket_id,object_name,file_name,content_type,size_bytes,sort_order,created_at,lease_term_from,lease_term_to,lease_term_source';
// Cổng DVC chỉ nhận pdf, jpg, jpeg, tiff, png (validFileAttachAll của cổng) — WebP bị
// từ chối thẳng. Vì vậy ảnh hồ sơ tạm trú KHÔNG đi qua bộ nén mặc định (xuất WebP): tệp
// lên kho bằng chính sách 'identity-original' — gửi đúng byte đã chuẩn bị, tối đa 10MB.
const MAX_BYTES = 10 * 1024 * 1024;
/**
 * Khuôn ảnh giấy tờ CỦA KHÁCH (CT01, hợp đồng, CT01 huỷ, biên bản thanh lý) trước khi gửi.
 *
 * VÌ SAO (04/12/2026): các ảnh này chụp bằng điện thoại ngay tại toà, ảnh gốc 12 MP nặng
 * 2,7–2,9 MB. Đo production 28/11–04/12: đường gửi lên từ mạng di động tới biên Cloudflare
 * Hong Kong trung vị 117 KB/giây (Viettel) nhưng 1/10 số lượt chỉ còn ≤21 KB/giây — ảnh gốc
 * mất 25–46 giây, ước 18% số lượt vượt hạn 60 giây và phải chụp lại. Thu về cạnh dài 2000 px,
 * mã hoá lại JPEG thì còn 0,3–0,5 MB (nhỏ hơn 5–8 lần), chữ 11pt trên tờ A4 vẫn rõ.
 *
 * KHÔNG hạ cạnh dài dưới 2000 px: bộ đọc hạn hợp đồng (src/lib/ocr) dò dòng ở ≤2000 px nhưng
 * cắt từng dòng chữ từ chính ảnh nó nhận. Đo 04/12 bằng mô hình thật trên 8 ảnh hợp đồng giả
 * lập (chữ 11pt như mẫu in; chụp sát, xa, nét, nhoè): 2000 px đọc đúng hạn cả 8 ảnh như ảnh
 * gốc 12 MP, còn 1600 px đã đọc trượt. Ảnh đã nhỏ hơn mức `bytes` giữ nguyên byte.
 *
 * Giấy tờ chỗ ở hợp pháp của toà (OWNERSHIP) KHÔNG nén: tải một lần từ văn phòng, trên sổ có
 * chữ rất nhỏ và mã QR.
 */
export const DOSSIER_PHOTO = { maxEdge: 2000, quality: 0.8, bytes: 700 * 1024 } as const;

/** Ảnh giấy tờ của khách → JPEG theo `DOSSIER_PHOTO`. Không ném: nén không được thì trả ảnh gốc. */
export function nenAnhHoSo(file: File): Promise<File> {
  return compressImage(file, {
    maxEdge: DOSSIER_PHOTO.maxEdge, quality: DOSSIER_PHOTO.quality, format: 'image/jpeg',
    minBytes: DOSSIER_PHOTO.bytes, targetBytes: DOSSIER_PHOTO.bytes,
  });
}
const IMAGE_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png']);
const EXT_THEO_MIME: Record<string, string> = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png' };

/** Bỏ dấu, bỏ khoảng trắng, còn chữ và số — dùng dựng tên tệp dễ đọc. */
export function slugTen(raw: string): string {
  return raw.normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Tên tệp hiển thị, đặt theo đối tượng chứ không giữ tên máy ảnh.
 *
 * VÌ SAO: tên này đi thẳng lên Cổng DVC ở cột "Đính kèm". Với ảnh chủ quyền của
 * toà thì "IMG_20260915.jpg" không cho biết là của toà nào, còn hai ảnh cùng tên
 * thì không biết ảnh nào là ảnh nào. Quy ước: chuquyen950nk1.jpg,
 * nguyengiabinhct01.jpg, nguyengiabinhhopdong1.jpg, nguyengiabinhct01huy1.jpg,
 * nguyengiabinhthanhly1.jpg.
 */
export function tenTepHoSo(input: {
  kind: DossierKind; buildingName?: string; customerName?: string; index: number; ext: string;
}): string {
  const ext = input.ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
  const stt = Math.max(1, input.index);
  if (input.kind === 'OWNERSHIP') {
    return `chuquyen${slugTen(input.buildingName ?? '') || 'toanha'}${stt}.${ext}`;
  }
  const khach = slugTen(input.customerName ?? '') || 'khach';
  return `${khach}${TEN_THEO_LOAI[input.kind]}${stt}.${ext}`;
}

/** Giá trị để StorageImage / createSignedUrlFromStored ký lúc đọc. */
export function dossierStorageValue(file: Pick<ResidenceDossierFile, 'bucket_id' | 'object_name'>): string {
  return getPublicUrl(file.bucket_id, file.object_name);
}

export async function listCustomerDossierFiles(customerId: string): Promise<ResidenceDossierFile[]> {
  const { data, error } = await supabase.from('residence_dossier_files').select(COLUMNS)
    .eq('customer_id', customerId).is('deleted_at', null).order('kind').order('sort_order').order('created_at');
  if (error) throw new DossierFileError('Không tải được ảnh hồ sơ tạm trú. Vui lòng thử lại.');
  if (!Array.isArray(data)) throw new DossierFileError('Chưa tải đủ ảnh hồ sơ. Vui lòng tải lại.');
  return data as ResidenceDossierFile[];
}

export async function listBuildingOwnershipFiles(buildingId: string): Promise<ResidenceDossierFile[]> {
  const { data, error } = await supabase.from('residence_dossier_files').select(COLUMNS)
    .eq('building_id', buildingId).eq('kind', 'OWNERSHIP').is('deleted_at', null).order('sort_order').order('created_at');
  if (error) throw new DossierFileError('Không tải được giấy tờ chỗ ở hợp pháp. Vui lòng thử lại.');
  if (!Array.isArray(data)) throw new DossierFileError('Chưa tải đủ ảnh hồ sơ. Vui lòng tải lại.');
  return data as ResidenceDossierFile[];
}

/**
 * Ghi ảnh hồ sơ qua bộ điều phối, nhưng đối chiếu rồi gỡ dấu "chờ đối chiếu" mà lần trước
 * của CHÍNH thao tác này để lại trên trình duyệt trước khi gửi lần mới.
 *
 * VÌ SAO (16/10/2026): Safari trên iPhone hay nạp lại trang khi mở camera, mạng di động
 * quá hạn chờ giữa chừng — lần tải dở để lại dấu trong trình duyệt. Bộ điều phối chỉ gỡ
 * dấu khi có hàm đối chiếu, ảnh hồ sơ không có, nên máy đó bị chặn tải loại ảnh ấy của
 * khách VĨNH VIỄN ("Chưa xác nhận xong yêu cầu tải ảnh hồ sơ trước đó…"); tải lại trang
 * hay đăng xuất không gỡ được, mà máy chủ không có tệp hay dòng hồ sơ nào để đối chiếu.
 *
 * Kết quả thật của lần trước nằm trên máy chủ, nên `doiChieu` đọc lại trước khi gỡ dấu
 * (đọc hụt thì ném lỗi, dấu giữ nguyên — không gửi lại mù). Ảnh trùng nếu có thì hiện trong
 * danh sách (làm mới sau mỗi lần ghi, kể cả lần lỗi) và xoá được. Thiếu `doiChieu` chỉ dành cho
 * ghi lặp lại được trên cùng một dòng (sửa hạn, xoá mềm): chính biên nhận của lần ghi lại
 * xác nhận trạng thái cuối.
 *
 * Dấu của một lượt CÒN ĐANG CHẠY trong tab thì không đụng tới (04/12/2026): mạng chậm, người
 * dùng đóng rồi mở lại thẻ khách và chọn lại ảnh trong lúc ảnh trước còn đang gửi. Gỡ dấu lúc
 * đó thì chính lượt trước, khi lưu xong, không còn thấy dấu của mình: ảnh đã lưu mà báo «chưa
 * hoàn tất», mở hộp cảnh báo và bỏ dở các ảnh còn lại. Lượt mới dừng với `DossierBusyError`.
 */
async function ghiAnhHoSo<T>(namespace: string, key: string, operation: string,
  task: (progress: FinancialWorkflowProgress) => Promise<T>,
  doiChieu?: (prior: FinancialPendingRecord, userId: string) => Promise<void>): Promise<T> {
  const user = await withAuthBootstrapTimeout(getSessionUser());
  if (user) {
    // 'actor-scope' là phạm vi persistentFinancialWorkflow dùng cho {scope:'actor'}.
    const scope = { namespace, userId: user.id, organizationId: 'actor-scope', businessKey: key };
    const prior = financialPending.read(scope);
    if (prior) {
      if (isAttemptRunning(prior.attemptId)) {
        throw new DossierBusyError(`Lượt ${operation} trước của mục này vẫn đang chạy. Chờ xong, xem lại kết quả rồi hãy làm tiếp; chờ lâu vẫn chưa xong thì tải lại trang.`);
      }
      await doiChieu?.(prior, user.id);
      financialPending.clearConfirmed(scope, prior.attemptId);
    }
  }
  return persistentFinancialWorkflow(namespace, { scope: 'actor' }).run(key, operation, task);
}

function contentTypeOf(objectName: string, sent: string): string {
  // Kho nhận đúng byte đã gửi nên content-type = của tệp đã gửi; giữ phép kiểm đuôi
  // phòng khi lớp storage đổi định dạng ở tương lai.
  return /\.webp$/i.test(objectName) ? 'image/webp' : sent;
}

/**
 * Lần gửi lại nhận 409 nên tệp được nhận là đã lên mà CHƯA đối chiếu cỡ (kho chỉ cho đọc tệp
 * khi đã có dòng hồ sơ). Giờ có dòng rồi: đọc cỡ thật. Lệch cỡ nghĩa là tệp trong kho không
 * phải ảnh vừa chọn — gỡ dòng khỏi hồ sơ. Chưa đọc được cỡ thì giữ: 409 đã cho biết tệp nằm
 * trong kho, và khoá mang đuôi ngẫu nhiên của riêng lần tải này.
 */
async function doiChieuTepGuiLai(id: string, objectName: string, bytes: number): Promise<void> {
  const size = await storedObjectSize(RESIDENCE_DOCS_BUCKET, objectName);
  if (size === null || size === bytes) return;
  const { data, error } = await supabase.from('residence_dossier_files')
    .update({ deleted_at: new Date().toISOString() }).eq('id', id).select('id').single();
  if (error || data?.id !== id) {
    throw new FinancialWorkflowError('Ảnh trong kho không khớp ảnh vừa chọn và chưa gỡ được khỏi hồ sơ. Xoá ảnh đó trong danh sách rồi tải lại.', 'partial', [{id,label:'Ảnh hồ sơ cần xoá'}], error);
  }
  throw new FinancialWorkflowError('Ảnh trong kho không khớp ảnh vừa chọn nên chưa được lưu vào hồ sơ. Chụp hoặc chọn lại ảnh.', 'failure', []);
}

export async function uploadDossierFile(input: {
  kind: DossierKind; buildingId: string; customerId?: string; contractId?: string; file: File;
  onProgress?: (progress: UploadProgress) => void;
  /** Tên toà và tên khách để đặt tên tệp dễ đọc trên Cổng DVC. */
  buildingName?: string; customerName?: string;
}): Promise<ResidenceDossierFile> {
  const { kind, buildingId, customerId, contractId, file } = input;
  // Cổng DVC không nhận WebP nên chỉ cho JPG/PNG ngay từ đây, thay vì để cổng từ chối sau.
  const original = kind === 'OWNERSHIP';
  if (!IMAGE_TYPES.has(file.type) && (original || !isHeic(file.type))) {
    throw new DossierFileRejectedError('Cổng DVC chỉ nhận ảnh JPG hoặc PNG.');
  }
  if (original && file.size > MAX_BYTES) throw new DossierFileRejectedError('Ảnh tối đa 10MB.');
  if (file.size > MAX_IMAGE_SOURCE_BYTES) throw new DossierFileRejectedError('Ảnh gốc tối đa 25MB.');
  if (kind !== 'OWNERSHIP' && !customerId) throw new DossierFileError('Thiếu khách hàng cho ảnh này.');
  // Thu nhỏ ảnh chạy song song với các truy vấn bên dưới (không ném, tự có hạn 12 giây).
  const dangNen = kind === 'OWNERSHIP' ? Promise.resolve(file) : nenAnhHoSo(file);
  const user = await withAuthBootstrapTimeout(getSessionUser());
  if (!user) throw new DossierFileError('Bạn cần đăng nhập lại.');
  const { data: building, error: buildingError } = await supabase.from('buildings')
    .select('organization_id,name').eq('id', buildingId).single();
  if (buildingError || !building?.organization_id) throw new DossierFileError('Không xác định được toà nhà của hồ sơ.');
  const organizationId = building.organization_id;
  // Số thứ tự tiếp theo trong cùng nhóm: ảnh chủ quyền đếm theo toà, ảnh của
  // khách đếm theo khách. Đếm trước khi tải lên nên có thể trùng khi hai người
  // cùng bấm một lúc — tên chỉ để đọc, trùng không làm hỏng gì.
  let daCoRaw: ResidenceDossierFile[] = [];
  try {
    daCoRaw = kind === 'OWNERSHIP'
      ? await listBuildingOwnershipFiles(buildingId)
      : await listCustomerDossierFiles(customerId as string);
  } catch {
    // Truy vấn này CHỈ để đánh số thứ tự trong tên tệp. Đọc hụt thì đánh số 1:
    // tên có thể trùng số, còn chặn cả lượt tải ảnh vì một truy vấn phụ mới là
    // hỏng việc thật. Lỗi quyền/kết nối thật sự sẽ lộ ngay ở bước ghi bên dưới.
  }
  const daCo = Array.isArray(daCoRaw) ? daCoRaw.filter((f) => f.kind === kind) : [];
  // Tệp THẬT SỰ gửi đi: tên, định dạng và cỡ ghi vào hồ sơ đều theo tệp này, không theo ảnh gốc.
  const prepared = await dangNen;
  if (!IMAGE_TYPES.has(prepared.type)) throw new DossierFileRejectedError('Không chuyển được ảnh sang JPG. Hãy chọn JPG hoặc PNG.');
  if (prepared.size > MAX_BYTES) throw new DossierFileRejectedError('Ảnh sau nén vượt 10MB.');
  const displayName = tenTepHoSo({
    kind, index: daCo.length + 1, ext: EXT_THEO_MIME[prepared.type] ?? 'jpg',
    buildingName: input.buildingName ?? building.name ?? undefined,
    customerName: input.customerName,
  });
  const path = `${user.id}/${kind.toLowerCase()}/${Date.now()}-${crypto.randomUUID()}-${sanitizeStorageFileName(displayName)}`;
  return ghiAnhHoSo('residence-dossier-upload', `${buildingId}:${customerId ?? ''}:${kind}`, 'tải ảnh hồ sơ', async (progress) => {
  let uploaded: StoredUpload;
  try {
    uploaded = await uploadFileDetailed(RESIDENCE_DOCS_BUCKET, path, prepared, {
      imagePolicy: 'identity-original', resilient: { onProgress: input.onProgress, readableBeforeAttach: false },
    });
  }
  catch (error) {
    if (error instanceof FinancialWorkflowError && error.cause instanceof UploadRejectedError && error.cause.statusCode === 409) {
      throw new FinancialWorkflowError('Ảnh chưa được gắn vào hồ sơ. Chọn lại ảnh để tải tiếp.', 'failure', [], error);
    }
    // Kho đã trả lời từ chối (quyền, cỡ, định dạng…): tệp chắc chắn chưa lưu, giữ đúng lý do.
    if (error instanceof FinancialWorkflowError && error.outcome === 'failure') throw error;
    throw new FinancialWorkflowError('Chưa xác nhận được ảnh đã lưu hay chưa (mạng chập chờn hoặc trang tải lại giữa chừng). Xem danh sách ảnh: chưa có thì chụp hoặc chọn lại.', 'unknown', [], error);
  }
  const objectName = uploaded.path || path;
  const { data, error } = await supabase.from('residence_dossier_files').insert({
    kind,
    building_id: buildingId,
    organization_id: organizationId,
    customer_id: kind === 'OWNERSHIP' ? null : customerId ?? null,
    contract_id: contractId ?? null,
    bucket_id: RESIDENCE_DOCS_BUCKET,
    object_name: objectName,
    file_name: displayName.slice(0, 255),
    content_type: contentTypeOf(objectName, prepared.type),
    size_bytes: prepared.size,
    sort_order: Date.now() % 1_000_000_000,
    created_by: user.id,
  }).select(COLUMNS).single();
  if (error && isConfirmedFinancialRejection(error)) {
    try { await deleteFile(RESIDENCE_DOCS_BUCKET, objectName); }
    catch (cleanupError) {
      throw new FinancialWorkflowError('Ảnh đã tải lên nhưng chưa lưu được vào hồ sơ; chưa xác nhận dọn tệp. Đối chiếu đường dẫn trước khi tải lại.', 'partial', [{id:objectName,label:'Tệp cần đối chiếu'}], cleanupError);
    }
    throw new FinancialWorkflowError(error.code === '42501'
      ? 'Bạn không có quyền lưu ảnh hồ sơ tạm trú. Ảnh vừa tải đã được dọn.'
      : 'Chưa lưu được ảnh vào hồ sơ. Ảnh vừa tải đã được dọn; bạn có thể thử lại.', 'failure', [], error);
  }
  if (error || !data?.id || data.object_name !== objectName || data.bucket_id !== RESIDENCE_DOCS_BUCKET) {
    throw new FinancialWorkflowError('Ảnh đã tải lên nhưng chưa xác nhận đã vào hồ sơ. Xem danh sách ảnh: chưa có thì tải lại.', 'partial', [
      {id:objectName,label:'Tệp đã tải lên'}, ...(data?.id ? [{id:data.id,label:'Ảnh hồ sơ cần đối chiếu'}] : []),
    ], error);
  }
  if (uploaded.unverified) await doiChieuTepGuiLai(data.id, objectName, prepared.size);
  progress.completed.push({id:data.id,label:'Ảnh hồ sơ đã lưu'});
  return data as ResidenceDossierFile;
  }, async (prior, userId) => {
    // Đọc được danh sách là kết quả lần trước đã rõ: có dòng thì ảnh đã vào hồ sơ (hiện
    // trong danh sách), không có thì lần trước chưa lưu. Lùi 10 phút phòng lệch đồng hồ máy.
    const tu = new Date(Date.parse(prior.startedAt) - 10 * 60_000).toISOString();
    const lanTruoc = supabase.from('residence_dossier_files').select('id')
      .eq('created_by', userId).eq('building_id', buildingId).eq('kind', kind).gte('created_at', tu);
    const { data: daGhi, error: loiDoc } = await (kind === 'OWNERSHIP'
      ? lanTruoc.is('customer_id', null) : lanTruoc.eq('customer_id', customerId as string));
    if (loiDoc || !Array.isArray(daGhi)) throw new DossierFileError('Chưa kiểm được lần tải trước trên máy chủ. Thử lại khi mạng ổn.');
  });
}

/** Ảnh CT01/LEASE ưu tiên đúng hợp đồng đang chọn; không có thì lấy mọi ảnh của khách; cộng ảnh chỗ ở hợp pháp của toà. */
export function pickDossierFilesForContract(
  customerFiles: ResidenceDossierFile[], ownershipFiles: ResidenceDossierFile[], contractId: string,
): ResidenceDossierFile[] {
  const perKind = (kind: 'CT01' | 'LEASE') => {
    const ofKind = customerFiles.filter(f => f.kind === kind);
    const ofContract = ofKind.filter(f => f.contract_id === contractId);
    return ofContract.length > 0 ? ofContract : ofKind;
  };
  return [...perKind('CT01'), ...perKind('LEASE'), ...ownershipFiles.filter(f => f.kind === 'OWNERSHIP')];
}

/**
 * Ảnh nộp kèm hồ sơ xoá đăng ký: CT01 huỷ + biên bản thanh lý của ĐÚNG hợp đồng đang chọn.
 *
 * Khác ảnh đăng ký, ở đây không lùi về ảnh của hợp đồng khác: CT01 huỷ ghi địa chỉ toà và
 * biên bản ghi ngày thanh lý của một hợp đồng cụ thể, nên khách từng ở hai toà mà dùng ảnh
 * của toà cũ là nộp nhầm giấy sang phường khác. Hai loại ảnh này luôn được tải kèm contract_id.
 */
export function pickDeregistrationFiles(customerFiles: ResidenceDossierFile[], contractId: string): ResidenceDossierFile[] {
  const ofContract = (kind: 'CT01_XOA' | 'THANH_LY') => customerFiles.filter(f => f.kind === kind && f.contract_id === contractId);
  return [...ofContract('CT01_XOA'), ...ofContract('THANH_LY')];
}

/** dd/mm/yyyy → yyyy-mm-dd cho cột date của Postgres. */
function ngayIso(ddmmyyyy: string): string {
  const [d, m, y] = ddmmyyyy.split('/');
  return `${y}-${m}-${d}`;
}

/**
 * Ghi thời hạn đọc được trên ảnh hợp đồng vào chính dòng ảnh đó.
 *
 * Đây là BỘ NHỚ ĐỆM của việc nhận dạng chữ, không phải dữ liệu người dùng nhập:
 * đọc ảnh tốn vài giây và tốn pin trên điện thoại, mở lại hồ sơ không nên đọc lại.
 * `nguon = 'manual'` khi người dùng tự sửa ngày.
 */
export async function luuHanHopDong(
  id: string, from: string, to: string, nguon: 'ocr' | 'manual' = 'ocr',
): Promise<void> {
  return ghiAnhHoSo('residence-dossier-term', id, 'lưu hạn hợp đồng', async (progress) => {
  const { data, error } = await supabase.from('residence_dossier_files')
    .update({ lease_term_from: ngayIso(from), lease_term_to: ngayIso(to), lease_term_source: nguon })
    .eq('id', id).select('id').single();
  if (error) throw error;
  confirmedRecordId(data, 'lưu hạn hợp đồng', id);
  progress.completed.push({id,label:'Ảnh hợp đồng đã cập nhật hạn'});
  });
}

export async function removeDossierFile(id: string): Promise<void> {
  return ghiAnhHoSo('residence-dossier-remove', id, 'xoá ảnh hồ sơ', async (progress) => {
  const { data, error } = await supabase.from('residence_dossier_files')
    .update({ deleted_at: new Date().toISOString() }).eq('id', id).select('id').single();
  if (error) throw error;
  confirmedRecordId(data, 'xoá ảnh hồ sơ', id);
  progress.completed.push({id,label:'Ảnh hồ sơ đã xoá'});
  });
}
