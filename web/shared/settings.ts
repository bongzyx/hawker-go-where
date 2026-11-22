/**
 * Alerts are deliberately not configurable per person: one message around
 * 8am Singapore time on the day a favourite is closed, plus a message when
 * NEA changes a favourite's dates. The admin (ADMIN_IDS only) can pause
 * everything and show a banner; that is stored in D1 (meta key "settings").
 */

export type BannerTone = "info" | "warn";

/** Days before a closure starts that the alert goes out: 0, on the day itself. */
export const LEAD_DAYS = 0;
/** SGT hour from which the daily alerts go out (the cron runs 8–11am to catch up). */
export const ALERT_HOUR = 8;
/** Most hawkers one person can watch. */
export const MAX_FAVOURITES = 30;

export type AppSettings = {
  /** Kill switch: the cron sends nothing while true. */
  alertsPaused: boolean;
  /** Shown in the list and alerts panels when enabled. */
  banner: { enabled: boolean; text: string; tone: BannerTone };
};

export const DEFAULT_SETTINGS: AppSettings = {
  alertsPaused: false,
  banner: { enabled: false, text: "", tone: "info" },
};

export function mergeSettings(stored: Partial<AppSettings> | null | undefined): AppSettings {
  return {
    alertsPaused: Boolean(stored?.alertsPaused),
    banner: { ...DEFAULT_SETTINGS.banner, ...(stored?.banner ?? {}) },
  };
}

/** What every visitor gets. */
export type PublicSettings = { alertsPaused: boolean; banner: AppSettings["banner"] | null };

export function publicSettings(s: AppSettings): PublicSettings {
  return { alertsPaused: s.alertsPaused, banner: s.banner.enabled && s.banner.text.trim() ? s.banner : null };
}

export function validateSettings(input: AppSettings): AppSettings {
  const text = String(input?.banner?.text ?? "").trim().slice(0, 280);
  return {
    alertsPaused: Boolean(input?.alertsPaused),
    banner: { enabled: Boolean(input?.banner?.enabled) && !!text, text, tone: input?.banner?.tone === "warn" ? "warn" : "info" },
  };
}
