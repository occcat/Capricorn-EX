import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const COMMON_WINDOWS_CANDIDATES = [
  "D:\\Games\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077",
  "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Cyberpunk 2077",
  "D:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077",
  "E:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077",
  "C:\\GOG Games\\Cyberpunk 2077",
  "D:\\GOG Games\\Cyberpunk 2077"
];

const STEAM_VDF_PATHS = [
  "C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf",
  "C:\\Program Files\\Steam\\steamapps\\libraryfolders.vdf"
];

export interface DiscoveredGamePath {
  gameDir: string | undefined;
  cetModDir: string;
  ipcDir: string;
  source: "env" | "steam-vdf" | "windows-registry" | "common-path" | "local-fallback";
}

export function parseSteamLibraryFoldersVdf(vdfText: string): string[] {
  const matches = [...vdfText.matchAll(/"path"\s+"([^"]+)"/g)];
  return matches
    .map((m) => (m[1] ?? "").replace(/\\\\/g, "\\").trim())
    .filter(Boolean);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function looksLikeCyberpunkRoot(dir: string): Promise<boolean> {
  return (
    (await pathExists(path.join(dir, "bin", "x64", "Cyberpunk2077.exe"))) ||
    (await pathExists(path.join(dir, "bin", "x64", "plugins")))
  );
}

export async function discoverCyberpunkPaths(options: {
  explicitGameDir?: string;
  fallbackRuntimeDir: string;
}): Promise<DiscoveredGamePath> {
  const explicit = options.explicitGameDir?.trim() || process.env.CAPRICORN_GAME_DIR?.trim();
  if (explicit && (await pathExists(explicit))) {
    const cetModDir = path.join(explicit, "bin", "x64", "plugins", "cyber_engine_tweaks", "mods", "CapricornEX");
    return {
      gameDir: explicit,
      cetModDir,
      ipcDir: path.join(cetModDir, "ipc"),
      source: "env"
    };
  }

  for (const vdfPath of STEAM_VDF_PATHS) {
    if (!(await pathExists(vdfPath))) continue;
    try {
      const text = await readFile(vdfPath, "utf8");
      for (const libRoot of parseSteamLibraryFoldersVdf(text)) {
        const candidate = path.join(libRoot, "steamapps", "common", "Cyberpunk 2077");
        if (await looksLikeCyberpunkRoot(candidate)) {
          const cetModDir = path.join(candidate, "bin", "x64", "plugins", "cyber_engine_tweaks", "mods", "CapricornEX");
          return { gameDir: candidate, cetModDir, ipcDir: path.join(cetModDir, "ipc"), source: "steam-vdf" };
        }
      }
    } catch {
      // Continue probing next source
    }
  }

  if (process.platform === "win32") {
    for (const regKey of [
      "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Steam App 1091500",
      "HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\1423049311"
    ]) {
      try {
        const out = await execFileAsync("reg.exe", ["query", regKey], { timeout: 2000, windowsHide: true });
        const line = out.stdout
          .split(/\r?\n/)
          .find((row) => /(?:InstallLocation|path)\s+REG_SZ/i.test(row));
        const extracted = line?.replace(/^.*?(?:InstallLocation|path)\s+REG_SZ\s+/i, "").trim();
        if (extracted && (await looksLikeCyberpunkRoot(extracted))) {
          const cetModDir = path.join(extracted, "bin", "x64", "plugins", "cyber_engine_tweaks", "mods", "CapricornEX");
          return { gameDir: extracted, cetModDir, ipcDir: path.join(cetModDir, "ipc"), source: "windows-registry" };
        }
      } catch {
        // Ignore missing registry entry
      }
    }
  }

  for (const candidate of COMMON_WINDOWS_CANDIDATES) {
    if (await looksLikeCyberpunkRoot(candidate)) {
      const cetModDir = path.join(candidate, "bin", "x64", "plugins", "cyber_engine_tweaks", "mods", "CapricornEX");
      return { gameDir: candidate, cetModDir, ipcDir: path.join(cetModDir, "ipc"), source: "common-path" };
    }
  }

  const fallbackModDir = path.join(options.fallbackRuntimeDir, "dev-cet-mod");
  return {
    gameDir: undefined,
    cetModDir: fallbackModDir,
    ipcDir: path.join(fallbackModDir, "ipc"),
    source: "local-fallback"
  };
}
