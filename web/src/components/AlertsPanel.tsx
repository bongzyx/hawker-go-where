import { BellOff, BellRing, CalendarClock, ChevronRight, History, LogOut, MessageCircle, Send, ShieldCheck, Star, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { upcomingAlerts } from "../../shared/alerts";
import { LEAD_DAYS, MAX_FAVOURITES } from "../../shared/settings";
import type { Hawker, LogEntry, Me } from "../../shared/types";
import type { Account } from "../lib/account";
import { del, post, put } from "../lib/api";
import { formatRange, relativeDays } from "../lib/dates";
import { closureLabel, statusOn, statusSentence } from "../lib/status";
import { confirmAction, haptics, isTelegram, openExternal, requestWriteAccess } from "../lib/telegram";
import { BannerView, Button, Card, CardTitle, Notice, PanelHeader, ToggleRow, formatStamp } from "./ui";
import { StatusDot } from "./viz";

const BOT = (import.meta.env.VITE_TG_BOT_USERNAME as string | undefined) || "HawkerGoWhereBot";
const APP_LINK = (import.meta.env.VITE_TG_APP_LINK as string | undefined) || "";
/** Opens the Mini App straight on this panel when a t.me/<bot>/<app> link is configured. */
const OPEN_IN_TELEGRAM = APP_LINK ? `${APP_LINK}?startapp=alerts` : `https://t.me/${BOT}`;

type Props = {
  account: Account;
  hawkers: Hawker[];
  favourites: string[];
  onToggleFavourite: (id: string) => void;
  syncError: string | null;
  overLimit: boolean;
  today: string;
  onBack: () => void;
  onOpenHawker: (id: string) => void;
  onAdmin: () => void;
};

export function AlertsPanel(props: Props) {
  const { account } = props;
  const banner = account.settings.banner;
  return (
    <div className="flex min-h-full flex-col">
      <PanelHeader title="Telegram alerts" onBack={props.onBack} />
      <div className="flex flex-col gap-3 px-3 pb-[calc(var(--safe-bottom)+1.5rem)] min-[900px]:px-4">
        {banner && <BannerView text={banner.text} tone={banner.tone} />}
        {account.settings.alertsPaused && (
          <Notice tone="warn">Alerts are paused for everyone right now. Your settings are kept and apply again once they resume.</Notice>
        )}
        {account.status === "loading" && <PanelSkeleton />}
        {account.status === "error" && (
          <Notice tone="error" action={<Button size="sm" variant="secondary" onClick={account.refresh}>Retry</Button>}>
            {account.reason ?? "Couldn't load your alerts."}
          </Notice>
        )}
        {account.status === "signed-out" && <SignedOut account={account} favourites={props.favourites} />}
        {account.status === "ready" && account.me && (
          <>
            {account.me.subscriber ? <Subscribed {...props} me={account.me} /> : <TurnOn {...props} me={account.me} />}
            <Footer me={account.me} account={account} onAdmin={props.onAdmin} />
          </>
        )}
      </div>
    </div>
  );
}

function PanelSkeleton() {
  return (
    <div aria-hidden className="flex animate-pulse flex-col gap-3">
      <div className="h-44 rounded-2xl bg-elevated" />
      <div className="h-28 rounded-2xl bg-elevated" />
    </div>
  );
}

function Pitch({ favouriteCount }: { favouriteCount: number }) {
  const points = [
    { icon: <Star size={16} />, text: favouriteCount ? `Watches the ${favouriteCount} hawker${favouriteCount === 1 ? "" : "s"} you've starred` : "Star the hawkers you eat at" },
    { icon: <BellRing size={16} />, text: "A Telegram message at 8am on days they're closed for cleaning or works" },
    { icon: <CalendarClock size={16} />, text: "Another when NEA changes their dates" },
  ];
  return (
    <div>
      <span className="grid size-11 place-items-center rounded-2xl bg-accent text-accent-text">
        <BellRing size={20} />
      </span>
      <h2 className="mt-3 text-xl leading-tight font-bold">Know before your favourites close</h2>
      <ul className="mt-3 flex flex-col gap-2">
        {points.map((p) => (
          <li key={p.text} className="flex items-start gap-2.5 text-[14px] leading-snug">
            <span className="mt-px shrink-0 text-secondary">{p.icon}</span>
            {p.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- signed out

/** The Telegram Login Widget, which needs BotFather /setdomain to list this site. */
function TelegramLogin({ onAuth }: { onAuth: (user: Record<string, unknown>) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const cb = useRef(onAuth);
  cb.current = onAuth;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    (window as unknown as Record<string, unknown>).hgwTelegramAuth = (user: Record<string, unknown>) => cb.current(user);
    const s = document.createElement("script");
    s.src = "https://telegram.org/js/telegram-widget.js?22";
    s.async = true;
    s.dataset.telegramLogin = BOT;
    s.dataset.size = "large";
    s.dataset.radius = "20";
    s.dataset.onauth = "hgwTelegramAuth(user)";
    s.dataset.requestAccess = "write";
    el.appendChild(s);
    return () => {
      el.innerHTML = "";
    };
  }, []);
  return <div ref={host} className="flex min-h-10 justify-center" />;
}

function SignedOut({ account, favourites }: { account: Account; favourites: string[] }) {
  const [error, setError] = useState<string | null>(null);
  const inTelegram = isTelegram();
  return (
    <Card className="p-5">
      <Pitch favouriteCount={favourites.length} />
      {inTelegram ? (
        <p className="mt-4 text-sm text-secondary">{account.reason}</p>
      ) : (
        <>
          <div className="mt-5 flex flex-col items-center gap-3 rounded-2xl bg-sunken px-4 py-4">
            <p className="text-center text-[13px] text-secondary">Sign in with Telegram so @{BOT} can message you.</p>
            <TelegramLogin
              onAuth={(user) => {
                setError(null);
                account.signIn(user).catch((e) => setError(e instanceof Error ? e.message : "Sign-in failed"));
              }}
            />
          </div>
          {error && (
            <div className="mt-3">
              <Notice tone="error">{error}</Notice>
            </div>
          )}
          <a
            href={OPEN_IN_TELEGRAM}
            target="_blank"
            rel="noreferrer"
            className="pressable mt-3 flex h-11 items-center justify-center gap-2 rounded-full text-[14px] font-semibold text-secondary hover:text-primary"
          >
            <MessageCircle size={16} /> Or open HawkerGoWhere in Telegram
          </a>
          <p className="mt-1 text-center text-[12px] leading-snug text-secondary">
            Your favourites on this device come along when you sign in.
          </p>
        </>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------- turn on

function TurnOn({ account, favourites, me }: Props & { me: Me }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      // Inside Telegram the bot may not be allowed to message yet; Telegram asks the user.
      if (!(await requestWriteAccess())) throw new Error("Telegram needs your OK for the bot to message you.");
      const next = await put<Me>("/api/me/subscription", { enabled: true, favourites: favourites.slice(0, MAX_FAVOURITES) });
      haptics.success();
      account.setMe(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't turn alerts on");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5">
      <Pitch favouriteCount={favourites.length} />
      {error && (
        <div className="mt-4">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <Button className="mt-5 w-full" busy={busy} onClick={turnOn}>
        <BellRing size={16} /> Turn on alerts
      </Button>
      <p className="mt-2.5 text-center text-[12px] leading-snug text-secondary">
        Messages come from @{BOT} to {me.user.firstName ?? "you"}. Turn them off any time.
      </p>
    </Card>
  );
}

// ---------------------------------------------------------------- subscribed

function Subscribed({ account, me, hawkers, favourites, onToggleFavourite, onOpenHawker, today, syncError, overLimit }: Props & { me: Me }) {
  const sub = me.subscriber!;
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const save = async (next: { enabled: boolean }) => {
    // Optimistic: the switch moves at once, the save follows.
    account.setMe({ ...me, subscriber: { ...sub, ...next } });
    setError(null);
    try {
      account.setMe(await put<Me>("/api/me/subscription", next));
    } catch (e) {
      account.setMe(me);
      setError(e instanceof Error ? e.message : "Couldn't save");
    }
  };

  const test = async () => {
    setError(null);
    setNote(null);
    try {
      account.setMe(await post<Me>("/api/me/test"));
      haptics.success();
      setNote("Sent. Check your Telegram chat with the bot.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send a test");
    }
  };

  const remove = async () => {
    if (!(await confirmAction("Turn off alerts and delete your alert settings? Your favourites stay on this device."))) return;
    try {
      account.setMe(await del<Me>("/api/me/subscription"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't turn alerts off");
    }
  };

  const watched = useMemo(() => favourites.map((id) => hawkers.find((h) => h.id === id)).filter((h): h is Hawker => !!h), [favourites, hawkers]);
  const upcoming = useMemo(() => upcomingAlerts(watched, today, LEAD_DAYS, 60), [watched, today]);

  return (
    <>
      <Card>
        <ToggleRow
          checked={sub.enabled}
          onChange={(enabled) => save({ enabled })}
          title={
            <span className="flex items-center gap-2">
              {sub.enabled ? <BellRing size={16} /> : <BellOff size={16} className="text-secondary" />}
              {sub.enabled ? "Alerts are on" : "Alerts are paused"}
            </span>
          }
          description={
            sub.enabled
              ? `Around 8am on closure days, to ${me.user.username ? `@${me.user.username}` : (me.user.firstName ?? "you")}`
              : "Nothing is sent until you turn them back on."
          }
        />
        {!sub.reachable && (
          <div className="mt-3">
            <Notice
              tone="warn"
              action={
                <Button size="sm" variant="secondary" onClick={() => openExternal(`https://t.me/${BOT}`)}>
                  Open bot
                </Button>
              }
            >
              The bot couldn't reach you last time. Open @{BOT}, press Start, then send a test.
            </Notice>
          </div>
        )}
      </Card>

      {error && <Notice tone="error">{error}</Notice>}
      {syncError && <Notice tone="error">{syncError}</Notice>}
      {overLimit && <Notice tone="warn">Only your first {MAX_FAVOURITES} favourites are watched.</Notice>}

      <Card>
        <CardTitle icon={<BellRing />}>Coming up</CardTitle>
        {upcoming.length ? (
          <ul className="-mx-1 flex flex-col">
            {upcoming.slice(0, 12).map(({ hawker, closure, on }) => (
              <li key={`${hawker.id}-${closure.start}`}>
                <button type="button" onClick={() => onOpenHawker(hawker.id)} className="row flex w-full items-start gap-3 rounded-xl px-1 py-2 text-left">
                  <span
                    className="mt-1.5 size-2 shrink-0 rounded-sm"
                    style={{ background: closure.kind === "works" ? "var(--status-works)" : "var(--status-closed)" }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{hawker.name}</span>
                    <span className="block text-[13px] text-secondary">
                      {closureLabel(closure)} · {formatRange(closure.start, closure.end, Number(today.slice(0, 4)))}
                    </span>
                  </span>
                  <span className="shrink-0 pt-0.5 text-right text-[12px] text-secondary">
                    {closure.start <= today ? "Closed now" : relativeDays(today, on)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-secondary">
            {watched.length ? "None of your favourites has a closure in the next two months." : "Star a hawker to see its closures here."}
          </p>
        )}
      </Card>

      <Card>
        <CardTitle icon={<Star />} action={<span className="tabular text-[12px] text-secondary">{watched.length} / {MAX_FAVOURITES}</span>}>
          Watching
        </CardTitle>
        {watched.length ? (
          <ul className="-mx-1 flex flex-col">
            {watched.map((h) => {
              const status = statusOn(h, today);
              return (
                <li key={h.id} className="flex items-center gap-1">
                  <button type="button" onClick={() => onOpenHawker(h.id)} className="row flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1 py-2 text-left">
                    <StatusDot state={status.state} size={9} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{h.name}</span>
                      <span className="block truncate text-[13px] text-secondary">{statusSentence(status, today, today)}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      haptics.tap();
                      onToggleFavourite(h.id);
                    }}
                    aria-label={`Stop watching ${h.name}`}
                    className="pressable grid size-10 shrink-0 place-items-center rounded-full"
                  >
                    <Star size={17} fill="var(--status-soon)" color="var(--status-soon)" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[13px] text-secondary">Tap ☆ on any hawker to watch it. Alerts follow your favourites.</p>
        )}
      </Card>

      {me.log.length > 0 && (
        <Card>
          <CardTitle icon={<History />}>Recent messages</CardTitle>
          <LogLines log={me.log} />
        </Card>
      )}

      {note && <Notice tone="ok">{note}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" className="flex-1" onClick={test}>
          <Send size={15} /> Send a test
        </Button>
        <Button variant="danger" className="flex-1" onClick={remove}>
          <Trash2 size={15} /> Turn off
        </Button>
      </div>
    </>
  );
}

const KIND_LABEL: Record<LogEntry["kind"], string> = {
  closure: "Closure alert",
  change: "Date change",
  test: "Test",
  broadcast: "Announcement",
  welcome: "Alerts turned on",
};

export function LogLines({ log, nameOf }: { log: LogEntry[]; nameOf?: (chatId: number) => string }) {
  return (
    <ul className="flex flex-col divide-y divide-line">
      {log.map((e) => (
        <li key={e.id} className="flex items-start gap-2.5 py-2 first:pt-0 last:pb-0">
          <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: e.ok ? "var(--status-open)" : "var(--status-closed)" }} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[13px] font-semibold">
                {nameOf ? `${nameOf(e.chatId)} · ` : ""}
                {KIND_LABEL[e.kind]}
              </span>
              <span className="tabular shrink-0 text-[11px] text-secondary">{formatStamp(e.sentAt)}</span>
            </span>
            {e.summary && <span className="block text-[12px] leading-snug [overflow-wrap:anywhere] text-secondary">{e.summary}</span>}
            {!e.ok && e.error && <span className="block text-[12px] leading-snug text-closed">{e.error}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Footer({ me, account, onAdmin }: { me: Me; account: Account; onAdmin: () => void }) {
  return (
    <>
      {me.isAdmin && (
        <button type="button" onClick={onAdmin} className="row flex w-full items-center gap-3 rounded-2xl bg-elevated p-4 text-left">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-accent-text">
            <ShieldCheck size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold">Admin</span>
            <span className="block text-[13px] text-secondary">Subscribers, alert runs, announcements, settings</span>
          </span>
          <ChevronRight size={16} className="shrink-0 text-secondary" />
        </button>
      )}
      <p className="flex flex-wrap items-center justify-center gap-x-2 pt-1 text-center text-[12px] text-secondary">
        <span>
          Signed in as {me.user.firstName ?? "Telegram user"}
          {me.user.username ? ` (@${me.user.username})` : ""}
          {me.via === "dev" ? " · local dev" : ""}
        </span>
        {me.via === "session" && (
          <button type="button" onClick={account.signOut} className="inline-flex items-center gap-1 font-semibold text-primary">
            <LogOut size={12} /> Sign out
          </button>
        )}
      </p>
      <p className="text-center text-[11px] leading-snug text-secondary">
        Closure dates are NEA's and can change; check before you go.
      </p>
    </>
  );
}
