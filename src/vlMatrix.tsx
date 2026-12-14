import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  CalendarRange,
  CheckCircle2,
  Copy,
  Download,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Trash2,
  UserRoundCheck,
  X,
} from "lucide-react";
import {
  VL_REQUIRED_DAYS,
  VL_YEAR,
  cleanVlMatrix,
  defaultVlHolidays,
  vlAddDays,
  vlDayRule,
  vlHolidayMap,
  vlIso,
  vlLinkState,
  vlPickError,
  vlStatus,
  vlStatusLabels,
  vlToday,
  vlWeekday,
  vlWindow,
  type VlHoliday,
  type VlLinkState,
  type VlMatrix,
  type VlStatus,
  type VlWindow,
} from "../server/vlMatrix.js";
import { nurseFirstName, nurseSurname, type Nurse } from "./schedule";
import { downloadVlMatrixWorkbook } from "./workbook";
import "./vlMatrix.css";

// ---------- date helpers ----------
const toDate = (iso: string) => {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
};
const formatDate = (iso: string, options: Intl.DateTimeFormatOptions) =>
  toDate(iso).toLocaleDateString("en-US", { timeZone: "UTC", ...options });
export const vlShortDate = (iso: string) =>
  formatDate(iso, { month: "short", day: "numeric", year: "numeric" });
const monthDay = (iso: string) => formatDate(iso, { month: "short", day: "numeric" });
const longDate = (iso: string) =>
  formatDate(iso, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const monthTitle = (year: number, month: number) =>
  formatDate(vlIso(year, month, 1), { month: "long", year: "numeric" });
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const weekdayLetters = ["S", "M", "T", "W", "T", "F", "S"];
const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function monthsInWindow(window: VlWindow): [number, number][] {
  const months: [number, number][] = [];
  let [year, month] = window.start.split("-").map(Number);
  const [endYear, endMonth] = window.end.split("-").map(Number);
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push([year, month]);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

export function vlDisplayName(nurse: Nurse) {
  return `${nurseSurname(nurse).toUpperCase()}, ${nurseFirstName(nurse)}`;
}

function datesLabel(dates: string[], extended: boolean) {
  return dates.map((date) => (extended ? vlShortDate(date) : monthDay(date)));
}

function StatusPill({ status, label }: { status: VlStatus | "unsaved"; label?: string }) {
  return (
    <span className={`vl-pill ${status}`}>
      {label ?? (status === "unsaved" ? "Not saved yet" : vlStatusLabels[status])}
    </span>
  );
}

// ---------- year-at-a-glance picker (staff link and head-nurse edit) ----------
function YearPicker({
  window,
  holidays,
  selected,
  othersByDate,
  locked,
  onToggle,
}: {
  window: VlWindow;
  holidays: VlHoliday[];
  selected: string[];
  othersByDate: Record<string, number>;
  locked: boolean;
  onToggle: (date: string) => void;
}) {
  const holidayMap = vlHolidayMap(holidays);
  const chosen = new Set(selected);
  const full = selected.length >= VL_REQUIRED_DAYS;
  return (
    <div className="vl-picker">
      {monthsInWindow(window).map(([year, month]) => {
        const offset = vlWeekday(vlIso(year, month, 1));
        return (
          <div className="vl-pm" key={`${year}-${month}`}>
            <h4>{monthTitle(year, month)}</h4>
            <div className="vl-pm-dow" aria-hidden="true">
              {weekdayLetters.map((letter, index) => (
                <span key={index}>{letter}</span>
              ))}
            </div>
            <div className="vl-pm-grid">
              {Array.from({ length: offset }, (_, index) => (
                <span key={`pad-${index}`} />
              ))}
              {Array.from({ length: daysInMonth(year, month) }, (_, index) => {
                const date = vlIso(year, month, index + 1);
                const rule = vlDayRule(window, holidayMap, date);
                const on = chosen.has(date);
                const others = othersByDate[date] ?? 0;
                const className = on
                  ? "on"
                  : rule.kind === "holiday"
                    ? "holiday"
                    : !rule.ok
                      ? "off"
                      : full
                        ? "full"
                        : "";
                const label = `${longDate(date)}${!rule.ok ? `, not available: ${rule.reason}` : on ? ", chosen" : ""}${others ? `, ${others} other staff on leave` : ""}`;
                return (
                  <button
                    key={date}
                    type="button"
                    className={className}
                    disabled={locked || (!rule.ok && !on)}
                    aria-pressed={on}
                    aria-label={label}
                    title={rule.ok ? (others ? `${others} other staff on leave` : undefined) : rule.reason}
                    onClick={() => onToggle(date)}
                  >
                    <span className="vl-num">
                      {index + 1}
                      {others && (rule.ok || on) ? <sup>{others}</sup> : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function toggleDate(current: string[], date: string) {
  if (current.includes(date)) return current.filter((item) => item !== date);
  if (current.length >= VL_REQUIRED_DAYS) return current;
  return [...current, date].sort();
}

// ---------- demo data (synthetic, browser only) ----------
const demoAnchors = [
  "2027-04-19", "2027-12-20", "2027-06-14", "2027-12-20", "2027-05-17",
  "2028-04-17", "2027-12-21", "2027-08-02", "2027-12-13", "2027-10-11",
];

function demoMatrix(nurses: Nurse[]): VlMatrix {
  const matrix = cleanVlMatrix({ holidays: defaultVlHolidays }, nurses);
  const holidayMap = vlHolidayMap(matrix.holidays);
  nurses.slice(0, demoAnchors.length).forEach((nurse, index) => {
    const window = vlWindow(nurse.dateHired);
    if (!window) return;
    const eligible: string[] = [];
    for (let date = window.start; date <= window.end; date = vlAddDays(date, 1))
      if (vlDayRule(window, holidayMap, date).ok) eligible.push(date);
    if (eligible.length < VL_REQUIRED_DAYS) return;
    let start = eligible.findIndex((date) => date >= demoAnchors[index]);
    if (start < 0 || start > eligible.length - 4) start = Math.floor(eligible.length / 3);
    const picks = new Set(eligible.slice(start, start + 4));
    for (let step = 1; picks.size < VL_REQUIRED_DAYS; step += 1)
      picks.add(eligible[(start + 4 + step * 17 + index * 5) % eligible.length]);
    matrix.picks[nurse.id] = [...picks].sort();
    matrix.submittedAt[nurse.id] = new Date(Date.UTC(2026, 11, 1 + index, 9)).toISOString();
    matrix.editedBy[nurse.id] = "staff";
  });
  return matrix;
}

// ---------- head nurse ----------
type Row = { nurse: Nurse; window: VlWindow | null; picks: string[]; status: VlStatus };

export function VlMatrixView({
  nurseList,
  staffLabel,
  workspaceName,
  workspaceId,
  isDemo,
  onNotice,
}: {
  nurseList: Nurse[];
  staffLabel: string;
  workspaceName: string;
  workspaceId: string | null;
  isDemo: boolean;
  onNotice: (message: string) => void;
}) {
  const [matrix, setMatrix] = useState<VlMatrix | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [calYear, setCalYear] = useState(VL_YEAR);
  const [calMode, setCalMode] = useState<"year" | "month">("year");
  const [calMonth, setCalMonth] = useState(1);
  const [filterId, setFilterId] = useState("");
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [duration, setDuration] = useState("30");
  const [customDate, setCustomDate] = useState(() => vlAddDays(vlToday(), 30));
  const [holidayDate, setHolidayDate] = useState("");
  const [holidayName, setHolidayName] = useState("");

  useEffect(() => {
    let active = true;
    setMatrix(null);
    setLoadError("");
    if (isDemo) {
      setMatrix(demoMatrix(nurseList));
      return;
    }
    const query = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
    fetch(`/api/vl-matrix${query}`, { credentials: "same-origin", cache: "no-store" })
      .then(async (response) => {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "The VL matrix could not be loaded.");
        return result;
      })
      .then((result) => {
        if (!active) return;
        setMatrix(result.matrix);
        setUrl(result.url ?? null);
      })
      .catch((cause) => {
        if (active)
          setLoadError(cause instanceof Error ? cause.message : "The VL matrix could not be loaded.");
      });
    return () => {
      active = false;
    };
    // The demo roster is fixed, so the matrix only reloads when the workspace changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, isDemo]);

  const holidayMap = useMemo(() => vlHolidayMap(matrix?.holidays), [matrix]);
  const rows: Row[] = useMemo(
    () =>
      nurseList.map((nurse) => {
        const window = vlWindow(nurse.dateHired);
        const picks = matrix?.picks[nurse.id] ?? [];
        return { nurse, window, picks, status: vlStatus(window, holidayMap, picks) };
      }),
    [nurseList, matrix, holidayMap],
  );
  const leaveByDate = useMemo(() => {
    const map: Record<string, string[]> = {};
    rows.forEach((row) => row.picks.forEach((date) => (map[date] ??= []).push(row.nurse.id)));
    return map;
  }, [rows]);
  const nurseById = useMemo(
    () => Object.fromEntries(nurseList.map((nurse) => [nurse.id, nurse])),
    [nurseList],
  );

  async function act(action: string, extra: Record<string, unknown> = {}, success = "") {
    if (!matrix) return false;
    if (isDemo) {
      if (action === "save-picks") {
        const next = structuredClone(matrix);
        const nurseId = String(extra.nurseId);
        const dates = extra.dates as string[];
        if (dates.length) {
          next.picks[nurseId] = dates;
          next.submittedAt[nurseId] = new Date().toISOString();
          next.editedBy[nurseId] = "manager";
        } else delete next.picks[nurseId];
        setMatrix(next);
      } else if (action === "holidays") {
        setMatrix({ ...matrix, holidays: extra.holidays as VlHoliday[] });
      } else {
        onNotice("Staff VL links need a private workspace. The demo cannot create one.");
        return false;
      }
      if (success) onNotice(`${success} Demo changes are not saved.`);
      return true;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/vl-matrix", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, workspaceId: workspaceId ?? "primary", ...extra }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "The VL matrix could not be updated.");
      setMatrix(result.matrix);
      setUrl(result.url ?? null);
      if (success) onNotice(success);
      return true;
    } catch (cause) {
      onNotice(cause instanceof Error ? cause.message : "The VL matrix could not be updated.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (loadError)
    return (
      <div className="view-empty">
        <AlertTriangle size={28} />
        <strong>The VL matrix could not be loaded</strong>
        <p>{loadError}</p>
      </div>
    );
  if (!matrix)
    return (
      <div className="view-empty">
        <span className="loading-spinner" />
        <strong>Loading the VL matrix</strong>
      </div>
    );

  const linkState = vlLinkState(matrix);
  const closingDate = duration === "custom" ? customDate : vlAddDays(vlToday(), Number(duration));
  const counts = rows.reduce(
    (total, row) => ({ ...total, [row.status]: total[row.status] + 1 }),
    { pending: 0, incomplete: 0, check: 0, complete: 0 } as Record<VlStatus, number>,
  );
  const busiest = Object.entries(leaveByDate).sort(
    (left, right) => right[1].length - left[1].length || left[0].localeCompare(right[0]),
  )[0];
  const extendedCount = rows.filter((row) => row.window?.extended).length;
  const missingHire = rows.filter((row) => !row.window);
  const editing = editingId ? rows.find((row) => row.nurse.id === editingId) : null;

  async function copyLink() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      onNotice("VL link copied.");
    } catch {
      onNotice("Copy the link from the box.");
    }
  }

  async function addHoliday(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!matrix || !holidayDate || !holidayName.trim()) return;
    if (matrix.holidays.some((holiday) => holiday.date === holidayDate)) {
      onNotice("That date is already a holiday.");
      return;
    }
    const affected = rows.filter((row) => row.picks.includes(holidayDate)).length;
    const saved = await act(
      "holidays",
      {
        holidays: [...matrix.holidays, { date: holidayDate, name: holidayName.trim(), provisional: false }].sort(
          (left, right) => left.date.localeCompare(right.date),
        ),
      },
      affected
        ? `Holiday added. ${affected} staff had leave that day and now show Check dates.`
        : "Holiday added.",
    );
    if (saved) {
      setHolidayDate("");
      setHolidayName("");
    }
  }

  function exportWorkbook() {
    void downloadVlMatrixWorkbook(
      rows.map((row) => ({
        id: row.nurse.id,
        name: vlDisplayName(row.nurse),
        dateHired: row.nurse.dateHired ?? "",
        window: row.window,
        picks: row.picks,
        status: vlStatusLabels[row.status],
      })),
      matrix?.holidays ?? [],
      `${workspaceName} · ${staffLabel}`,
      `HANDLED-VL-Matrix-${VL_YEAR}-${staffLabel}.xlsx`,
    ).catch(() => onNotice("The Excel file could not be created."));
  }

  const linkPanel = (
    <section className={`content-panel vl-link ${linkState}`}>
      <div className="vl-link-copy">
        <span className="dialog-icon">
          {linkState === "finalized" ? <Lock size={19} /> : <CalendarRange size={19} />}
        </span>
        <div>
          <span className="vl-eyebrow">STAFF VL LINK</span>
          <h3>
            Collect {VL_YEAR} leave dates{" "}
            <span className={`vl-pill link-${linkState}`}>
              {{ none: "No link yet", open: "Open", closed: "Closed", finalized: "Finalized" }[linkState]}
            </span>
          </h3>
          <p>
            {linkState === "none"
              ? `Create one link for the whole team. Staff confirm their Employee ID and surname, then plot their ${VL_REQUIRED_DAYS} days. The link closes on the date you set. It is separate from the two-week request link.`
              : linkState === "open"
                ? `Staff can plot and change their days until ${longDate(matrix.portal!.closesAt)} (Philippine time). After that, only you can edit.`
                : linkState === "closed"
                  ? `The link is closed${matrix.portal!.closedEarly ? "" : ` since ${longDate(matrix.portal!.closesAt)}`}. Staff can still open it to view their saved days, but only you can change them.`
                  : "The matrix is final. Staff see their saved days as read-only. Only you can edit leave dates."}
          </p>
        </div>
      </div>
      <div className="vl-link-controls">
        {isDemo ? (
          <small>Sign in to a private workspace to create a live staff VL link.</small>
        ) : (
          <>
            {url && linkState === "open" ? (
              <div className="request-link-row">
                <input readOnly value={url} aria-label="Staff VL link" onFocus={(event) => event.currentTarget.select()} />
                <button className="secondary-button" type="button" onClick={() => void copyLink()}>
                  <Copy size={15} /> Copy
                </button>
              </div>
            ) : null}
            {linkState !== "finalized" ? (
              <div className="vl-duration">
                <label>
                  <span>Link stays open for</span>
                  <select value={duration} onChange={(event) => setDuration(event.target.value)}>
                    <option value="7">1 week</option>
                    <option value="14">2 weeks</option>
                    <option value="30">1 month</option>
                    <option value="custom">Pick a date</option>
                  </select>
                </label>
                {duration === "custom" ? (
                  <label>
                    <span>Closes on</span>
                    <input
                      type="date"
                      value={customDate}
                      min={vlToday()}
                      onChange={(event) => setCustomDate(event.target.value)}
                    />
                  </label>
                ) : null}
                <button
                  className="primary-button"
                  type="button"
                  disabled={busy || !closingDate}
                  onClick={() =>
                    void act(
                      "open-link",
                      { closesAt: closingDate },
                      `VL link open until ${vlShortDate(closingDate)}.`,
                    )
                  }
                >
                  {linkState === "none" ? "Create VL link" : linkState === "open" ? "Change closing date" : "Reopen link"}
                </button>
              </div>
            ) : null}
            <div className="request-portal-actions">
              {linkState === "open" ? (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={busy}
                  onClick={() => void act("close-link", {}, "VL link closed. Only you can edit now.")}
                >
                  <Lock size={15} /> Close link now
                </button>
              ) : null}
              {linkState === "open" || linkState === "closed" ? (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={busy}
                  onClick={() => void act("finalize", {}, "VL matrix finalized.")}
                >
                  <CheckCircle2 size={15} /> Finalize matrix
                </button>
              ) : null}
              {linkState === "finalized" ? (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act("unfinalize", {}, "Matrix unlocked. The staff link stays closed until you reopen it.")
                  }
                >
                  <LockOpen size={15} /> Unlock matrix
                </button>
              ) : null}
            </div>
          </>
        )}
      </div>
    </section>
  );

  const filterNurse = filterId ? nurseById[filterId] : undefined;
  const filterWindow = filterNurse ? vlWindow(filterNurse.dateHired) : null;
  const heat = (count: number) => (count >= 4 ? "h4" : count === 3 ? "h3" : count === 2 ? "h2" : count === 1 ? "h1" : "");

  const yearView = (
    <div className="vl-year">
      {Array.from({ length: 12 }, (_, index) => {
        const month = index + 1;
        const offset = vlWeekday(vlIso(calYear, month, 1));
        let total = 0;
        const cells = Array.from({ length: daysInMonth(calYear, month) }, (_, dayIndex) => {
          const date = vlIso(calYear, month, dayIndex + 1);
          const ids = leaveByDate[date] ?? [];
          total += ids.length;
          const weekday = vlWeekday(date);
          const holiday = holidayMap[date];
          let className = holiday ? "holiday" : weekday === 0 || weekday === 6 ? "weekend" : heat(ids.length);
          if (filterNurse) {
            if (ids.includes(filterNurse.id)) className += " mine";
            else if (!vlDayRule(filterWindow, holidayMap, date).ok) className += " dim";
          }
          if (selectedDay === date) className += " selected";
          const label = `${longDate(date)}: ${holiday ? `holiday, ${holiday.name}, ` : ""}${ids.length} on leave`;
          return (
            <button
              key={date}
              type="button"
              className={className}
              aria-label={label}
              title={label}
              aria-pressed={selectedDay === date}
              onClick={() => setSelectedDay(selectedDay === date ? null : date)}
            >
              {dayIndex + 1}
            </button>
          );
        });
        return (
          <div className="vl-mini" key={month}>
            <h4>
              <button
                type="button"
                onClick={() => {
                  setCalMode("month");
                  setCalMonth(month);
                }}
              >
                {formatDate(vlIso(calYear, month, 1), { month: "long" })}
              </button>
              <span>{total} days</span>
            </h4>
            <div className="vl-pm-dow" aria-hidden="true">
              {weekdayLetters.map((letter, letterIndex) => (
                <span key={letterIndex}>{letter}</span>
              ))}
            </div>
            <div className="vl-mini-grid">
              {Array.from({ length: offset }, (_, padIndex) => (
                <span key={`pad-${padIndex}`} />
              ))}
              {cells}
            </div>
          </div>
        );
      })}
    </div>
  );

  const monthOffset = vlWeekday(vlIso(calYear, calMonth, 1));
  const previousMonth: [number, number] = calMonth === 1 ? [calYear - 1, 12] : [calYear, calMonth - 1];
  const nextMonth: [number, number] = calMonth === 12 ? [calYear + 1, 1] : [calYear, calMonth + 1];
  const monthView = (
    <div className="vl-month">
      <div className="vl-month-head">
        <button
          className="secondary-button"
          type="button"
          disabled={previousMonth[0] < VL_YEAR}
          onClick={() => {
            setCalYear(previousMonth[0]);
            setCalMonth(previousMonth[1]);
          }}
        >
          ‹ Previous
        </button>
        <h3>{monthTitle(calYear, calMonth)}</h3>
        <button
          className="secondary-button"
          type="button"
          disabled={nextMonth[0] > VL_YEAR + 1}
          onClick={() => {
            setCalYear(nextMonth[0]);
            setCalMonth(nextMonth[1]);
          }}
        >
          Next ›
        </button>
      </div>
      <div className="vl-big-dow" aria-hidden="true">
        {weekdayNames.map((name) => (
          <span key={name}>{name}</span>
        ))}
      </div>
      <div className="vl-big-grid">
        {Array.from({ length: monthOffset }, (_, index) => (
          <div className="pad" key={`pad-${index}`} />
        ))}
        {Array.from({ length: daysInMonth(calYear, calMonth) }, (_, index) => {
          const date = vlIso(calYear, calMonth, index + 1);
          const ids = leaveByDate[date] ?? [];
          const weekday = vlWeekday(date);
          const holiday = holidayMap[date];
          return (
            <div
              key={date}
              className={holiday ? "holiday" : weekday === 0 || weekday === 6 ? "weekend" : ""}
            >
              <span className="vl-big-num">
                <span>{index + 1}</span>
                <em>{holiday ? holiday.name : ids.length ? `${ids.length} off` : ""}</em>
              </span>
              <span className="vl-chips">
                {ids.slice(0, 6).map((id) => (
                  <span
                    key={id}
                    className={`vl-chip ${filterId === id ? "highlight" : ""}`}
                    title={nurseById[id] ? vlDisplayName(nurseById[id]) : id}
                  >
                    {nurseById[id]?.initials ?? id}
                  </span>
                ))}
                {ids.length > 6 ? <span className="vl-chip more">+{ids.length - 6}</span> : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );

  const dayPanel = selectedDay ? (
    <aside className="vl-day-panel">
      <h3>{longDate(selectedDay)}</h3>
      {holidayMap[selectedDay] ? (
        <p>
          Holiday: {holidayMap[selectedDay].name}
          {holidayMap[selectedDay].provisional ? " (provisional)" : ""}
        </p>
      ) : null}
      <p>{(leaveByDate[selectedDay] ?? []).length ? `${leaveByDate[selectedDay].length} staff on leave` : "Nobody on leave"}</p>
      <ul>
        {(leaveByDate[selectedDay] ?? []).map((id) => (
          <li key={id}>
            <span className="vl-avatar">{nurseById[id]?.initials}</span>
            {nurseById[id] ? vlDisplayName(nurseById[id]) : id}
          </li>
        ))}
      </ul>
    </aside>
  ) : filterNurse ? (
    <aside className="vl-day-panel">
      <h3>{vlDisplayName(filterNurse)}</h3>
      <p>
        {filterWindow
          ? `Window: ${vlShortDate(filterWindow.start)} – ${vlShortDate(filterWindow.end)}`
          : "No date hired on file."}
      </p>
      <p>
        {(matrix.picks[filterNurse.id] ?? []).length
          ? `Leave: ${datesLabel(matrix.picks[filterNurse.id], Boolean(filterWindow?.extended)).join(", ")}`
          : "No days plotted yet."}
      </p>
      {filterWindow ? (
        <button className="secondary-button" type="button" onClick={() => setEditingId(filterNurse.id)}>
          <Pencil size={14} /> Edit days
        </button>
      ) : null}
    </aside>
  ) : (
    <aside className="vl-day-panel">
      <h3>Select a day</h3>
      <p>Pick a date to see who is on leave. Use “Highlight one person” to trace one staff member's days.</p>
    </aside>
  );

  return (
    <div className="vl-view">
      <div className="request-help">
        <CalendarRange size={16} />
        <p>
          <strong>Annual leave, separate from the two-week schedule.</strong> This matrix has its own link
          and does not change any two-week schedule or request. Rules: {VL_REQUIRED_DAYS} days, Monday to
          Friday only, no holidays, on or after each person's {VL_YEAR} anniversary (from the date hired in{" "}
          {staffLabel} team). The window ends Dec 31, {VL_YEAR}. October–December anniversaries run to the
          day before the {VL_YEAR + 1} anniversary.
        </p>
      </div>
      {linkPanel}
      <div className="vl-stats">
        <div>
          <span>Complete</span>
          <strong>
            {counts.complete} of {rows.length}
          </strong>
          <i>
            <b style={{ width: `${rows.length ? (counts.complete / rows.length) * 100 : 0}%` }} />
          </i>
        </div>
        <div>
          <span>Still pending</span>
          <strong>{counts.pending}</strong>
          <small>
            {counts.incomplete + counts.check
              ? `${counts.incomplete} incomplete · ${counts.check} need date checks`
              : "No rows need date checks"}
          </small>
        </div>
        <div>
          <span>Busiest day</span>
          <strong>{busiest ? monthDay(busiest[0]) : "–"}</strong>
          <small>{busiest ? `${busiest[1].length} staff on leave · ${busiest[0].slice(0, 4)}` : "No leave plotted yet"}</small>
        </div>
        <div>
          <span>Window into {VL_YEAR + 1}</span>
          <strong>{extendedCount} staff</strong>
          <small>October–December anniversaries</small>
        </div>
      </div>
      {missingHire.length ? (
        <div className="request-help vl-warning">
          <AlertTriangle size={16} />
          <p>
            <strong>
              {missingHire.length} staff can't plot leave yet.
            </strong>{" "}
            {missingHire.map((row) => vlDisplayName(row.nurse)).join(", ")}{" "}
            {missingHire.length === 1 ? "has" : "have"} no date hired before {VL_YEAR}. Add it in {staffLabel} team.
          </p>
        </div>
      ) : null}

      <section className="content-panel">
        <header className="content-heading">
          <div>
            <span>CALENDAR VIEW</span>
            <h2>Who is on leave, by day</h2>
            <p>Darker days have more staff on leave. Weekends are grey and holidays are striped.</p>
          </div>
          <div className="vl-tools">
            <div className="vl-seg" role="group" aria-label="Year">
              {[VL_YEAR, VL_YEAR + 1].map((year) => (
                <button
                  key={year}
                  type="button"
                  aria-pressed={calYear === year}
                  onClick={() => {
                    setCalYear(year);
                    if (calMode === "month") setCalMonth(1);
                  }}
                >
                  {year}
                </button>
              ))}
            </div>
            <div className="vl-seg" role="group" aria-label="Calendar view">
              <button type="button" aria-pressed={calMode === "year"} onClick={() => setCalMode("year")}>
                Year
              </button>
              <button type="button" aria-pressed={calMode === "month"} onClick={() => setCalMode("month")}>
                Month
              </button>
            </div>
            <select
              aria-label="Highlight one person"
              value={filterId}
              onChange={(event) => {
                setFilterId(event.target.value);
                setSelectedDay(null);
              }}
            >
              <option value="">Highlight one person</option>
              {nurseList.map((nurse) => (
                <option key={nurse.id} value={nurse.id}>
                  {vlDisplayName(nurse)}
                </option>
              ))}
            </select>
          </div>
        </header>
        <div className="vl-cal-layout">
          <div>
            {calMode === "year" ? yearView : monthView}
            <div className="vl-legend">
              <span><i className="h1" />1 on leave</span>
              <span><i className="h2" />2</span>
              <span><i className="h3" />3</span>
              <span><i className="h4" />4 or more</span>
              <span><i className="weekend" />Weekend</span>
              <span><i className="holiday" />Holiday</span>
              {filterNurse ? <span><i className="mine" />Highlighted person</span> : null}
            </div>
          </div>
          {dayPanel}
        </div>
      </section>

      <section className="content-panel">
        <header className="content-heading">
          <div>
            <span>MATRIX</span>
            <h2>Leave Matrix {VL_YEAR}</h2>
            <p>Same columns as the Excel form. You can edit any row, even after the link closes.</p>
          </div>
          <div>
            <button className="secondary-button" type="button" onClick={exportWorkbook} disabled={!rows.length}>
              <Download size={16} /> Export Excel
            </button>
          </div>
        </header>
        {rows.length ? (
          <div className="vl-table-wrap">
            <table className="vl-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Anniversary</th>
                  <th>Window</th>
                  <th>Leave 1–{VL_REQUIRED_DAYS}</th>
                  <th>Status</th>
                  <th><span className="sr-only">Edit</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.nurse.id}>
                    <td>
                      <span className="vl-person">
                        <span className="vl-avatar">{row.nurse.initials}</span>
                        <span>
                          <strong>{vlDisplayName(row.nurse)}</strong>
                          <small>{row.nurse.id}</small>
                        </span>
                      </span>
                    </td>
                    <td>
                      {row.nurse.dateHired ? (
                        <>
                          {formatDate(row.nurse.dateHired, { month: "short", day: "numeric" })}
                          <small>Hired {row.nurse.dateHired.slice(0, 4)}</small>
                        </>
                      ) : (
                        <small>No date hired</small>
                      )}
                    </td>
                    <td>
                      {row.window ? (
                        <>
                          {monthDay(row.window.start)} – {vlShortDate(row.window.end)}
                          {row.window.extended ? <em className="vl-ext">into {VL_YEAR + 1}</em> : null}
                        </>
                      ) : (
                        <small>Not eligible</small>
                      )}
                    </td>
                    <td>
                      <span className="vl-dates">
                        {row.picks.length ? (
                          row.picks.map((date) => {
                            const rule = vlDayRule(row.window, holidayMap, date);
                            return (
                              <span key={date} className={rule.ok ? "" : "bad"} title={rule.ok ? undefined : rule.reason}>
                                {row.window?.extended ? vlShortDate(date) : monthDay(date)}
                              </span>
                            );
                          })
                        ) : (
                          <span className="empty">Not plotted</span>
                        )}
                      </span>
                    </td>
                    <td>
                      <StatusPill status={row.status} />
                      <small>
                        {matrix.editedBy[row.nurse.id] === "manager"
                          ? "Edited by head nurse"
                          : matrix.submittedAt[row.nurse.id]
                            ? `Saved ${monthDay(vlToday(Date.parse(matrix.submittedAt[row.nurse.id])))}`
                            : ""}
                      </small>
                    </td>
                    <td>
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={!row.window}
                        onClick={() => setEditingId(row.nurse.id)}
                      >
                        <Pencil size={14} /> Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="view-empty">
            <strong>No team members yet</strong>
            <p>Add your team with their date hired in {staffLabel} team, then come back to collect leave dates.</p>
          </div>
        )}
      </section>

      <section className="content-panel">
        <header className="content-heading">
          <div>
            <span>BLOCKED DATES</span>
            <h2>Holidays</h2>
            <p>
              Staff can't pick these. Eid'l Fitr and Eid'l Adha {VL_YEAR} are not dated yet, so add them once
              declared. {VL_YEAR + 1} dates are provisional until the {VL_YEAR + 1} proclamation.
            </p>
          </div>
        </header>
        <div className="vl-holidays">
          <ul>
            {matrix.holidays.map((holiday) => (
              <li key={holiday.date}>
                <span>
                  <strong>{vlShortDate(holiday.date)}</strong> · {holiday.name}
                  {holiday.provisional ? <small> (provisional)</small> : null}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${holiday.name}`}
                  disabled={busy}
                  onClick={() =>
                    void act(
                      "holidays",
                      { holidays: matrix.holidays.filter((item) => item.date !== holiday.date) },
                      "Holiday removed.",
                    )
                  }
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
          <form className="vl-holiday-form" onSubmit={(event) => void addHoliday(event)}>
            <label>
              <span>Date</span>
              <input
                type="date"
                required
                min={`${VL_YEAR}-01-01`}
                max={`${VL_YEAR + 1}-12-31`}
                value={holidayDate}
                onChange={(event) => setHolidayDate(event.target.value)}
              />
            </label>
            <label>
              <span>Holiday name</span>
              <input
                required
                maxLength={60}
                placeholder="Eid'l Fitr"
                value={holidayName}
                onChange={(event) => setHolidayName(event.target.value)}
              />
            </label>
            <button className="primary-button" type="submit" disabled={busy}>
              <Plus size={15} /> Add holiday
            </button>
          </form>
        </div>
      </section>

      {editing && editing.window ? (
        <VlEditDialog
          nurse={editing.nurse}
          window={editing.window}
          holidays={matrix.holidays}
          picks={editing.picks}
          othersByDate={Object.fromEntries(
            Object.entries(leaveByDate).map(([date, ids]) => [date, ids.filter((id) => id !== editing.nurse.id).length]),
          )}
          busy={busy}
          onClose={() => setEditingId(null)}
          onSave={async (dates) => {
            const saved = await act(
              "save-picks",
              { nurseId: editing.nurse.id, dates },
              `Saved leave for ${vlDisplayName(editing.nurse)}.`,
            );
            if (saved) setEditingId(null);
          }}
        />
      ) : null}
    </div>
  );
}

function VlEditDialog({
  nurse,
  window,
  holidays,
  picks,
  othersByDate,
  busy,
  onClose,
  onSave,
}: {
  nurse: Nurse;
  window: VlWindow;
  holidays: VlHoliday[];
  picks: string[];
  othersByDate: Record<string, number>;
  busy: boolean;
  onClose: () => void;
  onSave: (dates: string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string[]>(picks);
  const unchanged = draft.join() === [...picks].sort().join();
  const error = vlPickError(window, vlHolidayMap(holidays), draft);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="vl-dialog" role="dialog" aria-modal="true" aria-labelledby="vl-edit-title">
        <header>
          <div>
            <span className="vl-eyebrow">EDIT AS HEAD NURSE</span>
            <h2 id="vl-edit-title">{vlDisplayName(nurse)}</h2>
            <p>
              Anniversary {vlShortDate(window.start)} · window {vlShortDate(window.start)} → {vlShortDate(window.end)}
              {window.extended ? <em className="vl-ext">runs into {VL_YEAR + 1}</em> : null}
            </p>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close">
            <X size={19} />
          </button>
        </header>
        <div className="vl-bar">
          <strong>
            Selected: {draft.length}/{VL_REQUIRED_DAYS}
          </strong>
          <button
            className="primary-button"
            type="button"
            disabled={busy || unchanged || Boolean(error)}
            onClick={() => void onSave(draft)}
          >
            {busy ? "Saving…" : "Save changes"}
          </button>
          <button className="secondary-button" type="button" disabled={!draft.length} onClick={() => setDraft([])}>
            Clear
          </button>
          <small>
            {error ??
              (draft.length < VL_REQUIRED_DAYS
                ? "Fewer than 7 days marks the row Incomplete."
                : "All 7 days chosen.")}
          </small>
        </div>
        <YearPicker
          window={window}
          holidays={holidays}
          selected={draft}
          othersByDate={othersByDate}
          locked={false}
          onToggle={(date) => setDraft((current) => toggleDate(current, date))}
        />
      </section>
    </div>
  );
}

// ---------- staff link ----------
type StaffVlSummary = {
  year: number;
  requiredDays: number;
  team: string;
  state: VlLinkState;
  closesAt: string;
};
type StaffVlRecord = StaffVlSummary & {
  nurse: { id: string; name: string; dateHired?: string };
  window: VlWindow | null;
  holidays: VlHoliday[];
  picks: string[];
  status: VlStatus;
  submittedAt: string | null;
  othersByDate: Record<string, number>;
};

export function StaffVlPage({ token }: { token: string }) {
  const [summary, setSummary] = useState<StaffVlSummary | null>(null);
  const [record, setRecord] = useState<StaffVlRecord | null>(null);
  const [nurseToken, setNurseToken] = useState("");
  const [draft, setDraft] = useState<string[]>([]);
  const [employeeId, setEmployeeId] = useState("");
  const [surname, setSurname] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  useEffect(() => {
    let active = true;
    fetch(`/api/public-vl?token=${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "This VL link is unavailable.");
        return result;
      })
      .then((result) => {
        if (active) setSummary(result);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : "This VL link is unavailable.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function post(body: Record<string, unknown>) {
    const response = await fetch(`/api/public-vl?token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Something went wrong. Try again.");
    return result;
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const result = await post({ action: "verify", nurseId: employeeId, surname });
      setRecord(result);
      setSummary(result);
      setNurseToken(result.nurseToken);
      setDraft(result.picks ?? []);
      setSaved("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your identity could not be confirmed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function save() {
    setError("");
    setSubmitting(true);
    try {
      const result = await post({ action: "submit", nurseToken, dates: draft });
      setRecord(result);
      setSummary(result);
      setDraft(result.picks ?? draft);
      setSaved(`Saved. You can change your days until ${longDate(result.closesAt)}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your leave days could not be saved.");
    } finally {
      setSubmitting(false);
    }
  }

  function startOver() {
    setRecord(null);
    setNurseToken("");
    setDraft([]);
    setError("");
    setSaved("");
  }

  const locked = record ? record.state !== "open" : false;
  const savedPicks = record ? [...record.picks].sort().join() : "";
  const unchanged = draft.join() === savedPicks;
  const holidayMap = vlHolidayMap(record?.holidays);
  const draftStatus: VlStatus | "unsaved" = record
    ? unchanged
      ? vlStatus(record.window, holidayMap, draft)
      : "unsaved"
    : "pending";

  return (
    <main className="staff-request-page vl-staff-page">
      <header className="staff-request-brand vl-staff-brand">
        <span className="login-mark">H</span>
        <span>
          <strong>HANDLED</strong>
          <small>Annual vacation leave</small>
        </span>
      </header>
      <section className="staff-request-card vl-staff-card">
        {loading ? (
          <div className="staff-request-state">
            <span className="loading-spinner" />
            <h1>Opening the VL form</h1>
          </div>
        ) : !summary ? (
          <div className="staff-request-state error">
            <AlertTriangle size={30} />
            <h1>This VL link is unavailable</h1>
            <p>{error}</p>
            <a className="secondary-button" href="/">
              Return to HANDLED sign in
            </a>
          </div>
        ) : !record ? (
          <>
            <div className="staff-request-heading">
              <span>
                ER {summary.team.toUpperCase()} · {summary.year} MANDATORY LEAVE MATRIX
              </span>
              <h1>Plot your {summary.requiredDays} mandatory leave days</h1>
              <p>
                Choose {summary.requiredDays} working days (Monday to Friday, not holidays) on or after your{" "}
                {summary.year} anniversary.{" "}
                {summary.state === "open"
                  ? `The link is open until ${longDate(summary.closesAt)}.`
                  : summary.state === "finalized"
                    ? "The matrix is final. You can still view your saved days."
                    : "This link is closed. You can still view your saved days."}
              </p>
            </div>
            <form className="staff-identity-form" onSubmit={(event) => void verify(event)}>
              <label>
                <span>Employee ID</span>
                <input
                  value={employeeId}
                  onChange={(event) => setEmployeeId(event.target.value.toUpperCase())}
                  autoComplete="off"
                  required
                />
              </label>
              <label>
                <span>Surname</span>
                <input
                  value={surname}
                  onChange={(event) => setSurname(event.target.value)}
                  autoComplete="family-name"
                  required
                />
              </label>
              {error ? (
                <p className="form-error" role="alert">
                  {error}
                </p>
              ) : null}
              <button className="primary-button" type="submit" disabled={submitting}>
                <UserRoundCheck size={16} />
                {submitting ? "Checking…" : "Continue"}
              </button>
            </form>
            <p className="staff-request-privacy">
              The link never shows the staff list. Your Employee ID and surname must match your record. The
              head nurse can see the days you choose.
            </p>
          </>
        ) : (
          <div className="vl-staff-record">
            <div className="staff-request-heading">
              <span>
                ER {record.team.toUpperCase()} · {record.year} MANDATORY LEAVE MATRIX
              </span>
              <h1>{record.nurse.name}</h1>
              <p>
                {record.window ? (
                  <>
                    Anniversary {vlShortDate(record.window.start)} · window {vlShortDate(record.window.start)} →{" "}
                    {vlShortDate(record.window.end)}
                    {record.window.extended ? (
                      <em className="vl-ext">October–December anniversary, runs into {record.year + 1}</em>
                    ) : null}
                  </>
                ) : (
                  "Your record has no date hired before the leave year, so HANDLED can't work out your anniversary. Ask your head nurse to update it."
                )}
              </p>
            </div>
            {locked ? (
              <div className="request-help vl-warning">
                <Lock size={16} />
                <p>
                  <strong>
                    {record.state === "finalized" ? "The leave matrix is final." : "This VL link is closed."}
                  </strong>{" "}
                  Your saved days are shown below. Ask your head nurse if a day needs to change.
                </p>
              </div>
            ) : null}
            {record.window ? (
              <>
                <div className="vl-bar">
                  <strong>
                    Selected: {draft.length}/{record.requiredDays}
                  </strong>
                  {!locked ? (
                    <>
                      <button
                        className="primary-button"
                        type="button"
                        disabled={submitting || unchanged || draft.length !== record.requiredDays}
                        onClick={() => void save()}
                      >
                        {submitting ? "Saving…" : "Save my leave"}
                      </button>
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={!draft.length}
                        onClick={() => setDraft([])}
                      >
                        Clear
                      </button>
                    </>
                  ) : null}
                  <small aria-live="polite">
                    {error ||
                      (locked
                        ? ""
                        : saved && unchanged
                          ? saved
                          : draft.length < record.requiredDays
                            ? `Pick ${record.requiredDays - draft.length} more`
                            : unchanged
                              ? "Saved"
                              : "Ready to save")}
                  </small>
                </div>
                <p className="vl-note">
                  Small orange number = other staff already on leave that day. Shaded, struck-through dates are
                  holidays. Weekends and dates outside your window can't be picked.
                  {!locked ? ` You can change your days until ${longDate(record.closesAt)}.` : ""}
                </p>
                <YearPicker
                  window={record.window}
                  holidays={record.holidays}
                  selected={draft}
                  othersByDate={record.othersByDate}
                  locked={locked}
                  onToggle={(date) => {
                    setSaved("");
                    setDraft((current) => toggleDate(current, date));
                  }}
                />
                <div className="vl-table-wrap">
                  <table className="vl-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Anniversary</th>
                        <th>Allowed window</th>
                        <th>Leave dates</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>
                          <strong>{record.nurse.name}</strong>
                        </td>
                        <td>{record.nurse.dateHired ? vlShortDate(record.nurse.dateHired) : "—"}</td>
                        <td>
                          {vlShortDate(record.window.start)} – {vlShortDate(record.window.end)}
                        </td>
                        <td>
                          <span className="vl-dates">
                            {draft.length ? (
                              draft.map((date) => (
                                <span key={date} className="removable">
                                  {record.window?.extended ? vlShortDate(date) : monthDay(date)}
                                  {!locked ? (
                                    <button
                                      type="button"
                                      aria-label={`Remove ${longDate(date)}`}
                                      onClick={() => setDraft((current) => current.filter((item) => item !== date))}
                                    >
                                      <X size={11} />
                                    </button>
                                  ) : null}
                                </span>
                              ))
                            ) : (
                              <span className="empty">—</span>
                            )}
                          </span>
                        </td>
                        <td>
                          <StatusPill status={draftStatus} />
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
            <footer className="staff-request-actions">
              <button className="secondary-button" type="button" onClick={startOver}>
                Not {record.nurse.name}? Start over
              </button>
            </footer>
          </div>
        )}
      </section>
    </main>
  );
}
