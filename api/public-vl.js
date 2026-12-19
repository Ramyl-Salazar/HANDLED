import { database, ensureSchema } from "../server/db.js";
import { createVlToken, isSameOrigin, json, readVlToken } from "../server/auth.js";
import {
  VL_REQUIRED_DAYS,
  VL_YEAR,
  cleanVlMatrix,
  vlHolidayMap,
  vlLinkState,
  vlPickError,
  vlStatus,
  vlWindow,
} from "../server/vlMatrix.js";
import { cleanWorkspaceCollection, workspaceEntry } from "./workspace.js";

const attempts = new Map();
const ATTEMPT_WINDOW = 10 * 60 * 1000;
const MAX_ATTEMPTS = 30;

function allowRequest(request) {
  const key = (request.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
  const now = Date.now();
  const recent = (attempts.get(key) || []).filter((timestamp) => now - timestamp < ATTEMPT_WINDOW);
  if (recent.length >= MAX_ATTEMPTS) return false;
  recent.push(now);
  attempts.set(key, recent);
  return true;
}

function normalizedIdentity(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

// Accepts the surname with or without a suffix ("Vinluan Jr." or "Vinluan") and with or without ñ.
export function surnameMatches(nurse, typed) {
  const stored = String(nurse?.surname || String(nurse?.name ?? "").trim().split(/\s+/).at(-1));
  const withoutSuffix = stored.replace(/[\s,]+(jr|sr|ii|iii|iv|v)\.?$/i, "");
  const value = normalizedIdentity(typed);
  return Boolean(value) && [stored, withoutSuffix].some((name) => normalizedIdentity(name) === value);
}

async function loadContext(request) {
  const token = new URL(request.url).searchParams.get("token");
  const payload = readVlToken(token, process.env.ACE_SESSION_SECRET);
  if (!payload || payload.nurseId) return null;
  const sql = database();
  if (!sql) return null;
  await ensureSchema(sql);
  const rows =
    await sql`SELECT data, version FROM ace_workspaces WHERE account_username = ${payload.username} LIMIT 1`;
  if (!rows[0]?.data) return null;
  const collection = cleanWorkspaceCollection(rows[0].data, { username: payload.username });
  const entry = workspaceEntry(collection, payload.workspaceId);
  if (!entry || entry.vlMatrix.portal?.version !== payload.version) return null;
  return { payload, sql, collection, entry, matrix: entry.vlMatrix, version: rows[0].version };
}

function linkSummary(context) {
  return {
    year: VL_YEAR,
    requiredDays: VL_REQUIRED_DAYS,
    team: context.entry.staffType === "orderlies" ? "Orderlies" : "Nurses",
    state: vlLinkState(context.matrix),
    closesAt: context.matrix.portal.closesAt,
  };
}

// What one verified staff member may see: their own record plus per-day counts, never names.
function staffView(context, nurse) {
  const matrix = context.matrix;
  const window = vlWindow(nurse.dateHired);
  const holidays = vlHolidayMap(matrix.holidays);
  const othersByDate = {};
  if (window) {
    for (const [nurseId, dates] of Object.entries(matrix.picks)) {
      if (nurseId === nurse.id) continue;
      for (const date of dates)
        if (date >= window.start && date <= window.end) othersByDate[date] = (othersByDate[date] ?? 0) + 1;
    }
  }
  return {
    ...linkSummary(context),
    nurse: {
      id: nurse.id,
      name: `${nurse.surname.toUpperCase()}, ${nurse.firstName}`,
      dateHired: nurse.dateHired,
    },
    window,
    holidays: window
      ? matrix.holidays.filter((holiday) => holiday.date >= window.start && holiday.date <= window.end)
      : [],
    picks: matrix.picks[nurse.id] ?? [],
    status: vlStatus(window, holidays, matrix.picks[nurse.id]),
    submittedAt: matrix.submittedAt[nurse.id] ?? null,
    othersByDate,
  };
}

export async function GET(request) {
  try {
    const context = await loadContext(request);
    if (!context) return json({ error: "This VL link is invalid or has been replaced." }, 404);
    return json(linkSummary(context));
  } catch {
    return json({ error: "The VL form is temporarily unavailable." }, 503);
  }
}

export async function POST(request) {
  if (!isSameOrigin(request)) return json({ error: "Request origin was rejected." }, 403);
  if (!allowRequest(request)) return json({ error: "Too many attempts. Try again later." }, 429);
  if (Number(request.headers.get("content-length") || 0) > 4096)
    return json({ error: "Request is too large." }, 413);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  try {
    let context = await loadContext(request);
    if (!context) return json({ error: "This VL link is invalid or has been replaced." }, 404);
    const action = String(body?.action ?? "");
    if (action === "verify") {
      const nurseId = String(body?.nurseId ?? "").trim().toUpperCase();
      const nurse = context.entry.data.nurses.find(
        (item) => item.id === nurseId && surnameMatches(item, body?.surname),
      );
      if (!nurse) return json({ error: "The Employee ID and surname did not match." }, 401);
      return json({
        ...staffView(context, nurse),
        nurseToken: createVlToken(
          {
            username: context.payload.username,
            workspaceId: context.entry.id,
            version: context.payload.version,
            nurseId: nurse.id,
            exp: Date.now() + 30 * 60 * 1000,
          },
          process.env.ACE_SESSION_SECRET,
        ),
      });
    }
    if (action !== "submit") return json({ error: "Invalid request action." }, 400);
    const staff = readVlToken(body?.nurseToken, process.env.ACE_SESSION_SECRET);
    if (
      !staff?.nurseId ||
      staff.username !== context.payload.username ||
      staff.workspaceId !== context.entry.id ||
      staff.version !== context.payload.version
    )
      return json({ error: "Your session expired. Enter your Employee ID and surname again." }, 401);
    const dates = Array.isArray(body?.dates) ? body.dates.map(String).sort() : [];
    // Another submission can save between load and write. Retry against fresh data
    // so one staff member's picks do not replace another's.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!context || context.payload.version !== staff.version)
        return json({ error: "This VL link is invalid or has been replaced." }, 404);
      const nurse = context.entry.data.nurses.find((item) => item.id === staff.nurseId);
      if (!nurse) return json({ error: "Staff record not found." }, 404);
      const state = vlLinkState(context.matrix);
      if (state !== "open")
        return json(
          {
            error:
              state === "finalized"
                ? "The leave matrix is final. Ask your head nurse to change your days."
                : "This VL link is closed. Ask your head nurse to change your days.",
          },
          409,
        );
      const error = vlPickError(vlWindow(nurse.dateHired), vlHolidayMap(context.matrix.holidays), dates, {
        exact: true,
      });
      if (error) return json({ error }, 400);
      const submittedAt = new Date().toISOString();
      context.matrix.picks[nurse.id] = dates;
      context.matrix.submittedAt[nurse.id] = submittedAt;
      context.matrix.editedBy[nurse.id] = "staff";
      context.entry.vlMatrix = cleanVlMatrix(context.matrix, context.entry.data.nurses);
      const cleaned = cleanWorkspaceCollection(
        context.collection,
        { username: context.payload.username },
        submittedAt,
      );
      // The audit row is inserted only when the conditional update succeeds.
      const saved = await context.sql`
        WITH updated AS (
          UPDATE ace_workspaces SET data = ${cleaned}, version = version + 1, updated_at = NOW()
          WHERE account_username = ${context.payload.username} AND version = ${context.version}
          RETURNING account_username
        )
        INSERT INTO ace_audit_log (account_username, action, metadata)
        SELECT account_username, 'vl_staff_submitted', ${{ workspaceId: context.entry.id, nurseId: nurse.id, dayCount: dates.length }}
        FROM updated RETURNING account_username
      `;
      if (saved.length) {
        context.matrix = workspaceEntry(cleaned, context.entry.id).vlMatrix;
        return json({ ok: true, ...staffView(context, nurse) });
      }
      context = await loadContext(request);
    }
    return json({ error: "The VL matrix changed while saving. Please try again." }, 409);
  } catch {
    return json({ error: "Your leave days could not be saved." }, 503);
  }
}
