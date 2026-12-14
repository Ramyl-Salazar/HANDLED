import { randomBytes } from "node:crypto";
import { database, ensureSchema } from "../server/db.js";
import { createVlToken, isSameOrigin, json, userFromRequest } from "../server/auth.js";
import {
  cleanVlHolidays,
  cleanVlMatrix,
  isValidIsoDate,
  vlAddDays,
  vlHolidayMap,
  vlPickError,
  vlToday,
  vlWindow,
} from "../server/vlMatrix.js";
import { cleanWorkspaceCollection, workspaceEntry } from "./workspace.js";

const workspaceIdPattern = /^(primary|ws_[a-z0-9]{16,48})$/;
const actions = new Set([
  "open-link",
  "close-link",
  "finalize",
  "unfinalize",
  "save-picks",
  "holidays",
]);

function vlLink(request, user, entry) {
  const portal = entry.vlMatrix.portal;
  if (!portal) return null;
  const token = createVlToken(
    { username: user.username, workspaceId: entry.id, version: portal.version },
    process.env.ACE_SESSION_SECRET,
  );
  return `${new URL(request.url).origin}/?vl=${encodeURIComponent(token)}`;
}

function response(request, user, entry) {
  return { matrix: entry.vlMatrix, url: vlLink(request, user, entry) };
}

async function loadCollection(sql, user) {
  const rows =
    await sql`SELECT data FROM ace_workspaces WHERE account_username = ${user.username} LIMIT 1`;
  return rows[0]?.data ? cleanWorkspaceCollection(rows[0].data, user) : null;
}

export async function GET(request) {
  const user = userFromRequest(request);
  if (!user) return json({ error: "Not signed in." }, 401);
  if (user.isDemo) return json({ error: "The demo VL matrix runs in the browser only." }, 403);
  const workspaceId = new URL(request.url).searchParams.get("workspace");
  if (workspaceId && !workspaceIdPattern.test(workspaceId))
    return json({ error: "Invalid workspace." }, 400);
  const sql = database();
  if (!sql) return json({ error: "Database is unavailable." }, 503);
  try {
    await ensureSchema(sql);
    const collection = await loadCollection(sql, user);
    const entry = collection ? workspaceEntry(collection, workspaceId) : null;
    if (!entry) return json({ error: "Workspace not found." }, 404);
    return json(response(request, user, entry));
  } catch {
    return json({ error: "The VL matrix could not be loaded." }, 503);
  }
}

export async function POST(request) {
  if (!isSameOrigin(request)) return json({ error: "Request origin was rejected." }, 403);
  const user = userFromRequest(request);
  if (!user) return json({ error: "Not signed in." }, 401);
  if (user.isDemo) return json({ error: "The demo VL matrix runs in the browser only." }, 403);
  if (Number(request.headers.get("content-length") || 0) > 20_000)
    return json({ error: "Request is too large." }, 413);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const action = String(body?.action ?? "");
  const workspaceId = String(body?.workspaceId ?? "");
  if (!actions.has(action) || !workspaceIdPattern.test(workspaceId))
    return json({ error: "Invalid VL matrix request." }, 400);
  const sql = database();
  if (!sql) return json({ error: "Database is unavailable." }, 503);
  try {
    await ensureSchema(sql);
    const collection = await loadCollection(sql, user);
    const entry = collection ? workspaceEntry(collection, workspaceId) : null;
    if (!entry) return json({ error: "Workspace not found." }, 404);
    const matrix = entry.vlMatrix;
    const nowIso = new Date().toISOString();
    const today = vlToday();
    const metadata = { workspaceId: entry.id };

    if (action === "open-link") {
      const closesAt = String(body?.closesAt ?? "");
      if (!isValidIsoDate(closesAt) || closesAt < today || closesAt > vlAddDays(today, 366))
        return json({ error: "Choose a closing date between today and one year from now." }, 400);
      if (!entry.data.nurses.length)
        return json({ error: "Add the team before creating a VL link." }, 400);
      matrix.portal = {
        version: matrix.portal?.version ?? randomBytes(24).toString("base64url"),
        closesAt,
        closedEarly: false,
        createdAt: matrix.portal?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };
      matrix.finalized = false;
      delete matrix.finalizedAt;
      metadata.closesAt = closesAt;
    } else if (action === "close-link") {
      if (!matrix.portal) return json({ error: "There is no VL link to close." }, 400);
      matrix.portal = { ...matrix.portal, closedEarly: true, updatedAt: nowIso };
    } else if (action === "finalize") {
      matrix.finalized = true;
      matrix.finalizedAt = nowIso;
    } else if (action === "unfinalize") {
      matrix.finalized = false;
      delete matrix.finalizedAt;
      // Unlocking does not reopen the staff link; the head nurse reopens it explicitly.
      if (matrix.portal) matrix.portal = { ...matrix.portal, closedEarly: true, updatedAt: nowIso };
    } else if (action === "save-picks") {
      const nurseId = String(body?.nurseId ?? "").toUpperCase();
      const nurse = entry.data.nurses.find((item) => item.id === nurseId);
      if (!nurse) return json({ error: "Staff record not found." }, 404);
      const dates = Array.isArray(body?.dates) ? body.dates.map(String).sort() : null;
      const error = vlPickError(vlWindow(nurse.dateHired), vlHolidayMap(matrix.holidays), dates ?? []);
      if (!dates || error) return json({ error: error ?? "Choose leave dates." }, 400);
      if (dates.length) {
        matrix.picks[nurse.id] = dates;
        matrix.submittedAt[nurse.id] = nowIso;
        matrix.editedBy[nurse.id] = "manager";
      } else {
        delete matrix.picks[nurse.id];
        delete matrix.submittedAt[nurse.id];
        delete matrix.editedBy[nurse.id];
      }
      metadata.nurseId = nurse.id;
      metadata.dayCount = dates.length;
    } else if (action === "holidays") {
      if (!Array.isArray(body?.holidays) || body.holidays.length > 120)
        return json({ error: "Invalid holiday list." }, 400);
      const holidays = cleanVlHolidays(body.holidays);
      if (holidays.length !== body.holidays.length)
        return json({ error: "Each holiday needs a valid 2027–2028 date, a name, and no duplicate dates." }, 400);
      matrix.holidays = holidays;
      metadata.holidayCount = holidays.length;
    }

    entry.vlMatrix = cleanVlMatrix(matrix, entry.data.nurses);
    const cleaned = cleanWorkspaceCollection(collection, user, nowIso);
    await sql.transaction([
      sql`INSERT INTO ace_workspaces (account_username, data) VALUES (${user.username}, ${cleaned}) ON CONFLICT (account_username) DO UPDATE SET data = EXCLUDED.data, version = ace_workspaces.version + 1, updated_at = NOW()`,
      sql`INSERT INTO ace_audit_log (account_username, action, metadata) VALUES (${user.username}, ${`vl_${action.replace("-", "_")}`}, ${metadata})`,
    ]);
    return json(response(request, user, workspaceEntry(cleaned, entry.id)));
  } catch {
    return json({ error: "The VL matrix could not be updated." }, 503);
  }
}
