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

async function main(): Promise<void> {
  const repoRoot = path.resolve(import.meta.dirname, "../..");
  loadDotEnv(repoRoot);

  const subcommand = process.argv[2] ?? "run";
  const runtimeDir = resolveRuntimeDir();
  const soulPath = existsSync(path.join(repoRoot, "SOUL.md"))
    ? path.join(repoRoot, "SOUL.md")
    : path.resolve(process.cwd(), "SOUL.md");
  const paths = await discoverCyberpunkPaths({ fallbackRuntimeDir: runtimeDir });

  if (subcommand === "mcp") {
    const bridge = new CetIpcBridge({ ipcDir: paths.ipcDir, offlineSimulate: true });
    const mcp = new CyberpunkGameMcpServer(bridge);
    const rl = readline.createInterface({ input: process.stdin, terminal: false });
    rl.on("line", async (line) => {
      if (!line.trim()) return;
      const req = JSON.parse(line) as JsonRpcRequest;
      const res = await mcp.handleRequest(req);
      if (res) {
        process.stdout.write(JSON.stringify(res) + "\n");
      }
    });
    return;
  }

  if (subcommand === "doctor") {
    const systemProxy = await probeSystemProxy();
    const bridge = new CetIpcBridge({ ipcDir: paths.ipcDir, offlineSimulate: true });
    const agent = new PiGameAgent({
      runtimeDir,
      bridge,
      decisionRouter: new OpenAiDecisionRouter(),
      openAiApiKey: process.env.OPENAI_API_KEY
    });
    const tools = await agent.start();
    agent.dispose();

    const report = {
      version: "0.1.0",
      platform: process.platform,
      soulFound: existsSync(soulPath),
      openAiKeyConfigured: Boolean(process.env.OPENAI_API_KEY),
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
    ipcDir: paths.ipcDir,
    openAiApiKey: process.env.OPENAI_API_KEY,
    liveModel: process.env.CAPRICORN_LIVE_MODEL ?? "gpt-live-1.1",
    decisionModel: process.env.CAPRICORN_DECISION_MODEL ?? "gpt-6-luna",
    agentModel: process.env.CAPRICORN_AGENT_MODEL ?? "gpt-5.4",
    enableNativeAudio: subcommand === "run" && !process.argv.includes("--text-only"),
    offlineSimulateIpc: !paths.gameDir
  });

  await orchestrator.start();
  process.stderr.write(
    `[Capricorn-EX] Host ready | IPC: ${paths.ipcDir} | Proxy: ${orchestrator.proxyController.summaryBadge}\n`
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
