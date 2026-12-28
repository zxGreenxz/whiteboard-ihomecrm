import type { ComponentProps } from 'react';
import AutomationPanel from '../AutomationPanel';
import { ChatScreen } from '../ui/Layer';

interface Props extends ComponentProps<typeof AutomationPanel> { open: boolean; onClose: () => void }

/** Màn «Tự động hoá» của điện thoại. Mục nào mở ra cũng nằm đè lên màn này, đóng mục là thấy lại nó. */
export default function AutomationScreen({ open, onClose, ...panel }: Props) {
  return (
    <ChatScreen open={open} onClose={onClose} title="Tự động hoá" backLabel="Về danh sách">
      <AutomationPanel {...panel} />
    </ChatScreen>
  );
}
