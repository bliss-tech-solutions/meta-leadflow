/** Servers run in UTC; everything users read is shown in Indian time. */
const TIME_ZONE = "Asia/Kolkata";

/** e.g. "21 Oct 2026, 6:00 pm" */
export function formatDateTimeIST(date: Date | string | number) {
  return new Date(date).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: TIME_ZONE });
}

/** "today at 6:00 pm", "tomorrow at 6:00 pm", or "on 21 Oct 2026, 6:00 pm" (Indian calendar days). */
export function relativeDateTimeIST(date: Date | string | number, now: Date = new Date()) {
  const dayOf = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(d);
  const target = new Date(date);
  const time = target.toLocaleTimeString("en-IN", { timeStyle: "short", timeZone: TIME_ZONE });
  if (dayOf(target) === dayOf(now)) return `today at ${time}`;
  if (dayOf(target) === dayOf(new Date(now.getTime() + 24 * 60 * 60 * 1000))) return `tomorrow at ${time}`;
  return `on ${formatDateTimeIST(target)}`;
}
