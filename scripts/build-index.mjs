#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CATEGORIES = ["storage"];
const REPO_RAW_BASE = "https://raw.githubusercontent.com/waittide/xvfs-source/main";

function evaluateDriverManifest(code, relPath) {
  const transformed = code
    .replace(/^\uFEFF/, "")
    .replace(/\bexport\s+default\s+/g, "globalThis.__DRIVER_EXPORT__ = ");

  const sandbox = {
    __DRIVER_EXPORT__: null,
    defineDriver: (def) => def,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Math,
    Date,
    RegExp,
    JSON,
    Map,
    Set,
    Promise,
    Error,
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(transformed, sandbox, {
    filename: relPath,
    timeout: 1500,
  });

  const def = sandbox.__DRIVER_EXPORT__;
  if (!def || typeof def !== "object") {
    throw new Error(`${relPath}: missing export default defineDriver({ ... })`);
  }
  return def;
}

const plugins = [];

for (const category of CATEGORIES) {
  const dir = join(ROOT, category);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".js") || f.endsWith(".mjs"))
    .sort((a, b) => a.localeCompare(b));

  for (const file of files) {
    const absPath = join(dir, file);
    const relPath = relative(ROOT, absPath).split("\\").join("/");
    const rawBytes = readFileSync(absPath);
    const code = rawBytes.toString("utf8");
    const sha256 = createHash("sha256").update(rawBytes).digest("hex");
    const def = evaluateDriverManifest(code, relPath);

    const entry = {
      id: String(def.id || file.replace(/\.(?:m)?js$/, "")).trim(),
      name: String(def.name || "").trim(),
      version: String(def.version || "1.0.0").trim(),
      group: String(def.group || category).trim(),
      ...(def.description ? { description: String(def.description).trim() } : {}),
      capabilities: def.capabilities || {},
      path: relPath,
      downloadUrl: `${REPO_RAW_BASE}/${relPath}`,
      sha256,
    };

    if (!entry.id || !entry.name) {
      throw new Error(`${relPath}: id and name are required`);
    }

    plugins.push(entry);
  }
}

const indexPayload = {
  name: "XVFS Official Storage Drivers",
  repoUrl: REPO_RAW_BASE,
  plugins,
};

const outPath = join(ROOT, "index.min.json");
writeFileSync(outPath, `${JSON.stringify(indexPayload)}\n`, "utf8");
console.log(`Generated ${relative(ROOT, outPath)} with ${plugins.length} drivers.`);
