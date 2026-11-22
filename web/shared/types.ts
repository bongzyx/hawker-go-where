/**
 * The API contract, shared by the Worker (which produces it) and the frontend
 * (which consumes it). Raw data.gov.sg fields never leave the Worker.
 */

export type ClosureKind = "cleaning" | "works";

export type Closure = {
  kind: ClosureKind;
  /** 1–4 for quarterly cleaning, null for other works. */
  quarter: number | null;
  /** ISO dates (YYYY-MM-DD), inclusive. Null when the source says TBC/NA. */
  start: string | null;
  end: string | null;
  /** Source explicitly says "TBC" for this slot. */
  tbc: boolean;
  remarks: string | null;
};

export type Hawker = {
  /** Stable slug derived from the display name. Safe for URLs and Telegram start params. */
  id: string;
  /** Common name, e.g. "Hong Lim Food Centre and Market". */
  name: string;
  /** Location-style name from the source, e.g. "Upper Cross Street Blk 531A". */
  altName: string | null;
  address: string;
  postalCode: string | null;
  lat: number;
  lng: number;
  photoUrl: string | null;
  description: string | null;
  foodStalls: number;
  marketStalls: number;
  isNew: boolean;
  googleMapsUrl: string | null;
  closures: Closure[];
  /**
   * "nea": on NEA's list (run by NEA, a town council or an SEHC operator), with closure dates.
   * "private": run outside NEA (e.g. Lau Pa Sat). No closure dates are published for these.
   */
  source: HawkerSource;
  /** Who runs a private centre, e.g. "Kopitiam (FairPrice Group)". Null for NEA centres. */
  operator: string | null;
  /** The centre's own website and socials. Empty for NEA centres. */
  links: HawkerLink[];
  /** Attribution for photos that need it (Wikimedia Commons). */
  photoCredit: { text: string; url: string } | null;
};

export type HawkerSource = "nea" | "private";

export type HawkerLink = { kind: "website" | "facebook" | "instagram" | "wikipedia"; url: string };

export type HawkersPayload = {
  version: 1;
  /** data.gov.sg's own last-modified timestamp for the dataset. */
  lastModified: string;
  /** When this Worker last pulled the source. */
  fetchedAt: string;
  count: number;
  hawkers: Hawker[];
};

// ------------------------------------------------------------------ alerts

export type TgUser = { id: number; firstName: string | null; username: string | null; photoUrl?: string | null };

/** A Telegram user who turned alerts on. chatId is their user id. */
export type Subscriber = {
  chatId: number;
  firstName: string | null;
  username: string | null;
  enabled: boolean;
  /** False once Telegram reports the bot was blocked or the account is gone. */
  reachable: boolean;
  blocked: boolean;
  blockedReason: string | null;
  lastCheckedOn: string | null;
  createdAt: string;
  updatedAt: string;
  /** Hawker ids. */
  favourites: string[];
};

export type SubscriptionInput = {
  enabled: boolean;
  /** Replaces the watch list when present. */
  favourites?: string[];
};

export type LogKind = "closure" | "change" | "test" | "broadcast" | "welcome";

export type LogEntry = {
  id: number;
  chatId: number;
  kind: LogKind;
  summary: string | null;
  ok: boolean;
  error: string | null;
  sentAt: string;
};

export type Me = {
  user: TgUser;
  /** How the caller signed in: inside Telegram, with the web login, or the local dev stand-in. */
  via: "telegram" | "session" | "dev";
  isAdmin: boolean;
  isOwner: boolean;
  subscriber: Subscriber | null;
  log: LogEntry[];
};

export type AlertRun = {
  at: string;
  trigger: "cron" | "manual";
  /** SGT hour the run counted as. */
  hour: number;
  paused: boolean;
  error: string | null;
  /** Subscribers whose daily check ran. */
  checked: number;
  closureMessages: number;
  changeMessages: number;
  failed: number;
  /** Watched hawkers whose upcoming dates changed. */
  changedHawkers: number;
  /** Stopped early at the per-run send cap; the rest go next hour. */
  capped: boolean;
};

export type AdminStats = {
  total: number;
  active: number;
  paused: number;
  unreachable: number;
  blocked: number;
  watched: number;
  sent7d: number;
  failed7d: number;
};

export type AdminPayload = {
  subscribers: Subscriber[];
  log: LogEntry[];
  runs: AlertRun[];
  settings: import("./settings").AppSettings;
  owners: number[];
  stats: AdminStats;
};
