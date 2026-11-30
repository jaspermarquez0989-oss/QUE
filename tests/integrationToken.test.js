// Run with: node --test tests/*.test.js
import assert from "node:assert/strict";
import test from "node:test";
import { assertIntegrationToken, integrationToken, requireKioskToken } from "../middleware/kioskToken.js";

const GOOD = "a".repeat(40);
const OLD = "b".repeat(40);

const response = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
};
const request = (headers = {}) => ({ get: (name) => headers[name.toLowerCase()] });

const withEnv = (values, action) => {
  const saved = Object.fromEntries(["QUEUE_INTEGRATION_API_TOKEN", "INTEGRATION_API_TOKEN", "KIOSK_API_TOKEN", "ERP_API_TOKEN"].map((key) => [key, process.env[key]]));
  for (const key of Object.keys(saved)) delete process.env[key];
  Object.assign(process.env, values);
  try {
    return action();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

test("INTEGRATION_API_TOKEN is the inbound token", () => {
  assert.deepEqual(integrationToken({ INTEGRATION_API_TOKEN: GOOD }), { name: "INTEGRATION_API_TOKEN", value: GOOD });
});

test("KIOSK_API_TOKEN is used only when INTEGRATION_API_TOKEN is unset or empty", () => {
  assert.deepEqual(integrationToken({ KIOSK_API_TOKEN: OLD }), { name: "KIOSK_API_TOKEN", value: OLD });
  assert.deepEqual(integrationToken({ INTEGRATION_API_TOKEN: "", KIOSK_API_TOKEN: OLD }), { name: "KIOSK_API_TOKEN", value: OLD });
  assert.equal(integrationToken({ INTEGRATION_API_TOKEN: GOOD, KIOSK_API_TOKEN: OLD }).value, GOOD);
  assert.equal(integrationToken({}), null);
});

test("start-up check refuses short or spaced tokens and names the variable", () => {
  assert.throws(() => assertIntegrationToken({ INTEGRATION_API_TOKEN: "short" }), /^Error: INTEGRATION_API_TOKEN must be at least 32/);
  assert.throws(() => assertIntegrationToken({ INTEGRATION_API_TOKEN: `${GOOD} ` }), /INTEGRATION_API_TOKEN/);
  assert.doesNotThrow(() => assertIntegrationToken({ INTEGRATION_API_TOKEN: GOOD }));
  assert.doesNotThrow(() => assertIntegrationToken({}));
});

test("guard: the new token passes, the old one is refused once the new one is set", () => {
  withEnv({ INTEGRATION_API_TOKEN: GOOD, KIOSK_API_TOKEN: OLD }, () => {
    let passed = 0;
    requireKioskToken(request({ authorization: `Bearer ${GOOD}` }), response(), () => { passed += 1; });
    requireKioskToken(request({ "x-api-key": GOOD }), response(), () => { passed += 1; });
    assert.equal(passed, 2);
    const res = response();
    requireKioskToken(request({ authorization: `Bearer ${OLD}` }), res, () => assert.fail("old token must not pass"));
    assert.equal(res.statusCode, 401);
  });
  withEnv({}, () => {
    const res = response();
    requireKioskToken(request({ authorization: `Bearer ${GOOD}` }), res, () => assert.fail("must not pass"));
    assert.equal(res.statusCode, 503);
  });
});

test("a short legacy KIOSK_API_TOKEN does not stop start-up; its endpoints stay off (503)", () => {
  assert.doesNotThrow(() => assertIntegrationToken({ KIOSK_API_TOKEN: "short" }));
  withEnv({ KIOSK_API_TOKEN: "short" }, () => {
    const res = response();
    requireKioskToken(request({ authorization: "Bearer short" }), res, () => assert.fail("must not pass"));
    assert.equal(res.statusCode, 503);
  });
});

test("guard refuses a malformed token at request time too (no start-up check on Vercel)", () => {
  withEnv({ INTEGRATION_API_TOKEN: `${GOOD}\n` }, () => {
    const res = response();
    requireKioskToken(request({ authorization: `Bearer ${GOOD}` }), res, () => assert.fail("must not pass"));
    assert.equal(res.statusCode, 503);
    assert.match(res.body.error, /INTEGRATION_API_TOKEN/);
  });
});

test("the legacy token still works end to end when it is well formed", () => {
  withEnv({ KIOSK_API_TOKEN: OLD }, () => {
    let passed = 0;
    requireKioskToken(request({ authorization: `Bearer ${OLD}` }), response(), () => { passed += 1; });
    assert.equal(passed, 1);
  });
});

const QUEUE = "q".repeat(40);

test("QUEUE_INTEGRATION_API_TOKEN comes first, so one Vercel project can hold both apps' secrets", () => {
  assert.deepEqual(
    integrationToken({ QUEUE_INTEGRATION_API_TOKEN: QUEUE, INTEGRATION_API_TOKEN: GOOD, KIOSK_API_TOKEN: OLD }),
    { name: "QUEUE_INTEGRATION_API_TOKEN", value: QUEUE }
  );
  assert.throws(() => assertIntegrationToken({ QUEUE_INTEGRATION_API_TOKEN: "short" }), /^Error: QUEUE_INTEGRATION_API_TOKEN must be at least 32/);
  withEnv({ QUEUE_INTEGRATION_API_TOKEN: QUEUE, INTEGRATION_API_TOKEN: GOOD }, () => {
    let passed = 0;
    requireKioskToken(request({ authorization: `Bearer ${QUEUE}` }), response(), () => { passed += 1; });
    assert.equal(passed, 1);
    const res = response();
    requireKioskToken(request({ authorization: `Bearer ${GOOD}` }), res, () => assert.fail("the ERP's secret must not open the queue"));
    assert.equal(res.statusCode, 401);
  });
});

test("the queue refuses an inbound secret equal to ERP_API_TOKEN (one secret would open both apps)", () => {
  assert.throws(() => assertIntegrationToken({ INTEGRATION_API_TOKEN: GOOD, ERP_API_TOKEN: GOOD }), /must differ from ERP_API_TOKEN/);
  assert.doesNotThrow(() => assertIntegrationToken({ QUEUE_INTEGRATION_API_TOKEN: QUEUE, INTEGRATION_API_TOKEN: GOOD, ERP_API_TOKEN: GOOD }));
  withEnv({ INTEGRATION_API_TOKEN: GOOD, ERP_API_TOKEN: GOOD }, () => {
    const res = response();
    requireKioskToken(request({ authorization: `Bearer ${GOOD}` }), res, () => assert.fail("must not pass"));
    assert.equal(res.statusCode, 503);
    assert.match(res.body.error, /ERP_API_TOKEN/);
  });
});
