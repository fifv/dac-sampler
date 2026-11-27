export type SliderScale = 'linear' | 'log';
export function sliderPosition(value: number, min: number, max: number, scale: SliderScale): number {
  if (max <= min) return 0;
  const v = Math.max(min, Math.min(max, value));
  return scale === 'log' && min > 0 ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min);
}
export function sliderValue(position: number, min: number, max: number, scale: SliderScale, step: number): number {
  const p = Math.max(0, Math.min(1, position));
  if (p === 0 || max <= min) return min;
  if (p === 1) return max;
  const v = scale === 'log' && min > 0 ? min * (max / min) ** p : min + (max - min) * p;
  return Math.max(min, Math.min(max, Number((min + Math.round((v - min) / step) * step).toFixed(9))));
}
export function sliderKeyValue(key: string, value: number, min: number, max: number, step: number, fine: number, shift: boolean, alt: boolean): number | null {
  if (key === 'Home') return min;
  if (key === 'End') return max;
  if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','PageUp','PageDown'].includes(key)) return null;
  const sign = ['ArrowLeft','ArrowDown','PageDown'].includes(key) ? -1 : 1;
  const increment = (shift ? fine : alt ? step * 5 : step) * (key.startsWith('Page') ? 10 : 1);
  return Math.max(min, Math.min(max, Number((value + sign * increment).toFixed(9))));
}
