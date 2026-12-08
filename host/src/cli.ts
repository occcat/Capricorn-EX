#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { discoverCyberpunkPaths } from "./discovery/game-path.js";
import { CetIpcBridge } from "./ipc/cet-ipc-bridge.js";
import { CyberpunkGameMcpServer, type JsonRpcRequest } from "./mcp/game-mcp-server.js";
import { CapricornOrchestrator } from "./orchestrator.js";
import { probeSystemProxy } from "./proxy/system-proxy.js";
import { PiGameAgent } from "./agent/pi-game-agent.js";
import { OpenAiDecisionRouter } from "./decisions/openai-decisions.js";

function loadDotEnv(repoRoot: string): void {
  for (const candidate of [path.join(repoRoot, ".env"), path.join(process.cwd(), ".env")]) {
    if (!existsSync(candidate)) continue;
    const lines = readFileSync(candidate, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  }
}

function resolveRuntimeDir(): string {
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, "CapricornEX");
  }
  return path.join(os.homedir(), ".local", "share", "CapricornEX");
}

interface CliFlags {
  ipcDir?: string;
  offlineSimulate?: boolean;
  textOnly: boolean;
}

function parseBooleanFlag(raw: string): boolean | undefined {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
  if (normalized === "false" || normalized === "0" || normalized === "no") return false;
  return undefined;
}

function parseCliFlags(args: readonly string[]): CliFlags {
  let ipcDir: string | undefined;
  let offlineSimulate: boolean | undefined;
  let textOnly = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg) continue;

    if (arg === "--text-only") {
      textOnly = true;
      continue;
    }

    if (arg === "--ipc-dir") {
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        ipcDir = path.resolve(next);
        i += 1;
      }
      continue;
    }

    if (arg.startsWith("--ipc-dir=")) {
      const val = arg.slice("--ipc-dir=".length).trim();
      if (val) {
        ipcDir = path.resolve(val);
      }
      continue;
    }

    if (arg === "--no-offline-simulate") {
      offlineSimulate = false;
      continue;
    }

    if (arg === "--offline-simulate") {
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        const parsed = parseBooleanFlag(next);
        if (parsed !== undefined) {
          offlineSimulate = parsed;
          i += 1;
          continue;
        }
      }
      offlineSimulate = true;
      continue;
    }

    if (arg.startsWith("--offline-simulate=")) {
      const parsed = parseBooleanFlag(arg.slice("--offline-simulate=".length));
      if (parsed !== undefined) {
        offlineSimulate = parsed;
      }
      continue;
    }
  }

  return {
    ...(ipcDir !== undefined ? { ipcDir } : {}),
    ...(offlineSimulate !== undefined ? { offlineSimulate } : {}),
    textOnly
  };
}

async function main(): Promise<void> {
  const repoRoot = path.resolve(import.meta.dirname, "../..");
  loadDotEnv(repoRoot);

  const rawArg2 = process.argv[2];
  const hasExplicitSubcommand = rawArg2 !== undefined && !rawArg2.startsWith("--");
  const subcommand = hasExplicitSubcommand ? rawArg2 : "run";
  const cliFlags = parseCliFlags(hasExplicitSubcommand ? process.argv.slice(3) : process.argv.slice(2));

  const runtimeDir = resolveRuntimeDir();
  const soulPath = existsSync(path.join(repoRoot, "SOUL.md"))
    ? path.join(repoRoot, "SOUL.md")
    : path.resolve(process.cwd(), "SOUL.md");
  const paths = await discoverCyberpunkPaths({ fallbackRuntimeDir: runtimeDir });
  const resolvedIpcDir = cliFlags.ipcDir ?? paths.ipcDir;
  const resolvedOfflineSimulate =
    cliFlags.offlineSimulate ?? (cliFlags.ipcDir !== undefined ? false : !paths.gameDir);
  const resolvedAgentModel = process.env.CAPRICORN_AGENT_MODEL ?? "gpt-6.2-sol";

  if (subcommand === "mcp") {
    const bridge = new CetIpcBridge({
      ipcDir: resolvedIpcDir,
      offlineSimulate: resolvedOfflineSimulate
    });
    const mcp = new CyberpunkGameMcpServer(bridge);
    const rl = readline.createInterface({ input: process.stdin, terminal: false });
    let requestChain: Promise<void> = Promise.resolve();

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      requestChain = requestChain
        .then(async () => {
          let req: JsonRpcRequest;
          try {
            req = JSON.parse(trimmed) as JsonRpcRequest;
          } catch {
            process.stdout.write(
              JSON.stringify({
                jsonrpc: "2.0",
                id: null,
                error: { code: -32700, message: "Invalid JSON-RPC payload" }
              }) + "\n"
            );
            return;
          }
          const res = await mcp.handleRequest(req);
          if (res) {
            process.stdout.write(JSON.stringify(res) + "\n");
          }
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          process.stderr.write(`[Capricorn-EX MCP] Request handling error: ${message}\n`);
        });
    });

    rl.on("close", () => {
      void requestChain.finally(() => {
        void bridge.close();
      });
    });
    return;
  }

  if (subcommand === "doctor") {
    const systemProxy = await probeSystemProxy();
    const bridge = new CetIpcBridge({ ipcDir: resolvedIpcDir, offlineSimulate: true });
    const agent = new PiGameAgent({
      runtimeDir,
      bridge,
      decisionRouter: new OpenAiDecisionRouter(),
      openAiApiKey: process.env.OPENAI_API_KEY,
      openAiModelId: resolvedAgentModel
    });
    const tools = await agent.start();
    agent.dispose();

    const report = {
      version: "0.1.0",
      platform: process.platform,
      soulFound: existsSync(soulPath),
      openAiKeyConfigured: Boolean(process.env.OPENAI_API_KEY),
      agentModel: resolvedAgentModel,
      gameDiscovery: paths,
      defaultProxyMode: "direct",
      detectedSystemProxyWhenEnabled: systemProxy,
      activeGameOnlyTools: tools
    };
    await new Promise<void>((resolve) => {
      process.stdout.write(JSON.stringify(report, null, 2) + "\n", () => resolve());
    });
    process.exit(0);
  }

  const orchestrator = new CapricornOrchestrator({
    soulPath,
    runtimeDir,
    ipcDir: resolvedIpcDir,
    openAiApiKey: process.env.OPENAI_API_KEY,
    liveModel: process.env.CAPRICORN_LIVE_MODEL ?? "gpt-live-1.1",
    decisionModel: process.env.CAPRICORN_DECISION_MODEL ?? "gpt-6-luna",
    agentModel: resolvedAgentModel,
    enableNativeAudio: subcommand === "run" && !cliFlags.textOnly,
    offlineSimulateIpc: resolvedOfflineSimulate
  });

  await orchestrator.start();
  process.stderr.write(
    `[Capricorn-EX] Host ready | IPC: ${resolvedIpcDir} | Proxy: ${orchestrator.proxyController.summaryBadge}\n`
  );

  if (subcommand === "repl") {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.setPrompt("宿主 > ");
    rl.prompt();
    rl.on("line", async (line) => {
      const text = line.trim();
      if (text === "/quit" || text === "/exit") {
        await orchestrator.stop();
        process.exit(0);
      }
      if (text) {
        const res = await orchestrator.handleUserUtterance(text, null);
        if (res) process.stderr.write(`[神经回路结果] ${res}\n`);
      }
      rl.prompt();
    });
  }

  const shutdown = async () => {
    await orchestrator.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
