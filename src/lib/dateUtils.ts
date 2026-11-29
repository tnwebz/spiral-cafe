/**
 * Indian Standard Time (IST, UTC+5:30) Formatter Utilities
 * Guarantees correct local time across all Server (Cloudflare Edge UTC) and Client devices.
 * Spiral Cafe, Chengalpattu, Tamil Nadu
 */

export const IST_TIMEZONE = "Asia/Kolkata";

/**
 * Format a Date or timestamp string into IST Time: e.g. "02:30 PM" or "02:30:15 PM"
 */
export function formatTimeIST(
  dateInput: Date | string | number | null | undefined,
  includeSeconds = false
): string {
  if (!dateInput) return "--";
  try {
    const d = typeof dateInput === "object" ? dateInput : new Date(dateInput);
    if (isNaN(d.getTime())) return "--";
    return d.toLocaleTimeString("en-IN", {
      timeZone: IST_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
      ...(includeSeconds ? { second: "2-digit" } : {}),
      hour12: true,
    });
  } catch {
    return "--";
  }
}

/**
 * Format a Date or timestamp string into IST Date: e.g. "29/11/2026", "29 Nov 2026", or "Sun, 29 Nov 2026"
 */
export function formatDateIST(
  dateInput: Date | string | number | null | undefined,
  format: "numeric" | "short" | "full" = "numeric"
): string {
  if (!dateInput) return "--";
  try {
    const d = typeof dateInput === "object" ? dateInput : new Date(dateInput);
    if (isNaN(d.getTime())) return "--";
    if (format === "short") {
      return d.toLocaleDateString("en-IN", {
        timeZone: IST_TIMEZONE,
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    }
    if (format === "full") {
      return d.toLocaleDateString("en-IN", {
        timeZone: IST_TIMEZONE,
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    }
    // "numeric": DD/MM/YYYY
    return d.toLocaleDateString("en-IN", {
      timeZone: IST_TIMEZONE,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  } catch {
    return "--";
  }
}

/**
 * Format full Date & Time in IST: e.g. "29/11/2026, 02:30 PM"
 */
export function formatDateTimeIST(
  dateInput: Date | string | number | null | undefined
): string {
  if (!dateInput) return "--";
  return `${formatDateIST(dateInput, "numeric")}, ${formatTimeIST(dateInput)}`;
}

/**
 * Get current dateStr and timeStr formatted for KOT & Customer Bills in IST
 */
export function getBillDateTimeIST(dateInput: Date | string | number = new Date()): {
  dateStr: string;
  timeStr: string;
} {
  const d = typeof dateInput === "object" ? dateInput : new Date(dateInput);
  return {
    dateStr: formatDateIST(d, "numeric"),
    timeStr: formatTimeIST(d, true),
  };
}
