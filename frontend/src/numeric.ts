/** Empty/incomplete numeric edits never become a full-scale output command. */
export function committedNumber(
  draft: string,
  min: number,
  max: number,
): number | null {
  if (!draft.trim()) return null;
  const value = Number(draft);
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : null;
}
