// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Building, Room } from '../sampleData';
vi.mock('@/hooks/useAuth',()=>({useSession:()=>({data:null})}));
vi.mock('@/hooks/useMyPermissions',()=>({useMyPermissions:()=>({data:null})}));
vi.mock('../QuickDepositModal',()=>({QuickDepositModal:()=>null}));
vi.mock('../LockRoomModal',()=>({LockRoomModal:()=>null}));
import PhongTrongPage from '../PhongTrongPage';
const room:Room={id:'r',no:101,code:'101',buildingId:'b',buildingName:'Tòa A',buildingArea:'',buildingAddr:'',floor:1,type:'Studio',price:3,area:20,status:'free',amenities:[],availDate:null,imgCount:0,phClass:'',x:0,y:0,w:1,h:1,saleNote:'Ưu đãi cũ'};
const building:Building={id:'b',code:'b',name:'Tòa A',area:'',district:'Q1',address:'',manager:'',phone:'',lift:false,policy:'',floors:[],rooms:[room],freeCount:1,total:1};
beforeEach(()=>{localStorage.clear();sessionStorage.clear();});
afterEach(cleanup);

it('tổng trước lọc và trạng thái sau lọc là hai thông tin riêng', () => {
  render(<PhongTrongPage buildings={[{ ...building, freeCount: 3, rooms: [
    room, { ...room, id: 'soon', price: 4.5, status: 'soon' }, { ...room, id: 'pass', price: 5, status: 'pass' },
    { ...room, id: 'rented', price: 1.5, status: 'rented' },
  ] }]} />);
  expect(screen.getByText(/1 trống sẵn · 1 sắp trống · 1 pass/)).toBeTruthy();
  fireEvent.click(screen.getByText('< 4tr'));
  expect(screen.getByText('1 tòa · 3 đang chào')).toBeTruthy();
  expect(screen.getByText('Theo bộ lọc · 1 đang chào')).toBeTruthy();
  expect(screen.getByText(/1 trống sẵn · 0 sắp trống · 0 pass/)).toBeTruthy();
});

it('phòng đang chuẩn bị không cộng vào phòng trống sẵn', () => {
  render(<PhongTrongPage buildings={[{ ...building, rooms: [{ ...room, saleFact: { kind: 'preparing', label: 'Đang chuẩn bị', availableOn: null } }] }]} />);
  expect(screen.getByText(/0 trống sẵn · 0 sắp trống · 0 pass · 1 đang chuẩn bị/)).toBeTruthy();
});

it('khu vực lạ còn lưu từ bản trước (tên cụm «JOEY»): coi như Tất cả, không ra danh sách rỗng', () => {
  sessionStorage.setItem('flt:phong-trong:district', JSON.stringify('JOEY'));
  render(<PhongTrongPage buildings={[building]} />);
  expect(screen.getByText('1 tòa · 1 đang chào')).toBeTruthy();
  expect(document.querySelector('.dist-chip.on')?.textContent).toBe('Tất cả');
});
