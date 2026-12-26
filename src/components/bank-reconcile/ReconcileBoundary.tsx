import { Component, type ReactNode } from 'react';

// Phần thu và dữ liệu đang nhập phải còn nguyên khi khối đối soát hỏng. Riêng mất chunk thì chỗ nạp lười
// phải bọc importInBackground, nếu không trình phục hồi chung ở main.tsx tải lại cả trang trước khi tới đây.
// Khối đi kèm form thì hỏng là ẩn. Khối người dùng tự mở phải truyền `fallback`, nếu không họ chỉ thấy khoảng trắng.
type Props = { children: ReactNode; fallback?: (cause: unknown) => ReactNode };
export class ReconcileBoundary extends Component<Props, { failure?: { cause: unknown } }> {
  override state: { failure?: { cause: unknown } } = {};
  static getDerivedStateFromError(cause: unknown) { return { failure: { cause } }; }
  override render() {
    const { failure } = this.state;
    return failure ? this.props.fallback?.(failure.cause) ?? null : this.props.children;
  }
}
