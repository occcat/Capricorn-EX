import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { HttpsProxyAgent } from "https-proxy-agent";
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import type { ProxyMode } from "../schema/contracts.js";

const execFileAsync = promisify(execFile);

export interface ResolvedProxyConfig {
  mode: ProxyMode;
  proxyUrl: string | undefined;
  noProxy: string[];
  source: "direct" | "windows-registry" | "macos-scutil" | "environment" | "custom" | "system-none";
}

export interface SystemProxyProbeDeps {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  runCommand?: (file: string, args: string[]) => Promise<string>;
}

export function normalizeHttpProxyUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || /[\s\\?#]/.test(trimmed)) return undefined;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.pathname !== "/" || parsed.port === "0") return undefined;
    // URL accepts malformed escapes that the HTTP and WebSocket agents decode later.
    decodeURIComponent(parsed.username);
    decodeURIComponent(parsed.password);
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return undefined;
  }
}

export function parseWindowsInternetSettings(output: string): { proxyUrl?: string; noProxy: string[] } {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const enableLine = lines.find((line) => /^ProxyEnable\s+REG_DWORD/i.test(line));
  const enabled = enableLine ? /0x0*1\b|\b1$/.test(enableLine) : false;
  if (!enabled) return { noProxy: [] };

  const serverLine = lines.find((line) => /^ProxyServer\s+REG_SZ/i.test(line));
  const rawServer = serverLine?.replace(/^ProxyServer\s+REG_SZ\s+/i, "").trim() ?? "";
  if (!rawServer) return { noProxy: [] };

  const overrideLine = lines.find((line) => /^ProxyOverride\s+REG_SZ/i.test(line));
  const rawOverride = overrideLine?.replace(/^ProxyOverride\s+REG_SZ\s+/i, "").trim() ?? "";
  const noProxy = rawOverride
    .split(";")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.toLowerCase() !== "<local>");

  if (!rawServer.includes("=")) {
    return { proxyUrl: normalizeHttpProxyUrl(rawServer), noProxy };
  }

  const pairs = rawServer.split(";").map((part) => part.trim()).filter(Boolean);
  const byScheme = new Map<string, string>();
  for (const pair of pairs) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) continue;
    byScheme.set(pair.slice(0, eqIndex).trim().toLowerCase(), pair.slice(eqIndex + 1).trim());
  }
  const picked = byScheme.get("https") ?? byScheme.get("http");
  return { proxyUrl: normalizeHttpProxyUrl(picked), noProxy };
}

export function parseMacScutilProxy(output: string): { proxyUrl?: string; noProxy: string[] } {
  const field = (name: string): string | undefined => {
    const match = output.match(new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, "m"));
    return match?.[1]?.trim();
  };

  const httpsEnabled = field("HTTPSEnable") === "1";
  const httpEnabled = field("HTTPEnable") === "1";
  const host = httpsEnabled ? field("HTTPSProxy") : httpEnabled ? field("HTTPProxy") : undefined;
  const port = httpsEnabled ? field("HTTPSPort") : httpEnabled ? field("HTTPPort") : undefined;

  const exceptionsMatch = output.match(/ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/m);
  const noProxy = (exceptionsMatch?.[1] ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\d+\s*:\s*/, "").trim())
    .filter(Boolean);

  if (!host || !port) return { noProxy };
  return { proxyUrl: normalizeHttpProxyUrl(`http://${host}:${port}`), noProxy };
}

export function parseEnvironmentProxy(env: Record<string, string | undefined>): { proxyUrl?: string; noProxy: string[] } {
  const raw =
    env.HTTPS_PROXY ??
    env.https_proxy ??
    env.ALL_PROXY ??
    env.all_proxy ??
    env.HTTP_PROXY ??
    env.http_proxy;
  const noProxy = (env.NO_PROXY ?? env.no_proxy ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return { proxyUrl: normalizeHttpProxyUrl(raw), noProxy };
}

export function shouldBypassHost(hostname: string, noProxy: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
  for (const rawRule of noProxy) {
    const rule = rawRule.trim().toLowerCase().replace(/^\*/, "");
    if (!rule) continue;
    if (rule === "*" || host === rule) return true;
    if (rule.endsWith(".*") && host.startsWith(rule.slice(0, -1))) return true;
    if (rule.startsWith(".") && host.endsWith(rule)) return true;
    if (!rule.startsWith(".") && host.endsWith(`.${rule}`)) return true;
  }
  return false;
}

export async function probeSystemProxy(deps: SystemProxyProbeDeps = {}): Promise<ResolvedProxyConfig> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const runCommand = deps.runCommand ?? defaultRunCommand;

  if (platform === "win32") {
    try {
      const regOut = await runCommand("reg.exe", [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"
      ]);
      const parsed = parseWindowsInternetSettings(regOut);
      if (parsed.proxyUrl) {
        return { mode: "system", proxyUrl: parsed.proxyUrl, noProxy: parsed.noProxy, source: "windows-registry" };
      }
    } catch {
      // Fall back to process environment variables when registry query is unavailable.
    }
  }

  if (platform === "darwin") {
    try {
      const scutilOut = await runCommand("scutil", ["--proxy"]);
      const parsed = parseMacScutilProxy(scutilOut);
      if (parsed.proxyUrl) {
        return { mode: "system", proxyUrl: parsed.proxyUrl, noProxy: parsed.noProxy, source: "macos-scutil" };
      }
    } catch {
      // Fall back to process environment variables when scutil is unavailable.
    }
  }

  const envParsed = parseEnvironmentProxy(env);
  if (envParsed.proxyUrl) {
    return { mode: "system", proxyUrl: envParsed.proxyUrl, noProxy: envParsed.noProxy, source: "environment" };
  }

  return { mode: "system", proxyUrl: undefined, noProxy: [], source: "system-none" };
}

export class ProxyController {
  private current: ResolvedProxyConfig = {
    mode: "direct",
    proxyUrl: undefined,
    noProxy: [],
    source: "direct"
  };
  private dispatcher: Dispatcher | undefined;
  private wsAgent: HttpsProxyAgent<string> | undefined;
  private readonly probeDeps: SystemProxyProbeDeps;

  constructor(probeDeps: SystemProxyProbeDeps = {}) {
    this.probeDeps = probeDeps;
  }

  get snapshot(): ResolvedProxyConfig {
    return this.current;
  }

  get summaryBadge(): string {
    // This value also appears in the game overlay, IPC snapshots and CLI logs.
    if (this.current.mode === "system" && !this.current.proxyUrl) return "SYSTEM (DIRECT)";
    return this.current.mode.toUpperCase();
  }

  async configure(mode: ProxyMode, customProxyUrl: string = ""): Promise<{
    changed: boolean;
    rejected: boolean;
    resolved: ResolvedProxyConfig;
  }> {
    const next = await this.resolveConfig(mode, customProxyUrl);
    if (next.mode === "custom" && !next.proxyUrl) {
      return { changed: false, rejected: true, resolved: this.current };
    }
    const changed =
      next.mode !== this.current.mode ||
      next.proxyUrl !== this.current.proxyUrl ||
      next.source !== this.current.source;

    if (!changed) return { changed: false, rejected: false, resolved: this.current };

    const dispatcher = next.proxyUrl ? new ProxyAgent(next.proxyUrl) : undefined;
    const wsAgent = next.proxyUrl ? new HttpsProxyAgent(next.proxyUrl) : undefined;
    const previousDispatcher = this.dispatcher;
    this.current = next;
    this.dispatcher = dispatcher;
    this.wsAgent = wsAgent;
    if (previousDispatcher) {
      void previousDispatcher.close().catch(() => undefined);
    }
    return { changed: true, rejected: false, resolved: this.current };
  }

  wsAgentFor(targetUrl: string): HttpsProxyAgent<string> | undefined {
    if (!this.current.proxyUrl || !this.wsAgent) return undefined;
    const hostname = new URL(targetUrl).hostname;
    if (shouldBypassHost(hostname, this.current.noProxy)) return undefined;
    return this.wsAgent;
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const hostname = new URL(url).hostname;
    const useProxy = Boolean(this.current.proxyUrl && this.dispatcher && !shouldBypassHost(hostname, this.current.noProxy));
    if (!useProxy) {
      return globalThis.fetch(url, init);
    }
    const response = await undiciFetch(url, {
      method: init.method,
      headers: init.headers as Record<string, string> | undefined,
      body: init.body as string | undefined,
      signal: init.signal ?? undefined,
      dispatcher: this.dispatcher
    });
    return response as unknown as Response;
  }

  async close(): Promise<void> {
    if (!this.dispatcher) return;
    const active = this.dispatcher;
    this.dispatcher = undefined;
    this.wsAgent = undefined;
    await active.close().catch(() => undefined);
  }

  private async resolveConfig(mode: ProxyMode, customProxyUrl: string): Promise<ResolvedProxyConfig> {
    if (mode === "direct") {
      return { mode: "direct", proxyUrl: undefined, noProxy: [], source: "direct" };
    }
    if (mode === "custom") {
      const normalized = normalizeHttpProxyUrl(customProxyUrl);
      return { mode: "custom", proxyUrl: normalized, noProxy: [], source: "custom" };
    }
    return probeSystemProxy(this.probeDeps);
  }
}

async function defaultRunCommand(file: string, args: string[]): Promise<string> {
  const output = await execFileAsync(file, args, { timeout: 2500, windowsHide: true });
  return output.stdout;
}
