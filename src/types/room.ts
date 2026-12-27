export type RoomStatus = 'AVAILABLE' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE' | 'UNAVAILABLE';

export interface Room {
  id: string;
  building_id: string;
  name: string;
  code: string | null;
  room_type?: string | null;
  floor: number;
  status: RoomStatus;
  area: number | null;
  max_occupants: number | null;
  rent_price: number;
  deposit_amount: number;
  description: string | null;
  images: any;
  amenities: any;
  invoice_template_id: string | null;
  lease_template_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface RoomWithRelations extends Room {
  building?: {
    id: string;
    name: string;
    code: string | null;
  } | null;
}

/**
 * Dòng phòng của danh sách / ô chọn (`useRooms`): KHÔNG có `images`. Ảnh chiếm 60 % dung lượng danh sách mà chỉ màn sửa
 * ảnh Sale phòng dùng; màn đó gọi `useRoomsWithImages`. Kiểu bỏ hẳn trường này để mã nào lỡ đọc `images` từ danh sách
 * nhẹ thì TypeScript báo ngay — đọc nhầm rồi lưu lại sẽ xoá sạch ảnh phòng.
 */
export type RoomListRow = Omit<RoomWithRelations, 'images'>;

export interface RoomFormData {
  building_id: string;
  floor: number;
  name: string;
  rent_price: number;
  deposit_amount: number;
  area?: number | null;
  max_occupants?: number | null;
  status: RoomStatus;
  invoice_template_id?: string | null;
  lease_template_id?: string | null;
}
