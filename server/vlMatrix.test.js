import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanVlMatrix,
  vlAddDays,
  vlDayRule,
  vlHolidayMap,
  vlLinkState,
  vlPickError,
  vlStatus,
  vlToday,
  vlWindow,
} from "./vlMatrix.js";

// ---------- in-memory stand-in for Neon ----------
const store = { data: null, version: 1, audit: [], conflicts: 0 };
function run(query) {
  if (query.text.startsWith("SELECT data")) return store.data ? [{ data: structuredClone(store.data), version: store.version }] : [];
  if (query.text.startsWith("WITH updated AS")) {
    if (query.values[2] !== store.version) {
      store.conflicts++;
      return [];
    }
    store.data = structuredClone(query.values[0]);
    store.version++;
    store.audit.push(query.values[3]);
    return [{ account_username: query.values[1] }];
  }
  if (query.text.startsWith("INSERT INTO ace_workspaces")) store.data = structuredClone(query.values[1]);
  else if (query.text.startsWith("UPDATE ace_workspaces")) { store.data = structuredClone(query.values[0]); store.version++; }
  else if (query.text.startsWith("INSERT INTO ace_audit_log")) store.audit.push(query.values[1]);
  return [];
}
function sql(strings, ...values) {
  const query = { text: strings.join("?").trim(), values };
  query.then = (resolve, reject) => Promise.resolve().then(() => run(query)).then(resolve, reject);
  return query;
}
sql.transaction = async (queries) => queries.forEach(run);
vi.mock("./db.js", () => ({ database: () => sql, ensureSchema: async () => {} }));

const { createSession } = await import("./auth.js");
const managerApi = await import("../api/vl-matrix.js");
const publicApi = await import("../api/public-vl.js");
const workspaceApi = await import("../api/workspace.js");

const origin = "http://handled.test";
const secret = "test-secret-for-vl-matrix-0123456789";
process.env.ACE_SESSION_SECRET = secret;

const roster = [
  { id: "O-201", firstName: "Paolo Reyes", surname: "Dizon", dateHired: "2012-08-09" },
  { id: "O-202", firstName: "Kenneth Ong", surname: "Villareal", dateHired: "2018-10-14" },
  { id: "O-203", firstName: "Marco Dela Cruz", surname: "Vinluan Jr.", dateHired: "2001-04-04" },
  { id: "O-204", firstName: "Lea", surname: "Rañas", dateHired: "2023-07-18" },
  { id: "O-205", firstName: "New", surname: "Hire", dateHired: "2027-03-01" },
].map((nurse) => ({ ...nurse, name: `${nurse.firstName} ${nurse.surname}`, role: "Staff nurse", targetShifts: 5 }));

const settings = {
  erBeds: 15,
  morningCoverage: 4,
  afternoonCoverage: 4,
  nightCoverage: 4,
  chargeNursesPerShift: 0,
  coverageOverrides: [],
  maximumShifts: 5,
};

function seed() {
  store.audit = [];
  store.version = 1;
  store.conflicts = 0;
  store.data = {
    schemaVersion: 2,
    activeWorkspaceId: "primary",
    workspaces: [
      {
        id: "primary",
        name: "ER Orderlies",
        staffType: "orderlies",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        data: { nurses: roster, settings, weeks: {}, weekOffset: 0 },
      },
    ],
  };
}

const session = createSession(
  { username: "acesalazar", name: "Head Nurse", role: "Emergency department", isDemo: false, seeded: false },
  secret,
);
const cookie = `ace_session=${encodeURIComponent(session)}`;

async function manager(method, body, query = "?workspace=primary") {
  const response = await managerApi[method](
    new Request(`${origin}/api/vl-matrix${query}`, {
      method,
      headers: { cookie, origin, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify({ workspaceId: "primary", ...body }) } : {}),
    }),
  );
  return { status: response.status, body: await response.json() };
}

async function staff(token, body) {
  const response = await publicApi[body ? "POST" : "GET"](
    new Request(`${origin}/api/public-vl?token=${encodeURIComponent(token)}`, {
      method: body ? "POST" : "GET",
      headers: { origin, "content-type": "application/json", "x-forwarded-for": `10.0.0.${Math.floor(Math.random() * 250)}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
  return { status: response.status, body: await response.json() };
}

const sevenDays = ["2027-08-16", "2027-08-17", "2027-08-18", "2027-08-19", "2027-08-20", "2027-09-06", "2027-09-07"];

describe("VL rules", () => {
  it("starts on the 2027 anniversary and ends Dec 31 unless the anniversary is October–December", () => {
    expect(vlWindow("1990-07-30")).toEqual({ start: "2027-07-30", end: "2027-12-31", extended: false });
    expect(vlWindow("2019-11-05")).toEqual({ start: "2027-11-05", end: "2028-11-04", extended: true });
    expect(vlWindow("2020-12-07")).toEqual({ start: "2027-12-07", end: "2028-12-06", extended: true });
    expect(vlWindow("2018-10-01")?.end).toBe("2028-09-30");
    expect(vlWindow("2026-01-12")?.start).toBe("2027-01-12");
  });

  it("handles leap-day hires and staff with no 2027 anniversary", () => {
    expect(vlWindow("2000-02-29")?.start).toBe("2027-02-28");
    expect(vlWindow("2027-03-01")).toBeNull();
    expect(vlWindow("")).toBeNull();
    expect(vlWindow(undefined)).toBeNull();
  });

  it("blocks weekends, holidays, and dates outside the window", () => {
    const window = vlWindow("2012-08-09");
    const holidays = vlHolidayMap([{ date: "2027-08-30", name: "National Heroes Day", provisional: false }]);
    expect(vlDayRule(window, holidays, "2027-08-06").kind).toBe("before");
    expect(vlDayRule(window, holidays, "2027-08-14").kind).toBe("weekend");
    expect(vlDayRule(window, holidays, "2027-08-30")).toMatchObject({ kind: "holiday", reason: "National Heroes Day" });
    expect(vlDayRule(window, holidays, "2028-01-03").kind).toBe("after");
    expect(vlDayRule(window, holidays, "2027-08-09").ok).toBe(true);
  });

  it("requires exactly seven unique allowed days from staff", () => {
    const window = vlWindow("2012-08-09");
    expect(vlPickError(window, {}, sevenDays, { exact: true })).toBeNull();
    expect(vlPickError(window, {}, sevenDays.slice(0, 6), { exact: true })).toMatch(/exactly 7/);
    expect(vlPickError(window, {}, sevenDays.slice(0, 6))).toBeNull();
    expect(vlPickError(window, {}, [...sevenDays.slice(0, 6), sevenDays[0]])).toMatch(/only once/);
    expect(vlPickError(window, {}, [...sevenDays, "2027-09-08"])).toMatch(/no more than 7/);
    expect(vlStatus(window, {}, [])).toBe("pending");
    expect(vlStatus(window, {}, sevenDays.slice(0, 3))).toBe("incomplete");
    expect(vlStatus(window, {}, sevenDays)).toBe("complete");
    expect(vlStatus(window, vlHolidayMap([{ date: "2027-08-16", name: "New", provisional: false }]), sevenDays)).toBe("check");
  });

  it("closes the link at the end of the closing day in Philippine time", () => {
    const matrix = { finalized: false, portal: { closesAt: "2027-01-15", closedEarly: false } };
    expect(vlLinkState(matrix, Date.parse("2027-01-15T15:59:00Z"))).toBe("open");
    expect(vlLinkState(matrix, Date.parse("2027-01-15T16:00:01Z"))).toBe("closed");
    expect(vlLinkState({ ...matrix, finalized: true }, Date.parse("2027-01-01T00:00:00Z"))).toBe("finalized");
    expect(vlLinkState({ finalized: false })).toBe("none");
  });

  it("cleans stored matrices without throwing on bad data", () => {
    const cleaned = cleanVlMatrix(
      {
        picks: { "O-201": ["2027-08-16", "2027-08-16", "bad"], GHOST: ["2027-08-16"] },
        editedBy: { "O-201": "hacker" },
        holidays: [{ date: "2027-02-30", name: "Bad" }, { date: "2027-06-14", name: " Local " }],
        portal: { version: "short" },
      },
      roster,
    );
    expect(cleaned.picks).toEqual({ "O-201": ["2027-08-16"] });
    expect(cleaned.editedBy).toEqual({});
    expect(cleaned.holidays).toEqual([{ date: "2027-06-14", name: "Local", provisional: false }]);
    expect(cleaned.portal).toBeUndefined();
    expect(cleanVlMatrix(undefined, roster).holidays.length).toBeGreaterThan(20);
  });
});

describe("VL matrix API", () => {
  beforeEach(seed);

  async function openLink() {
    const opened = await manager("POST", { action: "open-link", closesAt: vlAddDays(vlToday(), 30) });
    expect(opened.status).toBe(200);
    return new URL(opened.body.url).searchParams.get("vl");
  }
  async function verify(token, nurseId, surname) {
    return staff(token, { action: "verify", nurseId, surname });
  }

  it("lets staff plot exactly seven valid days through the link, without exposing names", async () => {
    const initial = await manager("GET");
    expect(initial.body.url).toBeNull();
    const token = await openLink();
    expect((await staff(token)).body).toMatchObject({ state: "open", team: "Orderlies", requiredDays: 7 });

    expect((await verify(token, "O-201", "Cruz")).status).toBe(401);
    const verified = await verify(token, "o-201", "dizon");
    expect(verified.status).toBe(200);
    expect(verified.body.window).toEqual({ start: "2027-08-09", end: "2027-12-31", extended: false });
    expect(JSON.stringify(verified.body)).not.toContain("Villareal");
    const nurseToken = verified.body.nurseToken;

    const submit = (dates) => staff(token, { action: "submit", nurseToken, dates });
    expect((await submit(sevenDays.slice(0, 6))).status).toBe(400);
    expect((await submit([...sevenDays.slice(0, 6), "2027-08-21"])).body.error).toMatch(/Weekend/);
    expect((await submit([...sevenDays.slice(0, 6), "2027-08-30"])).body.error).toMatch(/National Heroes Day/);
    expect((await submit([...sevenDays.slice(0, 6), "2027-08-02"])).body.error).toMatch(/Before anniversary/);
    const saved = await submit(sevenDays);
    expect(saved.status).toBe(200);
    expect(saved.body.status).toBe("complete");

    const matrix = (await manager("GET")).body.matrix;
    expect(matrix.picks["O-201"]).toEqual(sevenDays);
    expect(matrix.editedBy["O-201"]).toBe("staff");

    const colleague = await verify(token, "O-202", "Villareal");
    expect(colleague.body.window.end).toBe("2028-10-13");
    expect(colleague.body.othersByDate).toEqual({});
    const overlapping = await verify(token, "O-203", "Vinluan");
    expect(overlapping.status).toBe(200);
    expect(overlapping.body.othersByDate["2027-08-16"]).toBe(1);
    expect(store.audit.some((entry) => entry.nurseId === "O-201")).toBe(true);
  });

  it("preserves both staff submissions when they race on the same workspace version", async () => {
    const token = await openLink();
    const first = (await verify(token, "O-201", "Dizon")).body.nurseToken;
    const second = (await verify(token, "O-203", "Vinluan")).body.nurseToken;
    const [firstResult, secondResult] = await Promise.all([
      staff(token, { action: "submit", nurseToken: first, dates: sevenDays }),
      staff(token, { action: "submit", nurseToken: second, dates: sevenDays }),
    ]);
    expect(firstResult.status).toBe(200);
    expect(secondResult.status).toBe(200);
    const matrix = (await manager("GET")).body.matrix;
    expect(matrix.picks["O-201"]).toEqual(sevenDays);
    expect(matrix.picks["O-203"]).toEqual(sevenDays);
    expect(store.conflicts).toBeGreaterThan(0);
    expect(store.audit.filter((entry) => entry.nurseId === "O-201" || entry.nurseId === "O-203")).toHaveLength(2);
  });

  it("accepts surnames without suffixes or accents", async () => {
    const token = await openLink();
    expect((await verify(token, "O-203", "Vinluan Jr.")).status).toBe(200);
    expect((await verify(token, "O-204", "Ranas")).status).toBe(200);
    expect((await verify(token, "O-204", "Rañas")).status).toBe(200);
    const notEligible = await verify(token, "O-205", "Hire");
    expect(notEligible.body.window).toBeNull();
  });

  it("stops staff edits once the link is closed or the matrix is final, but not the head nurse", async () => {
    const token = await openLink();
    const nurseToken = (await verify(token, "O-201", "Dizon")).body.nurseToken;
    await manager("POST", { action: "close-link" });
    const closed = await staff(token, { action: "submit", nurseToken, dates: sevenDays });
    expect(closed.status).toBe(409);
    expect(closed.body.error).toMatch(/closed/);
    expect((await verify(token, "O-201", "Dizon")).body.state).toBe("closed");

    await manager("POST", { action: "finalize" });
    expect((await staff(token, { action: "submit", nurseToken, dates: sevenDays })).body.error).toMatch(/final/);

    const edit = await manager("POST", { action: "save-picks", nurseId: "O-201", dates: sevenDays.slice(0, 3) });
    expect(edit.status).toBe(200);
    expect(edit.body.matrix.picks["O-201"]).toEqual(sevenDays.slice(0, 3));
    expect(edit.body.matrix.editedBy["O-201"]).toBe("manager");
    const blocked = await manager("POST", { action: "save-picks", nurseId: "O-201", dates: ["2027-08-14"] });
    expect(blocked.status).toBe(400);

    const unlocked = await manager("POST", { action: "unfinalize" });
    expect(vlLinkState(unlocked.body.matrix)).toBe("closed");
    const reopened = await manager("POST", { action: "open-link", closesAt: vlAddDays(vlToday(), 7) });
    expect(new URL(reopened.body.url).searchParams.get("vl")).toBe(token);
    expect((await staff(token, { action: "submit", nurseToken, dates: sevenDays })).status).toBe(200);
  });

  it("rejects past closing dates and invalid holiday lists", async () => {
    expect((await manager("POST", { action: "open-link", closesAt: vlAddDays(vlToday(), -1) })).status).toBe(400);
    expect((await manager("POST", { action: "holidays", holidays: [{ date: "2027-13-01", name: "x" }] })).status).toBe(400);
    const updated = await manager("POST", {
      action: "holidays",
      holidays: [{ date: "2027-06-14", name: "Eid'l Adha", provisional: false }],
    });
    expect(updated.body.matrix.holidays).toEqual([{ date: "2027-06-14", name: "Eid'l Adha", provisional: false }]);
  });

  it("keeps the VL matrix when the two-week schedule workspace is saved", async () => {
    await openLink();
    await manager("POST", { action: "save-picks", nurseId: "O-201", dates: sevenDays });
    const response = await workspaceApi.PUT(
      new Request(`${origin}/api/workspace`, {
        method: "PUT",
        headers: { cookie, origin, "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: "primary", workspace: store.data.workspaces[0].data }),
      }),
    );
    expect(response.status).toBe(200);
    expect(store.data.workspaces[0].vlMatrix.picks["O-201"]).toEqual(sevenDays);
    expect(store.data.workspaces[0].vlMatrix.portal).toBeDefined();
  });

  it("rejects links for another account's version and the demo account", async () => {
    await openLink();
    expect((await staff("forged.token")).status).toBe(404);
    const demo = createSession({ username: "demo", name: "Demo", role: "Demo", isDemo: true, seeded: true }, secret);
    const response = await managerApi.GET(
      new Request(`${origin}/api/vl-matrix`, { headers: { cookie: `ace_session=${demo}` } }),
    );
    expect(response.status).toBe(403);
  });
});
