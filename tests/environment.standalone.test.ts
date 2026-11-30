import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("the shared preload starts with fixture credentials, disabled outbound actions and isolated files", () => {
  const input = {
    ...process.env,
    SESSION_SECRET: "synthetic-host-secret", MODEL_CALLS_ENABLED: "true",
    COLLECT_ENABLED: "true", INDEXNOW_SUBMIT_ENABLED: "true", FEISHU_INTERNAL_ENABLED: "true",
    LLM_API_KEY: "synthetic-model-key", AGENT_WEBHOOK_URL: "https://example.invalid",
    DB_BACKUP_STORE_SECRET_KEY: "synthetic-store-key", https_proxy: "http://proxy.invalid",
    AGIDawn_DATA_DIR: "/unused-deployment-data", CURL_CFFI_PYTHON: "/test/python",
    NODE_ENV: "production", API_HOST: "0.0.0.0", API_PORT: "not-a-test-port",
  };
  const script = `
    import assert from "node:assert/strict";
    import { config, credential, isProduction } from "@agidawn/backend/config";
    assert.equal(isProduction, false);
    assert.equal(process.env.API_HOST, undefined);
    assert.equal(config.apiPort, 3001);
    assert.equal(credential("auth", "SESSION_SECRET"), "test-session-secret-0123456789");
    for (const name of ["MODEL_CALLS_ENABLED", "COLLECT_ENABLED", "INDEXNOW_SUBMIT_ENABLED", "FEISHU_INTERNAL_ENABLED"])
      assert.equal(process.env[name], "false");
    for (const name of ["LLM_API_KEY", "AGENT_WEBHOOK_URL", "DB_BACKUP_STORE_SECRET_KEY", "https_proxy"])
      assert.equal(process.env[name], undefined);
    assert.notEqual(config.dataDir, "/unused-deployment-data");
    assert.match(config.databaseUrl, /127\\.0\\.0\\.1:1\\/standalone_test$/);
    assert.equal(config.curlPython, "/test/python");
  `;
  execFileSync(process.execPath, ["--import", new URL("./standalone.ts", import.meta.url).href, "--input-type=module", "-e", script], { env: input });
});
