export type VlHoliday = { date: string; name: string; provisional: boolean };
export type VlWindow = { start: string; end: string; extended: boolean };
export type VlDayKind = "ok" | "none" | "before" | "after" | "weekend" | "holiday";
export type VlDayRule = { ok: boolean; kind: VlDayKind; reason: string };
export type VlStatus = "pending" | "incomplete" | "check" | "complete";
export type VlLinkState = "none" | "open" | "closed" | "finalized";
export type VlPortal = {
  version: string;
  closesAt: string;
  closedEarly: boolean;
  createdAt: string;
  updatedAt: string;
};
export type VlMatrix = {
  year: number;
  holidays: VlHoliday[];
  picks: Record<string, string[]>;
  submittedAt: Record<string, string>;
  editedBy: Record<string, "staff" | "manager">;
  portal?: VlPortal;
  finalized: boolean;
  finalizedAt?: string;
};

export const VL_YEAR: number;
export const VL_REQUIRED_DAYS: number;
export const VL_EXTEND_FROM_MONTH: number;
export const VL_TIMEZONE_OFFSET: string;
export const defaultVlHolidays: VlHoliday[];
export const vlStatusLabels: Record<VlStatus, string>;
export function vlIso(year: number, month: number, day: number): string;
export function isValidIsoDate(value: unknown): value is string;
export function vlAddDays(isoDate: string, days: number): string;
export function vlWeekday(isoDate: string): number;
export function vlToday(now?: number): string;
export function vlWindow(dateHired: string | undefined, year?: number): VlWindow | null;
export function vlHolidayMap(holidays: VlHoliday[] | undefined): Record<string, VlHoliday>;
export function vlDayRule(
  window: VlWindow | null,
  holidayMap: Record<string, VlHoliday>,
  isoDate: string,
): VlDayRule;
export function vlPickError(
  window: VlWindow | null,
  holidayMap: Record<string, VlHoliday>,
  dates: string[],
  options?: { exact?: boolean },
): string | null;
export function vlStatus(
  window: VlWindow | null,
  holidayMap: Record<string, VlHoliday>,
  dates: string[] | undefined,
): VlStatus;
export function vlLinkClosesAtMs(closesAt: string): number;
export function vlLinkState(matrix: VlMatrix | null | undefined, now?: number): VlLinkState;
export function cleanVlHolidays(input: unknown, year?: number): VlHoliday[];
export function cleanVlMatrix(
  input: unknown,
  nurses?: { id: string; dateHired?: string }[],
): VlMatrix;
