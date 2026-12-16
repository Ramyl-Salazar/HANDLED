import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequestToken } from "./auth.js";

const store = { data: null, audit: [] };
function run(query) {
  if (query.text.startsWith("SELECT data"))
    return [{ data: structuredClone(store.data) }];
  if (query.text.startsWith("UPDATE ace_workspaces"))
    store.data = structuredClone(query.values[0]);
  if (query.text.startsWith("INSERT INTO ace_audit_log"))
    store.audit.push(query.values[1]);
  return [];
}
function sql(strings, ...values) {
  const query = { text: strings.join("?").trim(), values };
  query.then = (resolve, reject) => Promise.resolve().then(() => run(query)).then(resolve, reject);
  return query;
}
sql.transaction = async (queries) => queries.forEach(run);
vi.mock("./db.js", () => ({ database: () => sql, ensureSchema: async () => {} }));

const { POST } = await import("../api/public-request.js");
const secret = "test-secret-for-public-requests-0123456789";
process.env.ACE_SESSION_SECRET = secret;
const origin = "http://handled.test";
const version = "request-version-0123456789";
const nurse = {
  id: "N-201", name: "Test Nurse", firstName: "Test", surname: "Nurse",
  role: "Staff nurse", targetShifts: 5, dateHired: "2020-01-01",
};

beforeEach(() => {
  store.audit = [];
  store.data = {
    schemaVersion: 2,
    activeWorkspaceId: "primary",
    workspaces: [{
      id: "primary", name: "Emergency Department", staffType: "nurses",
      createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
      data: {
        nurses: [nurse],
        settings: { erBeds: 15, morningCoverage: 4, afternoonCoverage: 4,
          nightCoverage: 4, chargeNursesPerShift: 0, coverageOverrides: [], maximumShifts: 5 },
        weekOffset: 0,
        weeks: { 0: {
          requests: { "N-201-d0": { choice: "morning", status: "requested" } },
          requestPortal: { enabled: true, version, maxRequests: 7,
            createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
        } },
      },
    }],
  };
});

async function submit(requests) {
  const portalToken = createRequestToken({ username: "acesalazar", workspaceId: "primary", weekOffset: 0, version }, secret);
  const nurseToken = createRequestToken({ username: "acesalazar", workspaceId: "primary", weekOffset: 0, version,
    nurseId: "N-201", exp: Date.now() + 60_000 }, secret);
  const body = { action: "submit", nurseToken, ...(requests === undefined ? {} : { requests }) };
  const response = await POST(new Request(`${origin}/api/public-request?token=${encodeURIComponent(portalToken)}`, {
    method: "POST", headers: { origin, "content-type": "application/json", "x-forwarded-for": "192.0.2.1" },
    body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}

describe("public request submission", () => {
  it("rejects missing or malformed requests without erasing saved requests", async () => {
    for (const requests of [undefined, null, [], "bad"]) {
      const result = await submit(requests);
      expect(result.status).toBe(400);
      expect(store.data.workspaces[0].data.weeks[0].requests["N-201-d0"]).toBeDefined();
    }
    expect(store.audit).toEqual([]);
  });

  it("allows an explicit empty request map to clear a prior submission", async () => {
    const result = await submit({});
    expect(result.status).toBe(200);
    expect(store.data.workspaces[0].data.weeks[0].requests).toEqual({});
  });
});
