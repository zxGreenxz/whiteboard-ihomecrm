export interface MauVa { ten: string; md5Cu: string; md5Moi: string; cap: [string, string][] }
export interface HamSong { ten: string; tep: string; va: string[]; than: string; sql: string }
export function mauVaCua(sql: string): MauVa[];
export function thanHamSong(ten: string, luaChon?: { truoc?: string }): HamSong;
