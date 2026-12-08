#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hostDir = path.join(repoRoot, "host");
const distDir = path.join(repoRoot, "dist");
const stagingDir = path.join(distDir, "staging");

const pkg = JSON.parse(readFileSync(path.join(hostDir, "package.json"), "utf8"));
const version = pkg.version || "0.1.0";

const tscBin = path.join(hostDir, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
if (existsSync(tscBin)) {
  execFileSync(tscBin, ["-p", path.join(hostDir, "tsconfig.build.json")], { stdio: "inherit" });
}

rmSync(stagingDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const modStageRoot = path.join(stagingDir, "cet-mod");
const cetTarget = path.join(modStageRoot, "bin", "x64", "plugins", "cyber_engine_tweaks", "mods", "CapricornEX");
mkdirSync(path.join(cetTarget, "modules"), { recursive: true });
mkdirSync(path.join(cetTarget, "data"), { recursive: true });
mkdirSync(path.join(cetTarget, "ipc"), { recursive: true });

cpSync(path.join(repoRoot, "mod", "init.lua"), path.join(cetTarget, "init.lua"));
cpSync(path.join(repoRoot, "mod", "modules"), path.join(cetTarget, "modules"), { recursive: true });
writeFileSync(path.join(cetTarget, "data", ".gitkeep"), "");
writeFileSync(path.join(cetTarget, "ipc", ".gitkeep"), "");

const hostStageRoot = path.join(stagingDir, "companion-host", "Capricorn-EX-Host");
mkdirSync(path.join(hostStageRoot, "host"), { recursive: true });
mkdirSync(path.join(hostStageRoot, "scripts"), { recursive: true });

cpSync(path.join(repoRoot, "SOUL.md"), path.join(hostStageRoot, "SOUL.md"));
cpSync(path.join(repoRoot, "LICENSE"), path.join(hostStageRoot, "LICENSE"));
cpSync(path.join(repoRoot, ".env.example"), path.join(hostStageRoot, ".env.example"));
if (existsSync(path.join(repoRoot, "README.md"))) {
  cpSync(path.join(repoRoot, "README.md"), path.join(hostStageRoot, "README.md"));
}
if (existsSync(path.join(repoRoot, "skills"))) {
  cpSync(path.join(repoRoot, "skills"), path.join(hostStageRoot, "skills"), { recursive: true });
}
cpSync(path.join(hostDir, "package.json"), path.join(hostStageRoot, "host", "package.json"));
cpSync(path.join(hostDir, "dist"), path.join(hostStageRoot, "host", "dist"), { recursive: true });
cpSync(path.join(repoRoot, "scripts", "start-host.ps1"), path.join(hostStageRoot, "scripts", "start-host.ps1"));
cpSync(path.join(repoRoot, "scripts", "start-host.cmd"), path.join(hostStageRoot, "scripts", "start-host.cmd"));

const cetZip = path.join(distDir, `Capricorn-EX-CET-Mod-v${version}.zip`);
const hostZip = path.join(distDir, `Capricorn-EX-Companion-Host-v${version}.zip`);
rmSync(cetZip, { force: true });
rmSync(hostZip, { force: true });

function createZip(sourceDir, outputZip) {
  if (process.platform === "win32") {
    execFileSync("powershell.exe", ["-NoProfile", "-Command", `Compress-Archive -Path "${sourceDir}\\*" -DestinationPath "${outputZip}" -Force`], { stdio: "inherit" });
    return;
  }
  execFileSync("zip", ["-rq", outputZip, "."], { cwd: sourceDir, stdio: "inherit" });
}

createZip(modStageRoot, cetZip);
createZip(path.join(stagingDir, "companion-host"), hostZip);
rmSync(stagingDir, { recursive: true, force: true });
console.log(`[Capricorn-EX] Built Nexus release packages:\n - ${cetZip}\n - ${hostZip}`);
