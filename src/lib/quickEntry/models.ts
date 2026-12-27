// Tên dễ đọc của các mô hình AI mà hàm máy chủ quick-entry có thể dùng, để ghi trên thẻ nháp và sau khi chép lời.
// Danh sách PHẢI khớp danh sách cho phép của máy chủ (STT_CHOICES / READ_MODEL_CHOICES / READ_EFFORTS) — test đọc mã
// máy chủ giữ hai bên khớp. Web không còn ô chọn mô hình: ô đó đi cùng trang «Báo chi nhanh» đã bỏ 22/12/2026; máy chủ tự chọn.
// Số liệu ở `hint` là số đo 01/10/2026 (chép giọng: 64 đoạn tiếng Việt sạch + ồn; đọc: câu ngắn, mức thấp).

export interface ModelOption {
  id: string;
  label: string;
  hint: string;
}

export const STT_OPTIONS: readonly ModelOption[] = [
  { id: "google/chirp-3", label: "Google Chirp 3", hint: "đúng 64/64 · ~3 giây" },
  { id: "deepgram/nova-3", label: "Deepgram Nova 3", hint: "đúng 62/64 · ~1,4 giây" },
  { id: "openai/whisper-1", label: "OpenAI Whisper", hint: "đúng 62/64 · ~1,4 giây" },
  { id: "google/gemini-3.5-transcribe", label: "Gemini 3.5 Transcribe", hint: "đúng 60/64 · ~4 giây" },
  { id: "openai/whisper-large-v3", label: "Whisper Large v3", hint: "đúng 59/64 · rẻ nhất" },
];

export const READ_MODELS: readonly ModelOption[] = [
  { id: "cx/gpt-6.1-sol", label: "GPT-6.1 Sol", hint: "~5,5 giây" },
  { id: "cx/gpt-6-astra", label: "GPT-6 Astra", hint: "~5,5 giây" },
  { id: "cx/gpt-6-sol", label: "GPT-6 Sol", hint: "~4,5 giây" },
  { id: "cx/gpt-6-luna", label: "GPT-6 Luna", hint: "~3,5 giây" },
  // 28/10/2026 thay GPT-5.6 Terra (đo 02/10: 421 câu chi thật, mức thấp, đúng 98,6%, trung vị 2,7 giây); bản 6.1 chưa đo lại (thử 10 câu mẫu 28/10: đúng hạng mục 10/10, trung vị 2,1 giây).
  { id: "cx/gpt-6.1-terra", label: "GPT-6.1 Terra", hint: "~2 giây · mặc định của máy chủ" },
  { id: "cx/gpt-5.6-luna", label: "GPT-5.6 Luna", hint: "~4,5 giây" },
];

/** Mức suy nghĩ của 9router (hậu tố "(mức)" sau id; rỗng = tự động). */
export const READ_EFFORTS: readonly ModelOption[] = [
  { id: "", label: "Tự động", hint: "" },
  { id: "minimal", label: "Tối thiểu", hint: "nhanh nhất" },
  { id: "low", label: "Thấp", hint: "nhanh" },
  { id: "medium", label: "Vừa", hint: "" },
  { id: "high", label: "Cao", hint: "chậm hơn" },
  { id: "xhigh", label: "Rất cao", hint: "chậm" },
  { id: "max", label: "Tối đa", hint: "chậm, ~15 giây" },
  { id: "ultra", label: "Ultra", hint: "chậm nhất" },
];

/** Tên dễ đọc cho id mô hình máy chủ báo đã trả lời (header x-quick-entry-model); id lạ ⇒ chính id. */
export function modelLabel(id: string | null | undefined): string {
  if (!id) return "";
  const bare = id.replace(/^[a-z0-9]+:/, "");
  const stt = STT_OPTIONS.find((o) => o.id === bare);
  if (stt) return stt.label;
  const m = /^([^()]+)(?:\(([a-z]+)\))?$/.exec(bare);
  const family = m ? READ_MODELS.find((o) => o.id === m[1]) : undefined;
  if (!m || !family) return id;
  const effort = READ_EFFORTS.find((o) => o.id === (m[2] ?? ""));
  return `${family.label} · ${(effort?.label ?? m[2] ?? "").toLowerCase()}`;
}
