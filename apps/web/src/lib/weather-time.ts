export function formatWeatherTimestamp(
  value: string | null | undefined,
  timezone: string | null | undefined
): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;

  const options = {
    dateStyle: "medium",
    timeStyle: "short",
    timeZoneName: "short"
  } as const;
  try {
    return new Intl.DateTimeFormat("id-ID", {
      ...options,
      timeZone: timezone?.trim() || "Asia/Jakarta"
    }).format(date);
  } catch {
    // A malformed or obsolete farm timezone must not crash the GIS workspace.
    return new Intl.DateTimeFormat("id-ID", {
      ...options,
      timeZone: "UTC"
    }).format(date);
  }
}
