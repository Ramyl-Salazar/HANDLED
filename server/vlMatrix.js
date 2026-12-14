// Annual vacation-leave (VL) matrix rules. Pure functions shared by the API and the browser.
// Kept separate from the two-week schedule: nothing here reads or writes schedule data.

export const VL_YEAR = 2027;
export const VL_REQUIRED_DAYS = 7;
// Anniversaries in this month or later (Oct–Dec) get a window that runs into the next year.
export const VL_EXTEND_FROM_MONTH = 10;
// Link closing dates are interpreted at the end of the day, Philippine time.
export const VL_TIMEZONE_OFFSET = "+08:00";

const isoPattern = /^\d{4}-\d{2}-\d{2}$/;
const versionPattern = /^[A-Za-z0-9_-]{16,120}$/;

// From the head nurse's Leave_Matrix_2027.xlsx. 2027: Proclamation No. 1427, s. 2026.
// 2028 dates are provisional until the 2028 proclamation is released.
export const defaultVlHolidays = [
  ["2027-01-01", "New Year's Day"],
  ["2027-03-25", "Maundy Thursday"],
  ["2027-03-26", "Good Friday"],
  ["2027-04-09", "Araw ng Kagitingan"],
  ["2027-08-30", "National Heroes Day"],
  ["2027-11-01", "All Saints' Day"],
  ["2027-11-02", "All Souls' Day"],
  ["2027-11-30", "Bonifacio Day"],
  ["2027-12-08", "Feast of the Immaculate Conception"],
  ["2027-12-24", "Christmas Eve"],
  ["2027-12-30", "Rizal Day"],
  ["2027-12-31", "Last Day of the Year"],
  ["2028-01-01", "New Year's Day", true],
  ["2028-04-13", "Maundy Thursday", true],
  ["2028-04-14", "Good Friday", true],
  ["2028-04-15", "Black Saturday", true],
  ["2028-05-01", "Labor Day", true],
  ["2028-06-12", "Independence Day", true],
  ["2028-08-21", "Ninoy Aquino Day", true],
  ["2028-08-28", "National Heroes Day", true],
  ["2028-11-01", "All Saints' Day", true],
  ["2028-11-30", "Bonifacio Day", true],
  ["2028-12-08", "Feast of the Immaculate Conception", true],
  ["2028-12-25", "Christmas Day", true],
  ["2028-12-30", "Rizal Day", true],
  ["2028-12-31", "Last Day of the Year", true],
].map(([date, name, provisional]) => ({ date, name, provisional: Boolean(provisional) }));

const pad = (value) => String(value).padStart(2, "0");
export const vlIso = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;

export function isValidIsoDate(value) {
  if (typeof value !== "string" || !isoPattern.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function vlAddDays(isoDate, days) {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return vlIso(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function vlWeekday(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

// Today's date in the Philippines, as YYYY-MM-DD.
export function vlToday(now = Date.now()) {
  const shifted = new Date(now + 8 * 60 * 60 * 1000);
  return vlIso(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

// The window a staff member may plot leave in. Null when there is no usable hire date
// or when the person has no anniversary in the leave year (hired in or after it).
export function vlWindow(dateHired, year = VL_YEAR) {
  if (!isValidIsoDate(dateHired)) return null;
  const [hiredYear, month, rawDay] = dateHired.split("-").map(Number);
  if (hiredYear >= year) return null;
  const day = (y) => (month === 2 && rawDay === 29 && !isValidIsoDate(vlIso(y, 2, 29)) ? 28 : rawDay);
  const start = vlIso(year, month, day(year));
  const extended = month >= VL_EXTEND_FROM_MONTH;
  const end = extended ? vlAddDays(vlIso(year + 1, month, day(year + 1)), -1) : vlIso(year, 12, 31);
  return { start, end, extended };
}

export function vlHolidayMap(holidays) {
  return Object.fromEntries((holidays ?? []).map((holiday) => [holiday.date, holiday]));
}

export function vlDayRule(window, holidayMap, isoDate) {
  if (!window) return { ok: false, kind: "none", reason: "No anniversary in the leave year" };
  if (isoDate < window.start) return { ok: false, kind: "before", reason: "Before anniversary" };
  if (isoDate > window.end) return { ok: false, kind: "after", reason: "Outside window" };
  const weekday = vlWeekday(isoDate);
  if (weekday === 0 || weekday === 6) return { ok: false, kind: "weekend", reason: "Weekend" };
  const holiday = holidayMap[isoDate];
  if (holiday) return { ok: false, kind: "holiday", reason: holiday.name };
  return { ok: true, kind: "ok", reason: "" };
}

// Returns an error message, or null when the dates are acceptable.
export function vlPickError(window, holidayMap, dates, { exact = false } = {}) {
  if (!Array.isArray(dates)) return "Choose your leave dates.";
  if (!window) return "This staff record has no anniversary in the leave year. Check the date hired.";
  if (dates.some((date) => !isValidIsoDate(date))) return "One of the dates is not valid.";
  if (new Set(dates).size !== dates.length) return "Each date can be chosen only once.";
  if (dates.length > VL_REQUIRED_DAYS) return `Choose no more than ${VL_REQUIRED_DAYS} days.`;
  if (exact && dates.length !== VL_REQUIRED_DAYS) return `Choose exactly ${VL_REQUIRED_DAYS} days.`;
  const blocked = dates.find((date) => !vlDayRule(window, holidayMap, date).ok);
  if (blocked) return `${blocked} cannot be chosen: ${vlDayRule(window, holidayMap, blocked).reason}.`;
  return null;
}

export function vlStatus(window, holidayMap, dates) {
  const picked = dates ?? [];
  if (!picked.length) return "pending";
  if (picked.some((date) => !vlDayRule(window, holidayMap, date).ok)) return "check";
  return picked.length < VL_REQUIRED_DAYS ? "incomplete" : "complete";
}

export const vlStatusLabels = {
  pending: "Pending",
  incomplete: "Incomplete",
  check: "Check dates",
  complete: "Complete",
};

export function vlLinkClosesAtMs(closesAt) {
  return Date.parse(`${closesAt}T23:59:59.999${VL_TIMEZONE_OFFSET}`);
}

// "none" | "open" | "closed" | "finalized"
export function vlLinkState(matrix, now = Date.now()) {
  if (matrix?.finalized) return "finalized";
  const portal = matrix?.portal;
  if (!portal) return "none";
  if (portal.closedEarly || now > vlLinkClosesAtMs(portal.closesAt)) return "closed";
  return "open";
}

function cleanTimestamp(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value))
    ? new Date(value).toISOString()
    : undefined;
}

export function cleanVlHolidays(input, year = VL_YEAR) {
  if (!Array.isArray(input)) return defaultVlHolidays.map((holiday) => ({ ...holiday }));
  const seen = new Set();
  return input
    .slice(0, 120)
    .map((holiday) => ({
      date: String(holiday?.date ?? ""),
      name: String(holiday?.name ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, 60),
      provisional: holiday?.provisional === true,
    }))
    .filter((holiday) => {
      if (
        !isValidIsoDate(holiday.date) ||
        holiday.date < `${year}-01-01` ||
        holiday.date > `${year + 1}-12-31` ||
        !holiday.name ||
        seen.has(holiday.date)
      )
        return false;
      seen.add(holiday.date);
      return true;
    })
    .sort((left, right) => left.date.localeCompare(right.date));
}

// Lenient by design: this runs on every workspace load, so bad entries are dropped, not thrown.
export function cleanVlMatrix(input, nurses = []) {
  const raw = input && typeof input === "object" ? input : {};
  const ids = new Set(nurses.map((nurse) => nurse.id));
  const picks = {};
  for (const [nurseId, dates] of Object.entries(raw.picks ?? {})) {
    if (!ids.has(nurseId) || !Array.isArray(dates)) continue;
    const cleaned = [...new Set(dates.filter(isValidIsoDate))].sort().slice(0, VL_REQUIRED_DAYS);
    if (cleaned.length) picks[nurseId] = cleaned;
  }
  const submittedAt = {};
  for (const [nurseId, value] of Object.entries(raw.submittedAt ?? {})) {
    const stamp = cleanTimestamp(value);
    if (ids.has(nurseId) && stamp && picks[nurseId]) submittedAt[nurseId] = stamp;
  }
  const editedBy = {};
  for (const [nurseId, value] of Object.entries(raw.editedBy ?? {})) {
    if (ids.has(nurseId) && picks[nurseId] && (value === "staff" || value === "manager"))
      editedBy[nurseId] = value;
  }
  const rawPortal = raw.portal;
  const portal =
    rawPortal &&
    typeof rawPortal === "object" &&
    versionPattern.test(String(rawPortal.version ?? "")) &&
    isValidIsoDate(rawPortal.closesAt) &&
    cleanTimestamp(rawPortal.createdAt)
      ? {
          version: rawPortal.version,
          closesAt: rawPortal.closesAt,
          closedEarly: rawPortal.closedEarly === true,
          createdAt: cleanTimestamp(rawPortal.createdAt),
          updatedAt: cleanTimestamp(rawPortal.updatedAt) ?? cleanTimestamp(rawPortal.createdAt),
        }
      : undefined;
  return {
    year: VL_YEAR,
    holidays: cleanVlHolidays(raw.holidays),
    picks,
    submittedAt,
    editedBy,
    ...(portal ? { portal } : {}),
    finalized: raw.finalized === true,
    ...(raw.finalized === true && cleanTimestamp(raw.finalizedAt)
      ? { finalizedAt: cleanTimestamp(raw.finalizedAt) }
      : {}),
  };
}
