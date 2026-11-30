import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("uses PostgreSQL when configured with a database URL", () => {
  const dbModuleUrl = new URL("../models/db.js", import.meta.url).href;
  const script = `import { sequelize } from ${JSON.stringify(dbModuleUrl)}; console.log(sequelize.getDialect()); await sequelize.close();`;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DB_DIALECT: "postgres",
        DATABASE_URL: "postgres://test:test@localhost:5432/que"
      }
    }
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "postgres");
});
