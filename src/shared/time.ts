export function nowIso(): string {
  return new Date().toISOString();
}

export function jstDayKey(date = new Date()): string {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
