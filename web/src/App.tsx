import { Bell, BellRing, CalendarDays, ChevronLeft, ChevronRight, ChevronsUpDown, Focus, List, LocateFixed, MapPinOff, Map as MapIcon, Navigation, RefreshCw, Scan, Search, Star, X, ZoomIn } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HawkerCard, HawkerDetail, HawkerRow, type Row } from "./components/hawker";
import type { MapPoint } from "./components/MapView";
import { DismissibleSheet } from "./components/DismissibleSheet";
import { MorphSheet } from "./components/MorphSheet";
import { ScrollRow } from "./components/ScrollRow";
import { Swipeable } from "./components/Swipeable";
import { AlertsPanel } from "./components/AlertsPanel";
import { BannerView } from "./components/ui";
import { useAccount, useFavouriteSync } from "./lib/account";

// Admin is rarely opened; keep it out of the main bundle.
const AdminPanel = lazy(() => import("./components/AdminPanel").then((m) => ({ default: m.AdminPanel })));

// MapLibre is ~1 MB; the list and summary should not wait for it.
const MapView = lazy(() => import("./components/MapView").then((m) => ({ default: m.MapView })));
import { DayStrip, MonthCalendar, StatusDot, type DayCount } from "./components/viz";
import { addDays, formatDay, formatTimestamp } from "./lib/dates";
import { distanceKm, formatDistance, useFavourites, useGeolocation, useHawkers, useMediaQuery, useToday } from "./lib/hooks";
import { useDark } from "./lib/scheme";
import { STATE_LABEL, STATE_ORDER, statusOn, statusSentence, type State } from "./lib/status";
import { bindBackButton, haptics, isTelegram, startParam } from "./lib/telegram";

type Filter = "all" | "closed" | "soon" | "open" | "favourites";
type Panel = "alerts" | "admin" | null;
type Sort = "status" | "nearest" | "name";

const STRIP_DAYS = 21;

function initialHawkerId(): string | null {
  const fromUrl = new URLSearchParams(window.location.search).get("h");
  if (fromUrl) return fromUrl;
  const param = startParam();
  return param?.startsWith("h_") ? param.slice(2) : null;
}

/** ?alerts=1, ?admin=<section>, or Telegram's startapp=alerts / admin. */
function initialPanel(): Panel {
  const search = new URLSearchParams(window.location.search);
  if (search.has("admin")) return "admin";
  if (search.has("alerts")) return "alerts";
  const param = startParam();
  return param === "alerts" || param === "admin" ? param : null;
}

const BANNER_KEY = "hgw.banner.dismissed";

function matches(row: Row, q: string): boolean {
  if (!q) return true;
  const h = row.hawker;
  return [h.name, h.altName, h.address, h.postalCode].some((v) => v?.toLowerCase().includes(q));
}

function inFilter(row: Row, filter: Filter, favs: string[]): boolean {
  switch (filter) {
    case "all":
      return true;
    case "closed":
      return row.status.state === "closed" || row.status.state === "works";
    case "favourites":
      return favs.includes(row.hawker.id);
    default:
      return row.status.state === filter;
  }
}

function compare(sort: Sort) {
  return (a: Row, b: Row) => {
    if (sort === "nearest" && a.distance !== null && b.distance !== null) return a.distance - b.distance;
    if (sort === "status" || sort === "nearest") {
      const s = STATE_ORDER.indexOf(a.status.state) - STATE_ORDER.indexOf(b.status.state);
      if (s) return s;
      const soon = (a.status.daysUntilNext ?? 999) - (b.status.daysUntilNext ?? 999);
      if (a.status.state === "soon" && soon) return soon;
    }
    return a.hawker.name.localeCompare(b.hawker.name);
  };
}

export function App() {
  const { data, error, loading, reload } = useHawkers();
  const today = useToday();
  const dark = useDark();
  const desktop = useMediaQuery("(min-width: 900px)");
  const favs = useFavourites();
  const geo = useGeolocation();
  const account = useAccount();
  const sync = useFavouriteSync(account, favs);
  const subscriber = account.me?.subscriber ?? null;
  const alertsOn = !!subscriber?.enabled && !subscriber.blocked;

  const [day, setDay] = useState(today);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("status");
  const [view, setView] = useState<"map" | "list">("map");
  const [selectedId, setSelectedId] = useState<string | null>(initialHawkerId);
  // ?h=<id> opens the detail; ?h=<id>&map just picks it on the map.
  const [detailOpen, setDetailOpen] = useState(() => initialHawkerId() !== null && !new URLSearchParams(window.location.search).has("map"));
  const [focusKey, setFocusKey] = useState(() => (initialHawkerId() ? 1 : 0));
  const [meKey, setMeKey] = useState(0);
  const [fitKey, setFitKey] = useState(0);
  const [framed, setFramed] = useState(false);
  const mapCard = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<Panel>(initialPanel);
  const pushed = useRef(false);
  const wantsFly = useRef(false);

  // The on-screen keyboard: --vv-h is the height still visible above it (search
  // suggestions size to it), and iOS's habit of nudging the page up when a field
  // takes focus is undone. The search box is already at the top, and inside this
  // fixed-size layout the nudge only leaves the caret drawn off the input.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      document.documentElement.style.setProperty("--vv-h", `${Math.round(vv.height)}px`);
      if (window.scrollY || vv.offsetTop) window.scrollTo(0, 0);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  // Roll the viewing day forward if the app is left open past midnight.
  useEffect(() => setDay((d) => (d < today ? today : d)), [today]);

  const rows: Row[] = useMemo(() => {
    if (!data) return [];
    return data.hawkers.map((hawker) => ({
      hawker,
      status: statusOn(hawker, day),
      distance: geo.position ? distanceKm(geo.position, hawker) : null,
    }));
  }, [data, day, geo.position]);

  const q = query.trim().toLowerCase();
  const searched = useMemo(() => rows.filter((r) => matches(r, q)), [rows, q]);
  const visible = useMemo(
    () => searched.filter((r) => inFilter(r, filter, favs.ids)).sort(compare(sort)),
    [searched, filter, favs.ids, sort],
  );

  const counts = useMemo(() => {
    const c: Record<State, number> = { closed: 0, works: 0, soon: 0, open: 0 };
    for (const r of searched) c[r.status.state]++;
    return c;
  }, [searched]);

  const countOn = useCallback(
    (d: string): DayCount => {
      let cleaning = 0;
      let works = 0;
      for (const h of data?.hawkers ?? []) {
        const s = statusOn(h, d).state;
        if (s === "closed") cleaning++;
        else if (s === "works") works++;
      }
      return { day: d, cleaning, works };
    },
    [data],
  );

  const dayCounts: DayCount[] = useMemo(
    () => (data ? Array.from({ length: STRIP_DAYS }, (_, i) => countOn(addDays(today, i))) : []),
    [data, today, countOn],
  );

  // The day picker shows either the strip of the next few weeks or a month calendar.
  const [monthView, setMonthView] = useState(false);
  const toggleMonthView = () => {
    haptics.select();
    setMonthView((m) => !m);
  };

  const points: MapPoint[] = useMemo(
    () =>
      visible.map((r) => ({
        id: r.hawker.id,
        name: r.hawker.name,
        subtitle: statusSentence(r.status, day, today),
        lat: r.hawker.lat,
        lng: r.hawker.lng,
        state: r.status.state,
        favourite: favs.ids.includes(r.hawker.id),
      })),
    [visible, favs.ids, day, today],
  );

  const selected = rows.find((r) => r.hawker.id === selectedId) ?? null;

  // Swiping the map card walks outward from the hawker the user last picked:
  // nearest first, so each swipe moves to a neighbour instead of across the island.
  // The anchor stays put while swiping, so swiping back retraces the same path.
  const [anchorId, setAnchorId] = useState<string | null>(selectedId);
  const fromSwipe = useRef(false);
  useEffect(() => {
    if (fromSwipe.current) fromSwipe.current = false;
    else setAnchorId(selectedId);
  }, [selectedId]);
  const swipeOrder = useMemo(() => {
    const a = rows.find((r) => r.hawker.id === anchorId)?.hawker;
    if (!a) return visible;
    const kx = Math.cos((a.lat * Math.PI) / 180);
    const d = (r: Row) => ((r.hawker.lng - a.lng) * kx) ** 2 + (r.hawker.lat - a.lat) ** 2;
    return [...visible].sort((x, y) => d(x) - d(y));
  }, [visible, rows, anchorId]);
  const swipeIndex = swipeOrder.findIndex((r) => r.hawker.id === selectedId);
  const swipeTo = (dir: 1 | -1) => {
    const next = swipeOrder[swipeIndex + dir];
    if (!next) return;
    haptics.select();
    fromSwipe.current = true;
    setSelectedId(next.hawker.id);
    setFocusKey((k) => k + 1);
  };

  // Keep the picked hawker in the address bar, so the page can be shared or reloaded
  // as it is. The detail and the panels write their own URLs (with history entries).
  useEffect(() => {
    if (panel || detailOpen) return;
    const url = selectedId ? `?h=${encodeURIComponent(selectedId)}&map` : window.location.pathname;
    if (window.location.search !== (selectedId ? url : "")) window.history.replaceState(window.history.state, "", url);
  }, [selectedId, detailOpen, panel]);

  // Tapping the stepper's label moves to the next filter that has any hawkers. The
  // picked hawker stays if it is in it; otherwise the nearest one that is takes over.
  const cycleFilter = () => {
    const order: Filter[] = ["all", "favourites", "closed", "soon", "open"];
    const cur = rows.find((r) => r.hawker.id === selectedId)?.hawker;
    for (let i = 1; i < order.length; i++) {
      const next = order[(order.indexOf(filter) + i) % order.length];
      const pool = searched.filter((r) => inFilter(r, next, favs.ids));
      if (!pool.length) continue;
      haptics.select();
      setFilter(next);
      if (cur && !pool.some((r) => r.hawker.id === cur.id)) {
        const kx = Math.cos((cur.lat * Math.PI) / 180);
        const d = (r: Row) => ((r.hawker.lng - cur.lng) * kx) ** 2 + (r.hawker.lat - cur.lat) ** 2;
        const nearest = pool.reduce((a, b) => (d(b) < d(a) ? b : a));
        setSelectedId(nearest.hawker.id);
        setFocusKey((k) => k + 1);
      }
      return;
    }
  };

  // A deep link to an id that does not exist should not leave an empty detail open.
  useEffect(() => {
    if (data && selectedId && !data.hawkers.some((h) => h.id === selectedId)) {
      setSelectedId(null);
      setDetailOpen(false);
    }
  }, [data, selectedId]);

  const openDetail = useCallback((id: string, fly: boolean) => {
    haptics.select();
    setSelectedId(id);
    setDetailOpen(true);
    if (fly) setFocusKey((k) => k + 1);
    const url = `?h=${encodeURIComponent(id)}`;
    if (pushed.current) window.history.replaceState({ detail: id }, "", url);
    else window.history.pushState({ detail: id }, "", url);
    pushed.current = true;
  }, []);

  const closeDetail = useCallback(() => {
    if (pushed.current) {
      window.history.back();
    } else {
      window.history.replaceState(null, "", window.location.pathname);
      setDetailOpen(false);
    }
  }, []);

  // Desktop: the selection is the open detail, so closing it (back, Esc) clears the pin too.
  // On a phone the pin's card stays up behind the sheet.
  useEffect(() => {
    if (desktop && !detailOpen) setSelectedId(null);
  }, [desktop, detailOpen]);

  // Mobile: the map sits behind the detail sheet, so drop back to it centred on this hawker.
  const showOnMap = useCallback(() => {
    haptics.select();
    closeDetail();
    setView("map");
    setFocusKey((k) => k + 1);
  }, [closeDetail]);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      pushed.current = false;
      const state = e.state as { detail?: string; panel?: Panel } | null;
      const id = state?.detail;
      setDetailOpen(!!id);
      if (id) setSelectedId(id);
      setPanel(state?.panel ?? null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Alerts and admin panels get their own history entry, so the back gesture closes them.
  const openPanel = useCallback((next: Exclude<Panel, null>) => {
    haptics.select();
    setPanel(next);
    const url = next === "admin" ? "?admin=overview" : "?alerts=1";
    if ((window.history.state as { panel?: Panel } | null)?.panel) window.history.replaceState({ panel: next }, "", url);
    else window.history.pushState({ panel: next }, "", url);
  }, []);
  const closePanel = useCallback(() => {
    if ((window.history.state as { panel?: Panel } | null)?.panel) window.history.back();
    else {
      window.history.replaceState(null, "", window.location.pathname);
      setPanel(null);
    }
  }, []);
  /** From a panel to a hawker: the panel's entry becomes the detail's. */
  const openFromPanel = useCallback(
    (id: string, fly = true) => {
      window.history.replaceState(null, "", window.location.pathname);
      setPanel(null);
      if (!desktop) setView("map");
      openDetail(id, fly);
    },
    [desktop, openDetail],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (panel) closePanel();
      else if (detailOpen) closeDetail();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detailOpen, closeDetail, panel, closePanel]);

  // Telegram's native back button: admin → alerts, panel → app, detail → list/map, list → map.
  const listOpen = !desktop && view === "list";
  useEffect(
    () =>
      bindBackButton(!!panel || detailOpen || listOpen, () =>
        panel === "admin" ? openPanel("alerts") : panel ? closePanel() : detailOpen ? closeDetail() : setView("map"),
      ),
    [panel, detailOpen, listOpen, closeDetail, closePanel, openPanel],
  );

  // The admin's banner, until this person dismisses that exact text.
  const [dismissedBanner, setDismissedBanner] = useState(() => {
    try {
      return localStorage.getItem(BANNER_KEY);
    } catch {
      return null;
    }
  });
  const bannerSettings = account.settings.banner;
  const banner =
    bannerSettings && bannerSettings.text !== dismissedBanner
      ? {
          text: bannerSettings.text,
          tone: bannerSettings.tone,
          onDismiss: () => {
            setDismissedBanner(bannerSettings.text);
            try {
              localStorage.setItem(BANNER_KEY, bannerSettings.text);
            } catch {
              /* private mode */
            }
          },
        }
      : null;

  const onMapSelect = useCallback(
    (id: string | null) => {
      if (!id) {
        // Tapping empty map unselects: on desktop that closes the detail in the sidebar
        // (an open panel stays put), which clears the pin with it.
        if (!desktop) setSelectedId(null);
        else if (!panel && detailOpen) closeDetail();
        return;
      }
      // Desktop: the sidebar shows an open panel instead of the detail, so close it first.
      if (desktop) {
        if (panel) openFromPanel(id, false);
        else openDetail(id, false);
      } else {
        haptics.select();
        setSelectedId(id);
      }
    },
    [desktop, openDetail, openFromPanel, panel, detailOpen, closeDetail],
  );

  // With a hawker picked the button toggles between it and every pin: zoomed out
  // (all pins in view) it zooms to the hawker, anywhere else it shows them all.
  // With none picked it frames every pin, or zooms back in once they all show.
  const fitMode: keyof typeof FIT = selected ? (framed ? "focus" : "fit") : framed ? "zoomIn" : "fit";
  const fit = () => {
    haptics.select();
    if (fitMode === "focus") setFocusKey((k) => k + 1);
    else setFitKey((k) => k + 1);
  };

  const locate = () => {
    wantsFly.current = true;
    if (geo.position) setMeKey((k) => k + 1);
    geo.locate();
  };
  useEffect(() => {
    if (!geo.position) return;
    setSort("nearest");
    if (wantsFly.current) {
      wantsFly.current = false;
      setMeKey((k) => k + 1);
    }
  }, [geo.position]);

  // "Nearest" asks for a fix the first time; without one it falls back to status order.
  const chooseSort = useCallback(
    (next: Sort) => {
      setSort(next);
      if (next === "nearest" && !geo.position) geo.locate();
    },
    [geo.position, geo.locate],
  );
  useEffect(() => {
    if (geo.status === "denied" || geo.status === "unavailable") setSort((s) => (s === "nearest" ? "status" : s));
  }, [geo.status]);

  // Picking a search suggestion on the map: clear the query so every pin comes back,
  // and drop a filter that would hide the hawker that was picked.
  const pickFromSearch = useCallback(
    (id: string) => {
      haptics.select();
      const row = rows.find((r) => r.hawker.id === id);
      if (row && !inFilter(row, filter, favs.ids)) setFilter("all");
      setQuery("");
      setSelectedId(id);
      setFocusKey((k) => k + 1);
    },
    [rows, filter, favs.ids],
  );
  const suggestions = useMemo(() => (q ? [...searched].sort(compare(sort)) : []), [q, searched, sort]);

  const padding = useMemo(
    () =>
      desktop
        ? { top: 24, bottom: 24, left: 440, right: 24 }
        : { top: 80, bottom: selected ? 200 : monthView ? 400 : 210, left: 16, right: 16 },
    [desktop, selected, monthView],
  );

  const list = (
    <ListPanel
      rows={visible}
      counts={counts}
      dayCounts={dayCounts}
      countOn={countOn}
      monthView={monthView}
      onToggleMonthView={toggleMonthView}
      day={day}
      today={today}
      setDay={setDay}
      filter={filter}
      setFilter={setFilter}
      sort={sort}
      setSort={chooseSort}
      locating={geo.status === "locating"}
      favourites={favs.ids}
      onToggleFavourite={favs.toggle}
      selectedId={selectedId}
      onOpen={(id) => openDetail(id, true)}
      loading={loading && !data}
      error={!data ? error : null}
      reload={reload}
      lastModified={data?.lastModified ?? null}
      total={data?.count ?? 0}
      query={query}
      setQuery={setQuery}
      desktop={desktop}
      banner={banner}
      alertsOn={alertsOn}
      onAlerts={() => openPanel("alerts")}
    />
  );

  const detail = selected && detailOpen && (
    <HawkerDetail
      key={selected.hawker.id}
      row={selected}
      day={day}
      today={today}
      favourite={favs.has(selected.hawker.id)}
      onToggleFavourite={() => favs.toggle(selected.hawker.id)}
      onBack={closeDetail}
      onShowOnMap={desktop ? undefined : showOnMap}
      showBack
      alertHint={
        alertsOn && favs.has(selected.hawker.id)
          ? { on: true, text: "Telegram alert on: 8am on closure days", onClick: () => openPanel("alerts") }
          : {
              on: false,
              text: favs.has(selected.hawker.id) ? "Get a Telegram alert on days it's closed" : "Star it for a Telegram alert on days it's closed",
              onClick: () => {
                if (!favs.has(selected.hawker.id)) favs.toggle(selected.hawker.id);
                openPanel("alerts");
              },
            }
      }
    />
  );

  const alertsPanel = panel === "alerts" && (
    <AlertsPanel
      account={account}
      hawkers={data?.hawkers ?? []}
      favourites={favs.ids}
      onToggleFavourite={favs.toggle}
      syncError={sync.error}
      overLimit={sync.overLimit}
      today={today}
      onBack={closePanel}
      onOpenHawker={openFromPanel}
      onAdmin={() => openPanel("admin")}
    />
  );

  return (
    <div className="relative h-full w-full overflow-hidden">
      <Suspense fallback={<div className="absolute inset-0 bg-sunken" />}>
        <MapView
        points={points}
        selectedId={selectedId}
        onSelect={onMapSelect}
        me={geo.position}
        dark={dark}
        padding={padding}
        focusKey={focusKey}
        meKey={meKey}
        fitKey={fitKey}
        onFramedChange={setFramed}
        />
      </Suspense>

      {desktop ? (
        <>
          <aside className="glass absolute top-[max(1rem,var(--safe-top))] bottom-[max(1rem,var(--safe-bottom))] left-[max(1rem,var(--safe-left))] z-10 flex w-[408px] flex-col overflow-hidden rounded-3xl">
            {alertsPanel ? (
              <div className="animate-fade-in h-full overflow-y-auto">{alertsPanel}</div>
            ) : detail ? (
              <div className="animate-fade-in h-full overflow-y-auto">{detail}</div>
            ) : (
              list
            )}
          </aside>
          <div className="absolute right-[max(1rem,var(--safe-right))] bottom-[max(2rem,calc(var(--safe-bottom)+1rem))] z-10 flex flex-col items-end gap-2">
            <FitButton onClick={fit} mode={fitMode} />
            <LocateButton onClick={locate} busy={geo.status === "locating"} />
            <MapLegend counts={counts} filter={filter} setFilter={setFilter} />
          </div>
        </>
      ) : (
        <>
          <TopBar
            query={query}
            setQuery={setQuery}
            view={view}
            setView={setView}
            results={suggestions}
            day={day}
            today={today}
            onPick={pickFromSearch}
            alertsOn={alertsOn}
            onAlerts={() => openPanel("alerts")}
          />

          {/* Stays laid out under the list, so the list can fold into its card. */}
          <div
              inert={view === "list"}
              className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col gap-2 pr-[calc(var(--safe-right)+12px)] pl-[calc(var(--safe-left)+12px)]"
              // The home indicator only needs ~22px clear; a full inset plus a gap floats the card.
              style={{ paddingBottom: "max(12px, calc(var(--safe-bottom) - 12px))" }}
            >
              <div className="flex items-end justify-between gap-2">
                {selected && swipeIndex >= 0 ? (
                  <CardStepper index={swipeIndex} total={swipeOrder.length} filter={filter} onStep={swipeTo} onCycleFilter={cycleFilter} />
                ) : (
                  <span />
                )}
                <div className="flex flex-col items-end gap-2">
                  <FitButton onClick={fit} mode={fitMode} />
                  <LocateButton onClick={locate} busy={geo.status === "locating"} />
                </div>
              </div>
              <div ref={mapCard} className="pointer-events-auto">
                {selected ? (
                  <Swipeable
                    canPrev={swipeIndex > 0}
                    canNext={swipeIndex < swipeOrder.length - 1}
                    onSwipe={swipeTo}
                  >
                    <HawkerCard
                      row={selected}
                      day={day}
                      today={today}
                      favourite={favs.has(selected.hawker.id)}
                      onToggleFavourite={() => favs.toggle(selected.hawker.id)}
                      onOpen={() => openDetail(selected.hawker.id, false)}
                    />
                  </Swipeable>
                ) : (
                  <div className="glass rounded-2xl px-3 pt-3 pb-2">
                    <SummaryChips
                      counts={counts}
                      filter={filter}
                      setFilter={setFilter}
                      day={day}
                      today={today}
                      favouriteCount={favs.ids.length}
                      monthView={monthView}
                      onToggleMonthView={toggleMonthView}
                    />
                    <div className="mt-2">
                      <DayPicker
                        monthView={monthView}
                        counts={dayCounts}
                        countOn={countOn}
                        value={day}
                        today={today}
                        onChange={setDay}
                        // Tapping the day that is already picked opens the list for it.
                        onReselect={() => {
                          haptics.select();
                          setView("list");
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
          </div>

          {/* Pull the list down from the top of its scroll and it folds back into the map card. */}
          <MorphSheet
            open={view === "list"}
            onDismiss={() => setView("map")}
            target={mapCard}
            className="absolute inset-0 z-10 flex flex-col bg-surface pt-[calc(var(--safe-top)+70px)] pr-(--safe-right) pl-(--safe-left)"
          >
            {list}
          </MorphSheet>

          {detail && (
            <DismissibleSheet
              onDismiss={closeDetail}
              className="animate-sheet-in absolute inset-0 z-30 overflow-y-auto overscroll-contain bg-surface pr-(--safe-right) pl-(--safe-left)"
            >
              {detail}
            </DismissibleSheet>
          )}

          {alertsPanel && (
            <DismissibleSheet
              onDismiss={closePanel}
              className="animate-sheet-in absolute inset-0 z-30 overflow-y-auto overscroll-contain bg-surface pr-(--safe-right) pl-(--safe-left)"
            >
              {alertsPanel}
            </DismissibleSheet>
          )}
        </>
      )}

      {panel === "admin" && account.me?.isAdmin && (
        <div className="animate-fade-in absolute inset-0 z-40 overflow-y-auto overscroll-contain bg-surface pr-(--safe-right) pl-(--safe-left)">
          <Suspense fallback={null}>
            <AdminPanel
              me={account.me}
              hawkers={data?.hawkers ?? []}
              today={today}
              onBack={() => openPanel("alerts")}
              onSettingsSaved={account.refreshSettings}
            />
          </Suspense>
        </div>
      )}

      {geo.status === "denied" && <Toast title="Location access is off" detail="Turn it on to see what's nearby." />}
      {geo.status === "unavailable" && <Toast title="Couldn't find your location" detail="Check location services and try again." />}
    </div>
  );
}

function TopBar({
  query,
  setQuery,
  view,
  setView,
  results,
  day,
  today,
  onPick,
  alertsOn,
  onAlerts,
}: {
  alertsOn: boolean;
  onAlerts: () => void;
  query: string;
  setQuery: (q: string) => void;
  view: "map" | "list";
  setView: (v: "map" | "list") => void;
  /** Matches for the current query, best first. */
  results: Row[];
  day: string;
  today: string;
  onPick: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  // On the map, typing shows matches right under the box instead of jumping to the list.
  const suggesting = view === "map" && focused && query.trim() !== "";
  const top = results.slice(0, 30);
  const toList = () => {
    haptics.select();
    input.current?.blur();
    setView("list");
  };

  return (
    <div className="absolute inset-x-0 top-0 z-20 pt-[calc(var(--safe-top)+10px)] pr-[calc(var(--safe-right)+12px)] pl-[calc(var(--safe-left)+12px)]">
      <div className="flex items-center gap-2">
        <SearchField
          query={query}
          setQuery={setQuery}
          inputRef={input}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSubmit={() => {
            if (view !== "map") return input.current?.blur();
            if (results.length === 1) {
              input.current?.blur();
              onPick(results[0].hawker.id);
            } else if (results.length) toList();
          }}
        />
        <AlertsButton on={alertsOn} onClick={onAlerts} glass />
        {/* One toggle that names where it goes, rather than a two-way switch. */}
        <button
          type="button"
          onClick={() => {
            haptics.select();
            setView(view === "map" ? "list" : "map");
          }}
          aria-label={view === "map" ? "Show list" : "Show map"}
          className="glass pressable flex h-12 w-[5.5rem] shrink-0 items-center justify-center gap-1.5 rounded-full text-[15px] font-semibold"
        >
          {view === "map" ? <List size={18} /> : <MapIcon size={18} />}
          {view === "map" ? "List" : "Map"}
        </button>
      </div>

      {suggesting && (
        <div
          className="glass animate-fade-in mt-2 flex flex-col overflow-hidden rounded-2xl"
          // Whatever is left above the keyboard, below the search bar.
          style={{ maxHeight: "calc(var(--vv-h, 100dvh) - var(--safe-top) - 88px)" }}
          // Keep focus in the input so a tap here lands before the box blurs and closes.
          onMouseDown={(e) => e.preventDefault()}
        >
          {top.length ? (
            <ul className="flex min-h-0 flex-col overflow-y-auto overscroll-contain py-1">
              {top.map((r) => (
                <li key={r.hawker.id}>
                  <button
                    type="button"
                    onClick={() => {
                      input.current?.blur();
                      onPick(r.hawker.id);
                    }}
                    className="row flex w-full items-center gap-3 px-3.5 py-2.5 text-left"
                  >
                    <StatusDot state={r.status.state} size={9} className="mt-1.5 self-start" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium">{r.hawker.name}</span>
                      <span className="block truncate text-[13px] text-secondary">
                        {r.distance !== null && <span className="tabular">{formatDistance(r.distance)} · </span>}
                        {statusSentence(r.status, day, today)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3.5 text-sm text-secondary">No hawkers match.</p>
          )}
          {results.length > top.length && (
            <button type="button" onClick={toList} className="row w-full shrink-0 border-t border-line px-4 py-3 text-left text-[13px] font-semibold">
              See all {results.length} in the list
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SearchField({
  query,
  setQuery,
  onFocus,
  onBlur,
  onSubmit,
  inputRef,
  flat,
}: {
  query: string;
  setQuery: (q: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onSubmit?: () => void;
  inputRef?: React.Ref<HTMLInputElement>;
  flat?: boolean;
}) {
  return (
    <label className={`flex h-12 min-w-0 shrink-0 items-center gap-2.5 rounded-full px-4 ${flat ? "bg-sunken" : "glass flex-1"}`}>
      <Search size={18} className="shrink-0 text-secondary" />
      <input
        ref={inputRef}
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={(e) => e.key === "Enter" && onSubmit?.()}
        placeholder="Search hawkers"
        aria-label="Search by hawker name, street or postal code"
        enterKeyHint="search"
        className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-secondary [&::-webkit-search-cancel-button]:hidden"
      />
      {query && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setQuery("")}
          aria-label="Clear search"
          className="text-secondary"
        >
          <X size={16} />
        </button>
      )}
    </label>
  );
}

const CHIP_STATES: { key: Filter; state?: State; label: string }[] = [
  { key: "closed", state: "closed", label: "Closed" },
  { key: "soon", state: "soon", label: "Soon" },
  { key: "open", state: "open", label: "Open" },
];

function DayPicker({
  monthView,
  counts,
  countOn,
  value,
  today,
  onChange,
  onReselect,
}: {
  monthView: boolean;
  counts: DayCount[];
  countOn: (day: string) => DayCount;
  value: string;
  today: string;
  onChange: (day: string) => void;
  onReselect?: () => void;
}) {
  // Switching between the strip and the calendar eases the height from one to
  // the other and fades the new picker in (not on first paint).
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const lastHeight = useRef(0);
  const [switched, setSwitched] = useState(false);
  const shownView = useRef(monthView);
  useEffect(() => {
    const n = inner.current;
    if (!n) return;
    const ro = new ResizeObserver(() => (lastHeight.current = n.offsetHeight));
    ro.observe(n);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (shownView.current === monthView) return;
    shownView.current = monthView;
    setSwitched(true);
    const b = box.current;
    const n = inner.current;
    if (!b || !n || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const from = lastHeight.current;
    const to = n.offsetHeight;
    if (!from || from === to) return;
    b.style.transition = "none";
    b.style.height = `${from}px`;
    void b.offsetHeight;
    b.style.transition = `height 300ms cubic-bezier(0.32, 0.72, 0, 1)`;
    b.style.height = `${to}px`;
    const done = () => {
      b.style.height = "";
      b.style.transition = "";
    };
    const t = setTimeout(done, 320);
    return () => clearTimeout(t);
  }, [monthView]);

  return (
    <div ref={box} className="overflow-hidden">
      <div ref={inner}>
        <div key={monthView ? "month" : "strip"} className={switched ? "animate-picker-in" : undefined}>
          {monthView ? (
            // In the calendar a second tap on the picked day does nothing; only the strip opens the list.
            <MonthCalendar value={value} today={today} countOn={countOn} onChange={onChange} />
          ) : (
            <DayStrip counts={counts} value={value} today={today} onChange={onChange} onReselect={onReselect} />
          )}
        </div>
      </div>
    </div>
  );
}

function SummaryChips({
  counts,
  filter,
  setFilter,
  day,
  today,
  favouriteCount,
  monthView,
  onToggleMonthView,
}: {
  counts: Record<State, number>;
  filter: Filter;
  setFilter: (f: Filter) => void;
  day: string;
  today: string;
  favouriteCount: number;
  monthView: boolean;
  /** Only where a day picker is shown (the map card, the desktop sidebar). */
  onToggleMonthView?: () => void;
}) {
  const closed = counts.closed + counts.works;
  const n = (k: Filter) => (k === "closed" ? closed : k === "all" ? 0 : counts[k as State]);
  return (
    <div data-morph>
      <p className="mb-2 px-1 text-[13px] text-secondary">
        <span className="font-semibold text-primary">{day === today ? "Today" : formatDay(day)}</span> ·{" "}
        <span className="tabular">{closed}</span> closed · <span className="tabular">{counts.soon}</span> closing within 7 days
      </p>
      <div className="flex items-center gap-1.5">
      <div className="min-w-0 flex-1">
      <ScrollRow activeKey={filter} className="flex gap-1.5">
        <Chip active={filter === "all"} onClick={() => setFilter("all")}>
          All
        </Chip>
        {/* Right after "All" so it is never scrolled off-screen on a phone. */}
        <Chip
          active={filter === "favourites"}
          onClick={() => setFilter(filter === "favourites" ? "all" : "favourites")}
          label="Favourites"
        >
          <Star size={14} fill={filter === "favourites" ? "currentColor" : "var(--status-soon)"} color={filter === "favourites" ? "currentColor" : "var(--status-soon)"} />
          <span className="tabular">{favouriteCount}</span>
        </Chip>
        {CHIP_STATES.map((c) => (
          <Chip key={c.key} active={filter === c.key} onClick={() => setFilter(filter === c.key ? "all" : c.key)}>
            <StatusDot state={c.state!} size={8} />
            {c.label}
            <span className="tabular opacity-60">{n(c.key)}</span>
          </Chip>
        ))}
      </ScrollRow>
      </div>
      {/* Pinned at the end of the chip row (the chips scroll under the fade beside it). */}
      {onToggleMonthView && (
        <button
          type="button"
          onClick={onToggleMonthView}
          aria-pressed={monthView}
          aria-label="Month calendar"
          title={monthView ? "Back to the next few weeks" : "Month calendar"}
          className="pressable grid size-8 shrink-0 place-items-center rounded-full"
          style={{
            background: monthView ? "var(--accent)" : "var(--surface-sunken)",
            color: monthView ? "var(--accent-text)" : "var(--text-primary)",
          }}
        >
          <CalendarDays size={15} />
        </button>
      )}
      </div>
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
  label,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      title={label}
      onClick={() => {
        haptics.select();
        onClick();
      }}
      className="pressable flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium"
      style={{
        background: active ? "var(--accent)" : "var(--surface-sunken)",
        color: active ? "var(--accent-text)" : "var(--text-primary)",
      }}
    >
      {children}
    </button>
  );
}

function ListPanel(props: {
  rows: Row[];
  counts: Record<State, number>;
  dayCounts: DayCount[];
  countOn: (day: string) => DayCount;
  monthView: boolean;
  onToggleMonthView: () => void;
  day: string;
  today: string;
  setDay: (d: string) => void;
  filter: Filter;
  setFilter: (f: Filter) => void;
  sort: Sort;
  setSort: (s: Sort) => void;
  locating: boolean;
  favourites: string[];
  onToggleFavourite: (id: string) => void;
  selectedId: string | null;
  onOpen: (id: string) => void;
  loading: boolean;
  error: string | null;
  reload: () => void;
  lastModified: string | null;
  total: number;
  query: string;
  setQuery: (q: string) => void;
  /** Desktop sidebar: brand, search and the day strip live here. On a phone the map card has the days. */
  desktop: boolean;
  banner: { text: string; tone: "info" | "warn"; onDismiss: () => void } | null;
  alertsOn: boolean;
  onAlerts: () => void;
}) {

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 px-4 pt-4 pb-3">
        {props.desktop && (
          <div className="flex items-center gap-2.5">
            <img src="/favicon.svg" alt="" className="size-8 rounded-lg" />
            <div className="min-w-0 flex-1">
              <h1 className="text-lg leading-tight font-bold">HawkerGoWhere</h1>
              <p className="text-xs text-secondary">Hawker centre closures in Singapore</p>
            </div>
            <AlertsButton on={props.alertsOn} onClick={props.onAlerts} />
          </div>
        )}
        {props.banner && <BannerView text={props.banner.text} tone={props.banner.tone} onDismiss={props.banner.onDismiss} />}
        {props.desktop && <SearchField query={props.query} setQuery={props.setQuery} flat />}
        {props.desktop && (
          <DayPicker
            monthView={props.monthView}
            counts={props.dayCounts}
            countOn={props.countOn}
            value={props.day}
            today={props.today}
            onChange={props.setDay}
          />
        )}
        <SummaryChips
          counts={props.counts}
          filter={props.filter}
          setFilter={props.setFilter}
          day={props.day}
          today={props.today}
          favouriteCount={props.favourites.length}
          monthView={props.monthView}
          onToggleMonthView={props.desktop ? props.onToggleMonthView : undefined}
        />
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2 text-xs text-secondary">
        <span className="tabular min-w-0 truncate">
          {props.rows.length === props.total ? `${props.total} hawkers` : `${props.rows.length} of ${props.total}`}
        </span>
        <SortControl value={props.sort} onChange={props.setSort} locating={props.locating} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(var(--safe-bottom)+16px)]">
        {props.loading && <ListSkeleton />}
        {props.error && (
          <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
            <p className="text-sm text-secondary">Couldn't load hawker data ({props.error}).</p>
            <button type="button" onClick={props.reload} className="pressable flex items-center gap-1.5 rounded-full bg-sunken px-4 py-2 text-sm font-medium">
              <RefreshCw size={14} /> Try again
            </button>
          </div>
        )}
        {!props.loading && !props.error && props.rows.length === 0 && (
          <p className="px-6 py-12 text-center text-sm text-secondary">
            {props.filter === "favourites" ? "Tap ☆ on any hawker to keep it here." : "No hawkers match."}
          </p>
        )}
        <ul className="flex flex-col gap-1 px-2 pt-2">
          {props.rows.map((row) => (
            <HawkerRow
              key={row.hawker.id}
              row={row}
              day={props.day}
              today={props.today}
              selected={row.hawker.id === props.selectedId}
              favourite={props.favourites.includes(row.hawker.id)}
              onOpen={() => props.onOpen(row.hawker.id)}
              onToggleFavourite={() => props.onToggleFavourite(row.hawker.id)}
            />
          ))}
        </ul>
        {props.lastModified && (
          <p className="px-4 pt-6 pb-2 text-center text-[11px] leading-relaxed text-secondary">
            NEA cleaning schedule via data.gov.sg · updated {formatTimestamp(props.lastModified)}
            <br />
            “Open” means no scheduled closure. Individual stall hours vary.
            {isTelegram() ? null : (
              <>
                <br />
                Also on Telegram:{" "}
                <a className="text-link" href="https://t.me/HawkerGoWhereBot" target="_blank" rel="noreferrer">
                  @HawkerGoWhereBot
                </a>
              </>
            )}
          </p>
        )}
      </div>
    </div>
  );
}

const SORTS: { key: Sort; label: string }[] = [
  { key: "status", label: "Closed first" },
  { key: "nearest", label: "Nearest" },
  { key: "name", label: "A–Z" },
];

function SortControl({ value, onChange, locating }: { value: Sort; onChange: (s: Sort) => void; locating: boolean }) {
  return (
    <div role="radiogroup" aria-label="Sort" className="flex shrink-0 rounded-full bg-(--segment-track) p-0.5">
      {SORTS.map(({ key, label }) => {
        const on = value === key;
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => {
              if (on) return;
              haptics.select();
              onChange(key);
            }}
            className="flex h-7 items-center gap-1 rounded-full px-2.5 font-medium transition-[background-color,color,box-shadow] duration-150"
            style={{
              background: on ? "var(--segment-thumb)" : "transparent",
              color: on ? "var(--text-primary)" : "var(--text-secondary)",
              boxShadow: on ? "var(--segment-thumb-shadow)" : undefined,
            }}
          >
            {key === "nearest" && <Navigation size={11} className={on && locating ? "animate-pulse" : undefined} />}
            {label}
          </button>
        );
      })}
    </div>
  );
}

function ListSkeleton() {
  return (
    <ul aria-hidden className="animate-pulse">
      {Array.from({ length: 8 }, (_, i) => (
        <li key={i} className="flex items-center gap-3 px-3 py-3">
          <span className="size-2.5 rounded-full bg-sunken" />
          <div className="flex-1">
            <div className="mb-1.5 h-3.5 w-2/3 rounded bg-sunken" />
            <div className="h-3 w-1/2 rounded bg-sunken" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Bell for the Telegram alerts panel; rings (with a dot) while alerts are on. */
function AlertsButton({ on, onClick, glass }: { on: boolean; onClick: () => void; glass?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={on ? "Telegram alerts (on)" : "Telegram alerts"}
      title="Telegram alerts"
      className={`pressable relative grid shrink-0 place-items-center rounded-full ${glass ? "glass size-12" : "size-10 bg-sunken"}`}
    >
      {on ? <BellRing size={18} /> : <Bell size={18} />}
      {on && <span className="absolute top-2.5 right-2.5 size-2 rounded-full bg-open ring-2 ring-(--surface)" />}
    </button>
  );
}

/** Steps through the hawkers the filters leave, as an alternative to swiping the card. */
function CardStepper({
  index,
  total,
  filter,
  onStep,
  onCycleFilter,
}: {
  index: number;
  total: number;
  filter: Filter;
  onStep: (dir: 1 | -1) => void;
  onCycleFilter: () => void;
}) {
  const label = filter === "all" ? "All" : filter === "favourites" ? "Favourites" : (CHIP_STATES.find((c) => c.key === filter)?.label ?? "");
  const btn = "pressable grid size-11 shrink-0 place-items-center rounded-full disabled:opacity-30";
  return (
    <div className="glass pointer-events-auto flex h-11 items-center rounded-full" role="group" aria-label="Browse hawkers">
      <button type="button" className={btn} disabled={index <= 0} onClick={() => onStep(-1)} aria-label="Previous hawker">
        <ChevronLeft size={18} />
      </button>
      <button
        type="button"
        onClick={onCycleFilter}
        aria-label={`${index + 1} of ${total}, showing ${label}. Tap for the next filter.`}
        title="Tap for the next filter"
        className="pressable flex h-8 items-center gap-1.5 rounded-full px-0.5 text-[13px] font-medium whitespace-nowrap"
        aria-live="polite"
      >
        <span className="tabular">
          {index + 1}
          <span className="text-secondary"> / {total}</span>
        </span>
        <span className="ml-0.5 flex items-center gap-1">
          {filter !== "all" && filter !== "favourites" && <StatusDot state={CHIP_STATES.find((c) => c.key === filter)!.state!} size={8} />}
          {filter === "favourites" && <Star size={12} fill="var(--status-soon)" color="var(--status-soon)" />}
          {label}
        </span>
        <ChevronsUpDown size={12} className="text-secondary" />
      </button>
      <button type="button" className={btn} disabled={index >= total - 1} onClick={() => onStep(1)} aria-label="Next hawker">
        <ChevronRight size={18} />
      </button>
    </div>
  );
}

const FIT = {
  focus: { label: "Zoom to this hawker", Icon: Focus },
  fit: { label: "Show every hawker", Icon: Scan },
  // Everything is already in view, so framing it again would do nothing.
  zoomIn: { label: "Zoom back in", Icon: ZoomIn },
} as const;

function FitButton({ onClick, mode }: { onClick: () => void; mode: keyof typeof FIT }) {
  const { label, Icon } = FIT[mode];
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="glass pressable pointer-events-auto grid size-11 place-items-center rounded-full"
    >
      <Icon key={mode} size={18} className="animate-fade-in" />
    </button>
  );
}

function LocateButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Show my location"
      className="glass pressable pointer-events-auto grid size-11 place-items-center rounded-full"
    >
      <LocateFixed size={18} className={busy ? "animate-pulse" : undefined} />
    </button>
  );
}

function MapLegend({
  counts,
  filter,
  setFilter,
}: {
  counts: Record<State, number>;
  filter: Filter;
  setFilter: (f: Filter) => void;
}) {
  const items: { state: State; filter: Filter }[] = [
    { state: "closed", filter: "closed" },
    { state: "works", filter: "closed" },
    { state: "soon", filter: "soon" },
    { state: "open", filter: "open" },
  ];
  return (
    <div className="glass flex flex-col gap-0.5 rounded-2xl p-1.5 text-[13px]">
      {items.map((i) => (
        <button
          key={i.state}
          type="button"
          onClick={() => setFilter(filter === i.filter ? "all" : i.filter)}
          aria-pressed={filter === i.filter}
          className="row flex items-center gap-2.5 rounded-lg px-2.5 py-1"
          style={{ opacity: filter === "all" || filter === i.filter ? 1 : 0.45 }}
        >
          <StatusDot state={i.state} size={9} />
          <span className="flex-1 text-left">{STATE_LABEL[i.state]}</span>
          <span className="tabular pl-3 text-secondary">{counts[i.state]}</span>
        </button>
      ))}
    </div>
  );
}

function Toast({ title, detail }: { title: string; detail: string }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const t = window.setTimeout(() => setShown(false), 4000);
    return () => window.clearTimeout(t);
  }, []);
  if (!shown) return null;
  return (
    // Full-width lane under the search bar; the card sizes to its text up to that width.
    <div className="pointer-events-none absolute inset-x-0 top-[calc(var(--safe-top)+70px)] z-40 flex justify-center pr-[calc(var(--safe-right)+12px)] pl-[calc(var(--safe-left)+12px)] min-[900px]:top-[max(1rem,var(--safe-top))]">
      <div
        role="status"
        className="glass animate-sheet-in pointer-events-auto flex max-w-sm items-center gap-3 rounded-2xl py-2.5 pr-4 pl-2.5"
        onClick={() => setShown(false)}
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sunken">
          <MapPinOff size={18} className="text-secondary" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold">{title}</p>
          <p className="text-[13px] leading-snug text-secondary">{detail}</p>
        </div>
      </div>
    </div>
  );
}
