import { useSlowFlag } from './LoadingState';

/** Phần của một query TanStack mà việc đợi cần biết. */
export interface ExtraSource {
  isLoading: boolean;
  isFetched: boolean;
  failureCount: number;
}

/**
 * Nguồn phụ (hỏi kèm số chính) còn đang tải LẦN ĐẦU và chưa hỏng lượt nào. Hỏng một lượt, mất mạng, hoặc đang tải lại sau
 * lỗi thì thôi đợi: nội dung chính hiện như khi không có nguồn đó, và đã hiện rồi thì không ẩn đi nữa.
 */
export const stillFirstLoad = (source: ExtraSource): boolean =>
  source.isLoading && !source.isFetched && source.failureCount === 0;

/** Đợi nguồn phụ, nhưng không quá 8 giây (mốc «mạng chậm» của LoadingState). */
export function useBoundedWait(waiting: boolean): boolean {
  return !useSlowFlag(waiting) && waiting;
}
