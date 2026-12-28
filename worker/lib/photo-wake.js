// Chỉ báo có phiên vừa hoàn tất. Cơ sở dữ liệu xác minh lease và chọn ảnh,
// không lấy công ty, người hay đường dẫn ảnh từ bản tin Realtime.
export function createPhotoWake({ client, instanceId, orgs, active, log }) {
  let timer, running = false, pending = false;
  function signal() {
    if (!active()) return;
    pending = true;
    if (!timer && !running) timer = setTimeout(drain, 300);
  }
  async function drain() {
    timer = undefined;
    pending = false;
    if (!active()) return;
    running = true;
    try {
      const { data, error } = await client.rpc('work_ai_photo_wake_v1', {
        p_instance_id: instanceId,
        p_org_ids: orgs.length ? orgs : null,
      }).abortSignal(AbortSignal.timeout(8_000));
      if (error) throw error;
      if (data > 0) log('đã xếp ảnh kiểm tra qua Realtime');
    } catch {
      // Không thử lại liên tục hoặc chặn đường gửi tin. Lịch SQL vẫn quét bù.
      log('không xếp được ảnh qua Realtime, chờ lịch quét bù');
    } finally {
      running = false;
      if (pending) signal();
    }
  }
  return signal;
}
