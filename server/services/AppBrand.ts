/**
 * The primary colour a generated app uses for its own primary actions,
 * captured from the built app during runtime verification. Bump applies it to
 * the confirmation emails it sends for that app so they look like the app.
 */
const NEUTRAL_DARK = '#111827';
const NEUTRAL_LIGHT = '#ffffff';

export interface AppBrand { color: string; onColor: string }

/** Accepts only a fully-resolved sRGB hex, never a CSS expression or variable. */
export function appBrandColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const color = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(color) ? color : null;
}

function channel(color: string, index: number): number {
  const value = parseInt(color.slice(1 + index * 2, 3 + index * 2), 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(color: string): number {
  return 0.2126 * channel(color, 0) + 0.7152 * channel(color, 1) + 0.0722 * channel(color, 2);
}

function contrast(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Email clients cannot recompute this, so the readable text colour for a
 * branded button is chosen here rather than left to a CSS blend mode.
 */
export function appBrand(value: unknown): AppBrand | null {
  const color = appBrandColor(value);
  if (!color) return null;
  const onColor = contrast(color, NEUTRAL_LIGHT) >= contrast(color, NEUTRAL_DARK) ? NEUTRAL_LIGHT : NEUTRAL_DARK;
  return { color, onColor };
}

/** Keeps a very light or very dark brand legible against the message body. */
export function brandOnSurface(brand: AppBrand | null): string {
  if (!brand) return NEUTRAL_DARK;
  return contrast(brand.color, NEUTRAL_LIGHT) >= 3 ? brand.color : NEUTRAL_DARK;
}
