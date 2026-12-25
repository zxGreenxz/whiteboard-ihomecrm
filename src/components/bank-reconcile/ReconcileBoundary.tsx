import { Component, type ReactNode } from 'react';

// Không tải lại trang khi mất chunk. Phần thu và dữ liệu đang nhập phải còn nguyên.
export class ReconcileBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? null : this.props.children; }
}
