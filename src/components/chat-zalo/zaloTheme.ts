// Màu của avatar chữ trong Chat Zalo, khi người đó chưa có ảnh.
import type { CSSProperties } from 'react';
import type { ToneKey } from './types';

/** Màu nền/chữ avatar theo tông. */
export const TONE: Record<ToneKey, { bg: string; fg: string }> = {
  emerald: { bg: 'hsl(152 40% 90%)', fg: 'hsl(152 69% 28%)' },
  blue: { bg: 'hsl(214 95% 92%)', fg: 'hsl(224 76% 48%)' },
  purple: { bg: 'hsl(269 100% 95%)', fg: 'hsl(273 67% 45%)' },
  orange: { bg: 'hsl(34 100% 92%)', fg: 'hsl(17 88% 42%)' },
  rose: { bg: 'hsl(0 86% 94%)', fg: 'hsl(0 70% 48%)' },
  slate: { bg: 'hsl(210 40% 93%)', fg: 'hsl(215 25% 35%)' },
};

export function toneOf(tone?: ToneKey | null) {
  return TONE[(tone as ToneKey) ?? 'emerald'] ?? TONE.emerald;
}

/** Style avatar tròn theo tông. */
export function avatarStyle(tone: ToneKey | null | undefined, size = 46, fontSize = 15): CSSProperties {
  const c = toneOf(tone);
  return {
    width: size,
    height: size,
    borderRadius: '50%',
    background: c.bg,
    color: c.fg,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontWeight: 700,
    fontSize,
    flex: 'none',
  };
}
