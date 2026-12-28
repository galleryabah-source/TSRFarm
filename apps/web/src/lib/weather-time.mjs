export function formatWeatherTimestamp(value, timezone) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;

  const options = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short"
  };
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
