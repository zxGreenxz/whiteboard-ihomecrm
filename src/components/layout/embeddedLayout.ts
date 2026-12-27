import { createContext, useContext } from 'react';

/**
 * true khi trang đang được dựng TRONG khung nổi của Bảng chính (`/bang-chinh`).
 *
 * Mỗi trang tự bọc `MainLayout`, nên dựng nguyên trang vào khung nổi sẽ kéo theo thanh bên và
 * thanh đầu trang lần thứ hai. MainLayout đọc cờ này và chỉ vẽ phần nội dung.
 */
const EmbeddedLayoutContext = createContext(false);

export const EmbeddedLayoutProvider = EmbeddedLayoutContext.Provider;

export const useEmbeddedLayout = (): boolean => useContext(EmbeddedLayoutContext);
