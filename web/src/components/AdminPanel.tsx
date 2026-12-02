import {
  Ban,
  CalendarClock,
  Crown,
  Eye,
  Loader2,
  Megaphone,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  Star,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { upcomingAlerts } from "../../shared/alerts";
import { LEAD_DAYS, type AppSettings } from "../../shared/settings";
import type { AdminPayload, AlertRun, Hawker, LogEntry, Me, Subscriber } from "../../shared/types";
import { api, del, post, put } from "../lib/api";
import { addDays, formatDay } from "../lib/dates";
import { statusOn } from "../lib/status";
import { confirmAction, haptics } from "../lib/telegram";
import { LogLines } from "./AlertsPanel";
import { ScrollRow } from "./ScrollRow";
import { Avatar, Badge, BannerView, Button, Card, CardTitle, Notice, OptionChips, PanelHeader, Sheet, ToggleRow, formatStamp } from "./ui";
import { StatusDot } from "./viz";

type Section = "overview" | "people" | "broadcast" | "settings" | "logs";
type Payload = AdminPayload & { lastRunAt: string | null };

const SECTIONS: { key: Section; label: string; icon: ReactNode }[] = [
  { key: "overview", label: "Overview", icon: <Eye size={14} /> },
  { key: "people", label: "People", icon: <Users size={14} /> },
  { key: "broadcast", label: "Announce", icon: <Megaphone size={14} /> },
  { key: "settings", label: "Settings", icon: <Settings2 size={14} /> },
  { key: "logs", label: "Logs", icon: <CalendarClock size={14} /> },
];

const live = (s: Subscriber) => s.enabled && !s.blocked && s.reachable;

export function personName(s: Pick<Subscriber, "firstName" | "username" | "chatId">): string {
  return s.firstName || (s.username ? `@${s.username}` : `User ${s.chatId}`);
}

function initialSection(): Section {
  const v = new URLSearchParams(window.location.search).get("admin");
  return SECTIONS.some((s) => s.key === v) ? (v as Section) : "overview";
}

export function AdminPanel({
  me,
  hawkers,
  today,
  onBack,
  onSettingsSaved,
}: {
  me: Me;
  hawkers: Hawker[];
  today: string;
  onBack: () => void;
  onSettingsSaved: () => void;
}) {
  const [section, setSection] = useState<Section>(initialSection);
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      setData(await api<Payload>("/api/admin"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const go = (s: Section) => {
    haptics.select();
    setSection(s);
    const url = new URL(window.location.href);
    url.searchParams.set("admin", s);
    window.history.replaceState(window.history.state, "", url);
  };

  const byId = useMemo(() => new Map(hawkers.map((h) => [h.id, h])), [hawkers]);
  const patchSub = (s: Subscriber | null, chatId: number) =>
    setData((d) => d && { ...d, subscribers: s ? d.subscribers.map((x) => (x.chatId === chatId ? s : x)) : d.subscribers.filter((x) => x.chatId !== chatId) });

  return (
    <div className="flex min-h-full flex-col">
      <PanelHeader
        title="Admin"
        onBack={onBack}
        action={
          <button type="button" onClick={load} aria-label="Refresh" className="pressable grid size-10 place-items-center rounded-full bg-sunken">
            <RefreshCw size={16} className={loading ? "animate-spin" : undefined} />
          </button>
        }
      />
      <div className="mx-auto w-full max-w-5xl px-3 sm:px-6">
        <ScrollRow activeKey={section} className="no-scrollbar -mx-3 flex gap-1.5 px-3 pb-3 sm:mx-0 sm:px-0">
          {SECTIONS.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={section === s.key}
              onClick={() => go(s.key)}
              className="pressable flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold"
              style={{
                background: section === s.key ? "var(--accent)" : "var(--surface-sunken)",
                color: section === s.key ? "var(--accent-text)" : "var(--text-primary)",
              }}
            >
              {s.icon}
              {s.label}
            </button>
          ))}
        </ScrollRow>

        <div className="pb-[calc(var(--safe-bottom)+2rem)]">
          {error && <Notice tone="error" action={<Button size="sm" variant="secondary" onClick={load}>Retry</Button>}>{error}</Notice>}
          {!data && !error && (
            <div className="grid animate-pulse grid-cols-2 gap-2 sm:grid-cols-4">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="h-20 rounded-2xl bg-elevated" />
              ))}
            </div>
          )}
          {data && section === "overview" && (
            <Overview
              data={data}
              byId={byId}
              today={today}
              onRan={(run) => {
                setData((d) => d && { ...d, runs: [run, ...d.runs] });
                void load();
              }}
              onResume={async () => {
                const { settings } = await put<{ settings: AppSettings }>("/api/admin/settings", { ...data.settings, alertsPaused: false });
                setData((d) => d && { ...d, settings });
                onSettingsSaved();
              }}
            />
          )}
          {data && section === "people" && <People data={data} hawkers={hawkers} byId={byId} today={today} meId={me.user.id} onChange={patchSub} />}
          {data && section === "broadcast" && <Broadcast data={data} />}
          {data && section === "settings" && (
            <SettingsSection
              data={data}
              onSaved={(settings) => {
                setData((d) => d && { ...d, settings });
                onSettingsSaved();
              }}
            />
          )}
          {data && section === "logs" && <Logs data={data} />}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ overview

function Tile({ label, value, tone }: { label: string; value: number; tone?: "danger" | "warn" }) {
  const colour = value && tone ? (tone === "danger" ? "var(--status-closed)" : "var(--status-soon)") : undefined;
  return (
    <div className="rounded-2xl bg-elevated px-4 py-3">
      <div className="tabular text-2xl leading-tight font-bold" style={{ color: colour }}>
        {value}
      </div>
      <div className="text-[13px] text-secondary">{label}</div>
    </div>
  );
}

function runLine(r: AlertRun): string {
  if (r.error) return `Failed: ${r.error}`;
  if (r.paused) return "Skipped, alerts paused";
  const parts = [`${r.checked} checked`, `${r.closureMessages} closure`, `${r.changeMessages} change`];
  if (r.failed) parts.push(`${r.failed} failed`);
  if (r.capped) parts.push("hit the send cap, rest next run");
  return parts.join(" · ");
}

function Overview({
  data,
  byId,
  today,
  onRan,
  onResume,
}: {
  data: Payload;
  byId: Map<string, Hawker>;
  today: string;
  onRan: (r: AlertRun) => void;
  onResume: () => Promise<void>;
}) {
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);

  // Who the next week of daily checks will message (before de-duplication of anything already sent today).
  const forecast = useMemo(() => {
    const end = addDays(today, 6);
    const days = new Map<string, { people: Set<number>; closures: number }>();
    for (const s of data.subscribers.filter(live)) {
      const mine = s.favourites.map((id) => byId.get(id)).filter((h): h is Hawker => !!h);
      for (const a of upcomingAlerts(mine, today, LEAD_DAYS, 21)) {
        if (a.on > end) continue;
        const d = days.get(a.on) ?? { people: new Set(), closures: 0 };
        d.people.add(s.chatId);
        d.closures++;
        days.set(a.on, d);
      }
    }
    return [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [data.subscribers, byId, today]);

  const popular = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of data.subscribers) for (const id of s.favourites) counts.set(id, (counts.get(id) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [data.subscribers]);

  const run = async () => {
    if (!(await confirmAction("Run the alert check now for everyone not yet checked today?"))) return;
    setRunning(true);
    setRunError(null);
    try {
      const { run } = await post<{ run: AlertRun }>("/api/admin/run");
      haptics.success();
      onRan(run);
    } catch (e) {
      setRunError(e instanceof Error ? e.message : "Run failed");
    } finally {
      setRunning(false);
    }
  };

  const s = data.stats;
  return (
    <div className="flex flex-col gap-3">
      {data.settings.alertsPaused && (
        <Notice
          tone="warn"
          action={
            <Button size="sm" variant="secondary" busy={resuming} onClick={() => {
              setResuming(true);
              void onResume().finally(() => setResuming(false));
            }}>
              Resume
            </Button>
          }
        >
          <span className="flex items-center gap-1.5 text-primary">
            <PauseCircle size={14} /> Alerts are paused for everyone.
          </span>
        </Notice>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Subscribers" value={s.total} />
        <Tile label="Active" value={s.active} />
        <Tile label="Paused by user" value={s.paused} />
        <Tile label="Hawkers watched" value={s.watched} />
        <Tile label="Unreachable" value={s.unreachable} tone="warn" />
        <Tile label="Blocked" value={s.blocked} />
        <Tile label="Sent (7 days)" value={s.sent7d} />
        <Tile label="Failed (7 days)" value={s.failed7d} tone="danger" />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 lg:items-start">
        <Card>
          <CardTitle
            icon={<Send />}
            action={
              <Button size="sm" busy={running} onClick={run}>
                <Play size={13} /> Run now
              </Button>
            }
          >
            Alert runs
          </CardTitle>
          <p className="mb-3 text-[13px] text-secondary">
            Every morning at 8am, with catch-up runs until 11am. Last ran {formatStamp(data.lastRunAt)}. Run now checks anyone not yet checked today.
          </p>
          {runError && (
            <div className="mb-3">
              <Notice tone="error">{runError}</Notice>
            </div>
          )}
          {data.runs.length ? (
            <ul className="flex flex-col divide-y divide-line">
              {data.runs.slice(0, 6).map((r) => (
                <li key={r.at} className="flex items-start gap-2.5 py-2 first:pt-0 last:pb-0">
                  <span
                    className="mt-1.5 size-2 shrink-0 rounded-full"
                    style={{ background: r.error || r.failed ? "var(--status-closed)" : r.paused ? "var(--status-soon)" : "var(--status-open)" }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex justify-between gap-2 text-[13px] font-semibold">
                      {r.trigger === "manual" ? "Run now" : "Morning run"}
                      <span className="tabular text-[11px] font-normal text-secondary">{formatStamp(r.at)}</span>
                    </span>
                    <span className="block text-[12px] text-secondary">{runLine(r)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-secondary">No runs with anything to do yet.</p>
          )}
        </Card>

        <Card>
          <CardTitle icon={<CalendarClock />}>Expected this week</CardTitle>
          {forecast.length ? (
            <ul className="flex flex-col divide-y divide-line">
              {forecast.map(([day, f]) => (
                <li key={day} className="flex items-center justify-between py-2 text-[14px] first:pt-0 last:pb-0">
                  <span>{day === today ? "Today" : day === addDays(today, 1) ? "Tomorrow" : formatDay(day)}</span>
                  <span className="tabular text-secondary">
                    <span className="font-semibold text-primary">{f.people.size}</span> {f.people.size === 1 ? "person" : "people"} · {f.closures} closure{f.closures === 1 ? "" : "s"}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-secondary">No alerts due in the next seven days.</p>
          )}
        </Card>

        <Card>
          <CardTitle icon={<Star />}>Most watched</CardTitle>
          {popular.length ? (
            <ul className="flex flex-col divide-y divide-line">
              {popular.map(([id, n]) => {
                const h = byId.get(id);
                return (
                  <li key={id} className="flex items-center gap-3 py-2 pl-1 first:pt-0 last:pb-0">
                    {h ? <StatusDot state={statusOn(h, today).state} size={8} /> : <span className="size-2" />}
                    <span className="min-w-0 flex-1 truncate text-[14px]">{h?.name ?? id}</span>
                    <span className="tabular text-[13px] font-semibold">{n}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[13px] text-secondary">Nobody is watching a hawker yet.</p>
          )}
        </Card>
      </div>
    </div>
  );
}

// --------------------------------------------------------------------- people

type PeopleFilter = "all" | "active" | "paused" | "unreachable" | "blocked";

function badges(s: Subscriber) {
  return (
    <>
      {s.blocked && <Badge tone="danger">Blocked</Badge>}
      {!s.blocked && !s.reachable && <Badge tone="warn">Unreachable</Badge>}
      {!s.blocked && !s.enabled && <Badge>Paused</Badge>}
    </>
  );
}

function People({
  data,
  hawkers,
  byId,
  today,
  meId,
  onChange,
}: {
  data: Payload;
  hawkers: Hawker[];
  byId: Map<string, Hawker>;
  today: string;
  meId: number;
  onChange: (s: Subscriber | null, chatId: number) => void;
}) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<PeopleFilter>("all");
  const [open, setOpen] = useState<number | null>(null);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return data.subscribers.filter((s) => {
      const f =
        filter === "all" ||
        (filter === "active" && live(s)) ||
        (filter === "paused" && !s.enabled && !s.blocked) ||
        (filter === "unreachable" && !s.reachable && !s.blocked) ||
        (filter === "blocked" && s.blocked);
      if (!f) return false;
      if (!needle) return true;
      return [s.firstName, s.username, String(s.chatId), ...s.favourites.map((id) => byId.get(id)?.name)]
        .some((v) => v?.toLowerCase().includes(needle));
    });
  }, [data.subscribers, q, filter, byId]);

  const current = data.subscribers.find((s) => s.chatId === open) ?? null;
  const filters: { key: PeopleFilter; label: string }[] = [
    { key: "all", label: `All ${data.subscribers.length}` },
    { key: "active", label: "Active" },
    { key: "paused", label: "Paused" },
    { key: "unreachable", label: "Unreachable" },
    { key: "blocked", label: "Blocked" },
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label className="flex h-11 min-w-0 shrink-0 items-center sm:flex-1 gap-2.5 rounded-full bg-sunken px-4">
          <Search size={16} className="shrink-0 text-secondary" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Name, @username, id or hawker"
            className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-secondary"
          />
          {q && (
            <button type="button" onClick={() => setQ("")} aria-label="Clear" className="text-secondary">
              <X size={15} />
            </button>
          )}
        </label>
        <div className="min-w-0">
          <OptionChips scroll label="Filter" value={filter} onChange={setFilter} options={filters.map((f) => ({ value: f.key, label: f.label }))} />
        </div>
      </div>

      {list.length ? (
        <ul className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
          {list.map((s) => (
            <li key={s.chatId}>
              <button type="button" onClick={() => setOpen(s.chatId)} className="row flex w-full items-center gap-3 rounded-2xl bg-elevated p-3 text-left">
                <Avatar name={personName(s)} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[15px] font-semibold">{personName(s)}</span>
                    {s.chatId === meId && <Badge>You</Badge>}
                    {badges(s)}
                  </span>
                  <span className="block truncate text-[13px] text-secondary">
                    {s.username ? `@${s.username} · ` : ""}
                    {s.favourites.length} hawker{s.favourites.length === 1 ? "" : "s"} · since {formatStamp(s.createdAt)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-10 text-center text-sm text-secondary">{data.subscribers.length ? "Nobody matches." : "No subscribers yet."}</p>
      )}

      {current && (
        <PersonSheet
          key={current.chatId}
          sub={current}
          hawkers={hawkers}
          byId={byId}
          today={today}
          onChange={(s) => onChange(s, current.chatId)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

function PersonSheet({
  sub,
  hawkers,
  byId,
  today,
  onChange,
  onClose,
}: {
  sub: Subscriber;
  hawkers: Hawker[];
  byId: Map<string, Hawker>;
  today: string;
  onChange: (s: Subscriber | null) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState({ enabled: sub.enabled, favourites: sub.favourites });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [reason, setReason] = useState(sub.blockedReason ?? "");
  const [adding, setAdding] = useState("");
  const [log, setLog] = useState<LogEntry[] | null>(null);

  useEffect(() => {
    api<{ log: LogEntry[] }>(`/api/admin/subscribers/${sub.chatId}/log`).then((r) => setLog(r.log)).catch(() => setLog([]));
  }, [sub.chatId]);

  const dirty = JSON.stringify(draft) !== JSON.stringify({ enabled: sub.enabled, favourites: sub.favourites });

  const act = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    act("save", async () => {
      const { subscriber } = await put<{ subscriber: Subscriber }>(`/api/admin/subscribers/${sub.chatId}`, draft);
      haptics.success();
      onChange(subscriber);
      setNote("Saved.");
    });

  const matches = useMemo(() => {
    const n = adding.trim().toLowerCase();
    if (!n) return [];
    return hawkers.filter((h) => !draft.favourites.includes(h.id) && h.name.toLowerCase().includes(n)).slice(0, 6);
  }, [adding, hawkers, draft.favourites]);


  return (
    <Sheet
      wide
      onClose={onClose}
      title={
        <span className="flex min-w-0 items-center gap-3">
          <Avatar name={personName(sub)} size={32} />
          <span className="truncate">{personName(sub)}</span>
        </span>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-1.5">{badges(sub)}</div>
        <div className="grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-4">
          {[
            ["Telegram id", String(sub.chatId)],
            ["Username", sub.username ? `@${sub.username}` : "–"],
            ["Since", formatStamp(sub.createdAt)],
            ["Last checked", sub.lastCheckedOn ? formatDay(sub.lastCheckedOn) : "Never"],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl bg-elevated px-3 py-2">
              <div className="text-secondary">{k}</div>
              <div className="tabular font-medium [overflow-wrap:anywhere]">{v}</div>
            </div>
          ))}
        </div>

        <Card>
          <ToggleRow checked={draft.enabled} onChange={(enabled) => setDraft({ ...draft, enabled })} title="Alerts on" description="Their own on/off switch." />
        </Card>

        <Card>
          <CardTitle icon={<Star />} action={<span className="tabular text-[12px] text-secondary">{draft.favourites.length}</span>}>
            Watching
          </CardTitle>
          <ul className="flex flex-col">
            {draft.favourites.map((id) => {
              const h = byId.get(id);
              return (
                <li key={id} className="flex items-center gap-3 py-1 pl-1">
                  {h ? <StatusDot state={statusOn(h, today).state} size={8} /> : <span className="size-2" />}
                  <span className="min-w-0 flex-1 truncate text-[14px]">{h?.name ?? `${id} (no longer listed)`}</span>
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, favourites: draft.favourites.filter((x) => x !== id) })}
                    aria-label={`Remove ${h?.name ?? id}`}
                    className="pressable grid size-8 place-items-center rounded-full text-secondary hover:bg-(--state-press) hover:text-primary"
                  >
                    <X size={15} />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="relative mt-2">
            <label className="flex h-10 items-center gap-2 rounded-full bg-sunken px-3.5">
              <Plus size={15} className="text-secondary" />
              <input value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add a hawker" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-secondary" />
            </label>
            {matches.length > 0 && (
              <ul className="mt-1 flex flex-col rounded-2xl bg-sunken py-1">
                {matches.map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setDraft({ ...draft, favourites: [...draft.favourites, h.id] });
                        setAdding("");
                      }}
                      className="row w-full truncate px-3.5 py-2 text-left text-[14px]"
                    >
                      {h.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>

        {error && <Notice tone="error">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button className="flex-1" disabled={!dirty} busy={busy === "save"} onClick={save}>
            Save changes
          </Button>
          <Button
            variant="secondary"
            className="flex-1"
            busy={busy === "test"}
            onClick={() =>
              act("test", async () => {
                const { subscriber } = await post<{ subscriber: Subscriber }>(`/api/admin/subscribers/${sub.chatId}/test`);
                onChange(subscriber);
                setNote("Test sent.");
              })
            }
          >
            <Send size={15} /> Send test
          </Button>
        </div>

        <Card>
          <CardTitle icon={<Ban />}>{sub.blocked ? "Blocked" : "Block"}</CardTitle>
          <p className="mb-3 text-[13px] text-secondary">
            {sub.blocked
              ? `No alerts go out, and they can't turn them back on.${sub.blockedReason ? ` Reason: ${sub.blockedReason}` : ""}`
              : "Stops every alert and stops them turning alerts back on. They see the reason in the app."}
          </p>
          {!sub.blocked && (
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason (optional)"
              className="mb-3 h-10 w-full rounded-full bg-sunken px-4 text-[14px] outline-none placeholder:text-secondary"
            />
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={sub.blocked ? "secondary" : "danger"}
              busy={busy === "block"}
              onClick={() =>
                act("block", async () => {
                  if (!sub.blocked && !(await confirmAction(`Block ${personName(sub)} from alerts?`))) return;
                  const { subscriber } = await post<{ subscriber: Subscriber }>(`/api/admin/subscribers/${sub.chatId}/block`, {
                    blocked: !sub.blocked,
                    reason: reason.trim() || null,
                  });
                  onChange(subscriber);
                })
              }
            >
              <Ban size={14} /> {sub.blocked ? "Unblock" : "Block"}
            </Button>
            <Button
              size="sm"
              variant="danger"
              busy={busy === "delete"}
              onClick={() =>
                act("delete", async () => {
                  if (!(await confirmAction(`Delete ${personName(sub)}'s alerts and watch list? They can sign up again unless blocked first.`))) return;
                  await del(`/api/admin/subscribers/${sub.chatId}`);
                  onChange(null);
                  onClose();
                })
              }
            >
              <Trash2 size={14} /> Delete
            </Button>
          </div>
        </Card>

        <Card>
          <CardTitle icon={<CalendarClock />}>Messages</CardTitle>
          {log === null ? <Loader2 size={16} className="animate-spin text-secondary" /> : log.length ? <LogLines log={log} /> : <p className="text-[13px] text-secondary">Nothing sent yet.</p>}
        </Card>
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ broadcast

function Broadcast({ data }: { data: Payload }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"test" | "all" | null>(null);
  const [progress, setProgress] = useState<{ sent: number; failed: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const audience = data.subscribers.filter(live).length;

  const sendTest = async () => {
    setBusy("test");
    setError(null);
    setNote(null);
    try {
      await post("/api/admin/broadcast", { text, test: true });
      setNote("Sent to you. Check Telegram.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(null);
    }
  };

  const sendAll = async () => {
    if (!(await confirmAction(`Send this to ${audience} ${audience === 1 ? "person" : "people"}? It can't be unsent.`))) return;
    setBusy("all");
    setError(null);
    setNote(null);
    let offset: number | null = 0;
    const tally = { sent: 0, failed: 0, total: audience };
    setProgress({ ...tally });
    try {
      while (offset !== null) {
        const r: { sent: number; failed: number; total: number; nextOffset: number | null; halted?: boolean } = await post("/api/admin/broadcast", { text, offset });
        tally.sent += r.sent;
        tally.failed += r.failed;
        tally.total = r.total;
        setProgress({ ...tally });
        if (r.halted) throw new Error(`Telegram asked us to slow down after ${tally.sent} messages. Wait a minute, then send again to the rest.`);
        offset = r.nextOffset;
      }
      haptics.success();
      setNote(`Done: ${tally.sent} sent${tally.failed ? `, ${tally.failed} failed (see Logs)` : ""}.`);
      setText("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 lg:items-start">
      <Card>
        <CardTitle icon={<Megaphone />}>Announcement</CardTitle>
        <p className="mb-3 text-[13px] text-secondary">
          A one-off Telegram message to everyone with alerts on ({audience}). Plain text; line breaks are kept.
        </p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          maxLength={2000}
          placeholder="e.g. New: alerts now cover hawker centre renovations too."
          className="w-full resize-y rounded-2xl bg-sunken px-4 py-3 text-[15px] leading-relaxed outline-none placeholder:text-secondary"
        />
        <p className="tabular mt-1 text-right text-[11px] text-secondary">{text.length} / 2000</p>
        {progress && busy === "all" && (
          <div className="mt-2">
            <div className="h-1.5 overflow-hidden rounded-full bg-sunken">
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${progress.total ? ((progress.sent + progress.failed) / progress.total) * 100 : 0}%` }} />
            </div>
            <p className="tabular mt-1 text-[12px] text-secondary">
              {progress.sent + progress.failed} / {progress.total}
            </p>
          </div>
        )}
        {error && (
          <div className="mt-3">
            <Notice tone="error">{error}</Notice>
          </div>
        )}
        {note && (
          <div className="mt-3">
            <Notice tone="ok">{note}</Notice>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" className="flex-1" disabled={!text.trim() || busy !== null} busy={busy === "test"} onClick={sendTest}>
            Send to me
          </Button>
          <Button className="flex-1" disabled={!text.trim() || !audience || busy !== null} busy={busy === "all"} onClick={sendAll}>
            <Send size={15} /> Send to {audience}
          </Button>
        </div>
      </Card>
      <Card>
        <CardTitle icon={<Eye />}>Preview</CardTitle>
        <div className="rounded-2xl rounded-bl-md bg-sunken px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
          📣 {text || <span className="text-secondary">Your message</span>}
        </div>
        <p className="mt-2 text-[12px] text-secondary">Sent by @HawkerGoWhereBot with an "Open HawkerGoWhere" button.</p>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------- settings

function SettingsSection({ data, onSaved }: { data: Payload; onSaved: (s: AppSettings) => void }) {
  const [draft, setDraft] = useState<AppSettings>(data.settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.settings);

  const save = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const { settings } = await put<{ settings: AppSettings }>("/api/admin/settings", draft);
      setDraft(settings);
      haptics.success();
      onSaved(settings);
      setNote("Saved. Changes apply straight away.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save");
    } finally {
      setBusy(false);
    }
  };

  const nameOf = (id: number) => {
    const s = data.subscribers.find((x) => x.chatId === id);
    return s ? personName(s) : `User ${id}`;
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 lg:items-start">
        <div className="flex flex-col gap-3">
          <Card>
            <div className="flex flex-col gap-4">
              <ToggleRow
                checked={draft.alertsPaused}
                onChange={(alertsPaused) => setDraft({ ...draft, alertsPaused })}
                title="Pause all alerts"
                description="Kill switch. Nothing is sent; everyone's settings are kept."
              />
            </div>
          </Card>

          <Card>
            <CardTitle icon={<Megaphone />}>Banner</CardTitle>
            <div className="flex flex-col gap-3">
              <ToggleRow
                checked={draft.banner.enabled}
                onChange={(enabled) => setDraft({ ...draft, banner: { ...draft.banner, enabled } })}
                title="Show a banner"
                description="At the top of the list and the alerts panel."
              />
              <textarea
                value={draft.banner.text}
                onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, text: e.target.value } })}
                rows={2}
                maxLength={280}
                placeholder="e.g. NEA hasn't published Q1 dates yet."
                className="w-full resize-y rounded-2xl bg-sunken px-4 py-3 text-[14px] outline-none placeholder:text-secondary"
              />
              <OptionChips
                label="Tone"
                value={draft.banner.tone}
                onChange={(tone) => setDraft({ ...draft, banner: { ...draft.banner, tone } })}
                options={[
                  { value: "info", label: "Info" },
                  { value: "warn", label: "Warning" },
                ]}
              />
              {draft.banner.text.trim() && <BannerView text={draft.banner.text} tone={draft.banner.tone} />}
            </div>
          </Card>
        </div>

        <Card>
          <CardTitle icon={<Crown />}>Admin</CardTitle>
          <p className="text-[13px] text-secondary">
            Only {data.owners.map(nameOf).join(", ") || "nobody"} ({data.owners.join(", ") || "set ADMIN_IDS"}). Change ADMIN_IDS in wrangler.jsonc to change who.
          </p>
          <p className="mt-3 text-[13px] text-secondary">
            Everyone gets the same alerts: 8am on days a favourite is closed, plus a message when NEA changes a favourite's dates. Up to 30 hawkers each.
          </p>
        </Card>
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {note && <Notice tone="ok">{note}</Notice>}
      {/* Room for the bar below, so it never covers the last card. */}
      <div aria-hidden className="h-16" />
      {/* Floats centred at the bottom of the screen while there's something to save. */}
      <div
        className={`pointer-events-none fixed inset-x-0 bottom-[max(1rem,calc(var(--safe-bottom)+0.5rem))] z-50 flex justify-center px-3 transition-[opacity,transform] duration-200 ${
          dirty ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0"
        }`}
      >
        <div inert={!dirty} className="glass pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-2xl p-2 pl-4">
          <span className="flex min-w-0 flex-1 items-center gap-2 text-[14px] font-semibold">
            <span className="size-2 shrink-0 rounded-full bg-soon" />
            <span className="truncate">Unsaved changes</span>
          </span>
          <Button size="sm" variant="secondary" onClick={() => setDraft(data.settings)}>
            Discard
          </Button>
          <Button size="sm" busy={busy} onClick={save}>
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------- logs

function Logs({ data }: { data: Payload }) {
  const [filter, setFilter] = useState<"all" | "failed" | LogEntry["kind"]>("all");
  const names = useMemo(() => new Map(data.subscribers.map((s) => [s.chatId, personName(s)])), [data.subscribers]);
  const log = data.log.filter((e) => filter === "all" || (filter === "failed" ? !e.ok : e.kind === filter));
  return (
    <div className="flex flex-col gap-3">
      <OptionChips
        scroll
        label="Filter"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: "All" },
          { value: "failed", label: "Failed" },
          { value: "closure", label: "Closures" },
          { value: "change", label: "Changes" },
          { value: "broadcast", label: "Announcements" },
          { value: "test", label: "Tests" },
        ]}
      />
      <Card>
        {log.length ? <LogLines log={log} nameOf={(id) => names.get(id) ?? `User ${id}`} /> : <p className="text-[13px] text-secondary">Nothing here.</p>}
      </Card>
    </div>
  );
}
