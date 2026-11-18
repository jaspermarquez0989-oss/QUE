import assert from "node:assert/strict";
import test from "node:test";
import {
  ErpInventoryError,
  findErpMedicineMatch,
  findErpMedicineMatches
} from "../services/erpInventory.js";

const environmentKeys = [
  "ERP_API_BASE_URL",
  "ERP_MEDICINE_SEARCH_PATH",
  "ERP_MEDICINE_ITEMS_PATH",
  "ERP_MEDICINE_NAME_PATH",
  "ERP_MEDICINE_ALIAS_PATHS",
  "ERP_MEDICINE_ACTIVE_PATH",
  "ERP_MEDICINE_ACTIVE_VALUE",
  "ERP_API_TIMEOUT_MS",
  "ERP_API_TOKEN",
  "ERP_API_TOKEN_HEADER",
  "ERP_API_TOKEN_PREFIX"
];

const withErpConfig = async (overrides, action) => {
  const originalEnvironment = Object.fromEntries(
    environmentKeys.map((key) => [key, process.env[key]])
  );
  const originalFetch = globalThis.fetch;
  for (const key of environmentKeys) delete process.env[key];
  Object.assign(process.env, {
    ERP_API_BASE_URL: "https://erp.example.test",
    ERP_MEDICINE_SEARCH_PATH: "/api/inventory/search?q={query}",
    ERP_MEDICINE_ITEMS_PATH: "data.items",
    ERP_MEDICINE_NAME_PATH: "product.name",
    ERP_MEDICINE_ALIAS_PATHS: "product.genericName,product.brandNames",
    ERP_MEDICINE_ACTIVE_PATH: "active",
    ERP_MEDICINE_ACTIVE_VALUE: "true",
    ERP_API_TOKEN: "test-token",
    ERP_API_TOKEN_HEADER: "X-API-Key",
    ERP_API_TOKEN_PREFIX: "",
    ...overrides
  });

  try {
    await action();
  } finally {
    for (const key of environmentKeys) {
      if (originalEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnvironment[key];
    }
    globalThis.fetch = originalFetch;
  }
};

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body
});

test("matches ERP names and aliases exactly, case-insensitively", async () => {
  await withErpConfig({}, async () => {
    globalThis.fetch = async (url, options) => {
      assert.equal(new URL(url).searchParams.get("q"), "PARACETAMOL");
      assert.equal(options.headers["X-API-Key"], "test-token");
      return jsonResponse({
        data: {
          items: [{
            product: {
              name: "Acetaminophen 500 mg",
              genericName: "Paracetamol",
              brandNames: ["Sample Brand"]
            },
            active: true
          }]
        }
      });
    };

    assert.deepEqual(await findErpMedicineMatch(" PARACETAMOL "), {
      name: "Acetaminophen 500 mg"
    });
  });
});

test("uses Pharma Vault's native endpoint and response format by default", async () => {
  await withErpConfig({}, async () => {
    delete process.env.ERP_MEDICINE_SEARCH_PATH;
    delete process.env.ERP_MEDICINE_ITEMS_PATH;
    delete process.env.ERP_MEDICINE_NAME_PATH;
    delete process.env.ERP_MEDICINE_ALIAS_PATHS;
    delete process.env.ERP_MEDICINE_ACTIVE_PATH;
    delete process.env.ERP_MEDICINE_ACTIVE_VALUE;

    globalThis.fetch = async (url) => {
      const requestUrl = new URL(url);
      assert.equal(requestUrl.pathname, "/api/v1/integrations/medicines");
      assert.equal(requestUrl.searchParams.get("q"), "paracetamol");
      assert.equal(requestUrl.searchParams.get("limit"), "50");
      return jsonResponse({
        data: [{
          sku: "SKU-1",
          name: "Biogesic 500 mg",
          genericName: "Paracetamol",
          brandNames: ["Biogesic"],
          status: "ACTIVE"
        }]
      });
    };

    assert.deepEqual(await findErpMedicineMatch("paracetamol"), {
      name: "Biogesic 500 mg"
    });
  });
});

test("does not match inactive or partial ERP item names", async () => {
  await withErpConfig({}, async () => {
    globalThis.fetch = async () => jsonResponse({
      data: {
        items: [{
          product: { name: "Acetaminophen 500 mg" },
          active: false
        }]
      }
    });

    assert.equal(await findErpMedicineMatch("Acetaminophen"), null);
    assert.equal(await findErpMedicineMatch("Acetaminophen 500 mg extra"), null);
  });
});

test("requires integration configuration and rejects an unmapped response", async () => {
  await withErpConfig({ ERP_API_BASE_URL: "" }, async () => {
    await assert.rejects(
      findErpMedicineMatch("medicine"),
      (error) => error instanceof ErpInventoryError && /not configured/.test(error.message)
    );
  });

  await withErpConfig({ ERP_MEDICINE_ITEMS_PATH: "missing.items" }, async () => {
    globalThis.fetch = async () => jsonResponse({ data: { items: [] } });
    await assert.rejects(
      findErpMedicineMatch("medicine"),
      (error) => error instanceof ErpInventoryError && /did not contain an array/.test(error.message)
    );
  });
});

test("requires configured availability fields to exist in ERP records", async () => {
  await withErpConfig({}, async () => {
    globalThis.fetch = async () => jsonResponse({
      data: {
        items: [{ product: { name: "Aspirin" } }]
      }
    });
    await assert.rejects(
      findErpMedicineMatch("Aspirin"),
      (error) => error instanceof ErpInventoryError &&
        /missing an availability field/.test(error.message)
    );
  });
});

test("deduplicates equivalent names for dashboard checks", async () => {
  await withErpConfig({}, async () => {
    let requestCount = 0;
    globalThis.fetch = async () => {
      requestCount += 1;
      return jsonResponse({ data: { items: [] } });
    };

    const matches = await findErpMedicineMatches([" Aspirin ", "aspirin", ""]);
    assert.equal(requestCount, 1);
    assert.equal(matches.get("aspirin"), null);
  });
});

test("does not include query or credentials in API failure messages", async () => {
  await withErpConfig({}, async () => {
    globalThis.fetch = async () => jsonResponse({}, 503);
    await assert.rejects(
      findErpMedicineMatch("private medicine"),
      (error) => {
        assert.ok(error instanceof ErpInventoryError);
        assert.ok(!error.message.includes("private medicine"));
        assert.ok(!error.message.includes("test-token"));
        return true;
      }
    );
  });
});
