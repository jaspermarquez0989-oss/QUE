// Setup and field-mapping guide:yfyffuo ../docs/erp-inventory-integration.md
export class ErpInventoryError extends Error {
  constructor(message) {
    super(message);
    this.name = "ErpInventoryError";
  }
}

export const normalizeMedicineName = (value) =>
  String(value || "").trim().replace(/\s+/g, " ").toLowerCase();

const readPath = (value, path) => {
  if (!path) return value;
  return path.split(".").filter(Boolean).reduce(
    (current, segment) => current == null ? undefined : current[segment],
    value
  );
};

const getConfig = () => {
  const baseUrlText = String(process.env.ERP_API_BASE_URL || "").trim();
  const searchPath = String(
    process.env.ERP_MEDICINE_SEARCH_PATH ||
      "/api/v1/integrations/medicines?q={query}&limit=50"
  ).trim();
  if (!baseUrlText || !searchPath.includes("{query}")) {
    throw new ErpInventoryError(
      "ERP inventory is not configured. Set ERP_API_BASE_URL and a search path containing {query}."
    );
  }

  let baseUrl;
  try {
    baseUrl = new URL(baseUrlText);
  } catch {
    throw new ErpInventoryError("ERP_API_BASE_URL must be a valid HTTP or HTTPS URL.");
  }
  if (
    !["http:", "https:"].includes(baseUrl.protocol) ||
    baseUrl.username ||
    baseUrl.password
  ) {
    throw new ErpInventoryError(
      "ERP_API_BASE_URL must use HTTP or HTTPS and must not contain credentials."
    );
  }

  const timeoutMs = Number(process.env.ERP_API_TIMEOUT_MS || 5000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30000) {
    throw new ErpInventoryError("ERP_API_TIMEOUT_MS must be between 250 and 30000.");
  }

  const token = String(process.env.ERP_API_TOKEN || "");
  const tokenHeader = String(process.env.ERP_API_TOKEN_HEADER || "Authorization").trim();
  const tokenPrefix = String(
    process.env.ERP_API_TOKEN_PREFIX === undefined
      ? "Bearer "
      : process.env.ERP_API_TOKEN_PREFIX
  );
  if (
    token &&
    (!/^[A-Za-z0-9-]+$/.test(tokenHeader) || /[\r\n]/.test(tokenPrefix))
  ) {
    throw new ErpInventoryError("ERP API authentication header configuration is invalid.");
  }

  return {
    baseUrl,
    searchPath,
    itemsPath: String(
      process.env.ERP_MEDICINE_ITEMS_PATH === undefined
        ? "data"
        : process.env.ERP_MEDICINE_ITEMS_PATH
    ).trim(),
    namePath: String(process.env.ERP_MEDICINE_NAME_PATH || "name").trim(),
    aliasPaths: String(
      process.env.ERP_MEDICINE_ALIAS_PATHS || "genericName,brandNames"
    )
      .split(",")
      .map((path) => path.trim())
      .filter(Boolean),
    activePath: String(
      process.env.ERP_MEDICINE_ACTIVE_PATH === undefined
        ? "status"
        : process.env.ERP_MEDICINE_ACTIVE_PATH
    ).trim(),
    activeValue: String(process.env.ERP_MEDICINE_ACTIVE_VALUE || "ACTIVE")
      .trim()
      .toLowerCase(),
    timeoutMs,
    token,
    tokenHeader,
    tokenPrefix
  };
};

const fetchInventoryItems = async (medicineName, config) => {
  let url;
  try {
    url = new URL(
      config.searchPath.replaceAll("{query}", encodeURIComponent(medicineName)),
      config.baseUrl
    );
  } catch {
    throw new ErpInventoryError("ERP_MEDICINE_SEARCH_PATH is not a valid relative URL path.");
  }
  if (url.origin !== config.baseUrl.origin) {
    throw new ErpInventoryError("ERP_MEDICINE_SEARCH_PATH must use ERP_API_BASE_URL.");
  }
  const headers = { Accept: "application/json" };
  if (config.token) {
    headers[config.tokenHeader] = `${config.tokenPrefix}${config.token}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs);
  let payload;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers,
      redirect: "error",
      signal: controller.signal
    });
    if (!response.ok) {
      throw new ErpInventoryError(`ERP inventory returned HTTP ${response.status}.`);
    }
    try {
      payload = await response.json();
    } catch (error) {
      if (error?.name === "AbortError") {
        throw new ErpInventoryError("ERP inventory could not be reached or timed out.");
      }
      throw new ErpInventoryError("ERP inventory returned invalid JSON.");
    }
  } catch (error) {
    if (error instanceof ErpInventoryError) throw error;
    throw new ErpInventoryError("ERP inventory could not be reached or timed out.");
  } finally {
    clearTimeout(timeout);
  }

  const items = readPath(payload, config.itemsPath);
  if (!Array.isArray(items)) {
    throw new ErpInventoryError(
      "ERP inventory response did not contain an array at ERP_MEDICINE_ITEMS_PATH."
    );
  }
  return items;
};

const valuesForPath = (record, path) => {
  const value = readPath(record, path);
  if (Array.isArray(value)) return value.filter((item) => typeof item === "string");
  return typeof value === "string" ? [value] : [];
};

export const findErpMedicineMatch = async (enteredName) => {
  const normalizedName = normalizeMedicineName(enteredName);
  if (!normalizedName) return null;

  const config = getConfig();
  const items = await fetchInventoryItems(String(enteredName).trim(), config);
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ErpInventoryError("ERP inventory response contains an invalid item.");
    }

    if (config.activePath) {
      const activeValue = readPath(item, config.activePath);
      if (activeValue == null) {
        throw new ErpInventoryError(
          "ERP inventory response is missing an availability field at ERP_MEDICINE_ACTIVE_PATH."
        );
      }
      if (String(activeValue).trim().toLowerCase() !== config.activeValue) {
        continue;
      }
    }

    const name = readPath(item, config.namePath);
    if (typeof name !== "string" || !name.trim()) {
      throw new ErpInventoryError(
        "ERP inventory response is missing a medicine name at ERP_MEDICINE_NAME_PATH."
      );
    }

    const candidateNames = [
      name,
      ...config.aliasPaths.flatMap((path) => valuesForPath(item, path))
    ];
    if (candidateNames.some((candidate) =>
      normalizeMedicineName(candidate) === normalizedName
    )) {
      return { name: name.trim() };
    }
  }
  return null;
};

export const findErpMedicineMatches = async (medicineNames) => {
  const uniqueNames = new Map();
  for (const medicineName of medicineNames) {
    const normalizedName = normalizeMedicineName(medicineName);
    if (normalizedName && !uniqueNames.has(normalizedName)) {
      uniqueNames.set(normalizedName, String(medicineName).trim());
    }
  }

  const matches = await Promise.all(
    [...uniqueNames.entries()].map(async ([normalizedName, medicineName]) => [
      normalizedName,
      await findErpMedicineMatch(medicineName)
    ])
  );
  return new Map(matches);
};
