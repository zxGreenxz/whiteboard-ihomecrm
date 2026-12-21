import type { RoomListTable } from "../../src/pages/phong-trong/roomListTable";

export const WIDTH: number;
export const SCALE: number;
export function roomListFont(weight: number, size: number): string;
export function diaChiSoVaDuong(value: string): string;
export function drawRoomList(table: RoomListTable, createCanvas: (width: number, height: number) => HTMLCanvasElement): HTMLCanvasElement;
