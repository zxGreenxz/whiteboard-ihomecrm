import { Component, type ReactNode } from 'react';

// Phần thu và dữ liệu đang nhập phải còn nguyên khi khối đối soát hỏng. Riêng mất chunk thì chỗ nạp lười
// phải bọc importInBackground, nếu không trình phục hồi chung ở main.tsx tải lại cả trang trước khi tới đây.
export class ReconcileBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? null : this.props.children; }
}
