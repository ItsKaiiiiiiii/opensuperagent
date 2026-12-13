#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, discoverConfigPath, defaultConfigDir } from "./config.js";
import { BackendSelectionError } from "./execution/backend/index.js";
import { DataPaths } from "./paths.js";
import { Store } from "./storage/index.js";
import { SettingsStore } from "./settings/store.js";
import { InstanceLock } from "./instance-lock.js";
import { importDefinitionFile, importSkillDir } from "./catalog/index.js";
import { ensureDataDirs, App } from "./app.js";
import { ApiServer } from "./api/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const VERSION = (
  JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }
).version;

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);

  switch (cmd) {
    case "--version":
    case "-v":
      console.log(`opensuperagent ${VERSION}`);
      break;
    case "--help":
    case "-h":
      printHelp();
      break;
    case "init":
      await cmdInit(args);
      break;
    case "passwd":
      await cmdPasswd(args);
      break;
    case "serve":
      await cmdServe(args);
      break;
    case "def":
      await cmdDef(args);
      break;
    case "skill":
      await cmdSkill(args);
      break;
    case "help":
    case undefined:
      printHelp();
      break;
    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      process.exit(1);
  }
}

function printHelp(): void {
  console.log(`opensuperagent <command>

Commands:
  init [--config path]     Create data dirs and migrate schema
  passwd [--config path]   Reset the owner account password
  serve [--config path]    Start main process (API + loops)
  def import <file.json>   Import a worker definition
  def export <id>          Print definition JSON
  skill import <dir>       Import a skill directory (SKILL.md)
  skill list               List skills

Options:
  -h, --help               Show this help
  -v, --version            Show version
`);
}

function configPathFromArgs(args: string[]): string | undefined {
  const i = args.indexOf("--config");
  if (i < 0) return undefined;
  const path = args[i + 1];
  if (!path || path.startsWith("-")) {
    throw new Error("--config requires a file path");
  }
  return path;
}

async function cmdInit(args: string[]): Promise<void> {
  const configPath =
    discoverConfigPath(configPathFromArgs(args)) ?? join(defaultConfigDir(), "config.yaml");
  if (!existsSync(configPath)) {
    mkdirSync(dirname(configPath), { recursive: true });
    copyFileSync(join(ROOT, "config.example.yaml"), configPath);
    console.log(`Wrote ${configPath}`);
  }

  const config = loadConfig(configPath);
  ensureDataDirs(config.instance.data_root);
  const paths = new DataPaths(config.instance.data_root);
  const store = Store.open(paths.stateDb);

  console.log(`Data root: ${paths.root}`);
  console.log(
    "Start `opensuperagent serve` and open the console to complete the first-run wizard.",
  );
  store.close();
  console.log("Init complete.");
}

async function cmdPasswd(args: string[]): Promise<void> {
  const config = loadConfig(configPathFromArgs(args));
  const settings = new SettingsStore(
    new DataPaths(config.instance.data_root).root,
    null,
  );
  if (!settings.owner) throw new Error("No owner account yet");
  // The running server holds settings in memory and would overwrite an
  // offline reset on its next write, so refuse while the instance is up.
  const probeLock = new InstanceLock(new DataPaths(config.instance.data_root).instanceLock);
  let running = false;
  try {
    probeLock.acquire();
    probeLock.release();
  } catch {
    running = true;
  }
  if (running)
    throw new Error("Stop the running opensuperagent serve process first");
  const password = args[0] ?? (await promptPassword());
  settings.resetPassword(password);
  console.log(`Password reset for ${settings.owner.username}; all sessions revoked.`);
}

function promptPassword(): Promise<string> {
  return new Promise((resolvePromise) => {
    process.stdout.write("New password (min 8 chars): ");
    const chunks: Buffer[] = [];
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      chunks.push(Buffer.from(chunk));
      if (String(chunk).includes("\n")) {
        process.stdin.pause();
        resolvePromise(Buffer.concat(chunks).toString("utf8").trim());
      }
    });
  });
}

async function cmdServe(args: string[]): Promise<void> {
  const config = loadConfig(configPathFromArgs(args));
  const app = new App(config);
  const api = new ApiServer(app);

  const shutdown = async () => {
    console.log("\nShutting down…");
    await api.stop();
    await app.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await app.start();
  await api.start();
}

async function cmdDef(args: string[]): Promise<void> {
  const [sub, fileOrId] = args;
  const config = loadConfig(configPathFromArgs(args));
  const store = Store.open(new DataPaths(config.instance.data_root).stateDb);

  if (sub === "import") {
    if (!fileOrId) throw new Error("def import <file.json>");
    const spec = importDefinitionFile(store, resolve(fileOrId));
    console.log(`Imported definition ${spec.id}`);
  } else if (sub === "export") {
    if (!fileOrId) throw new Error("def export <id>");
    const spec = store.catalog.getDefinition(fileOrId);
    if (!spec) throw new Error(`Unknown definition: ${fileOrId}`);
    console.log(JSON.stringify(spec, null, 2));
  } else {
    throw new Error("def import|export");
  }
  store.close();
}

async function cmdSkill(args: string[]): Promise<void> {
  const [sub, dir] = args;
  const config = loadConfig(configPathFromArgs(args));
  const store = Store.open(new DataPaths(config.instance.data_root).stateDb);

  if (sub === "import") {
    if (!dir) throw new Error("skill import <dir>");
    const name = importSkillDir(store, resolve(dir));
    console.log(`Imported skill ${name}`);
  } else if (sub === "list") {
    for (const s of store.catalog.listSkills()) {
      console.log(`${s.name}\t${s.description}`);
    }
  } else {
    throw new Error("skill import|list");
  }
  store.close();
}

main().catch((err) => {
  if (err instanceof BackendSelectionError) {
    console.error(err.message);
    process.exit(1);
  }
  console.error(err);
  process.exit(1);
});
