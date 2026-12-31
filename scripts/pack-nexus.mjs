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
const version = pkg.version;
if (!version) throw new Error("Missing version in host/package.json");

const tscBin = path.join(hostDir, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
if (existsSync(tscBin)) {
  execFileSync(tscBin, ["-p", path.join(hostDir, "tsconfig.build.json")], { stdio: "inherit" });
}

rmSync(stagingDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const modStageRoot = path.join(stagingDir, "cet-mod");
const cetTarget = path.join(modStageRoot, "bin", "x64", "plugins", "cyber_engine_tweaks", "mods", "CapricornEX");
mkdirSync(path.join(cetTarget, "modules"), { recursive: true });
mkdirSync(path.join(cetTarget, "assets"), { recursive: true });
mkdirSync(path.join(cetTarget, "data"), { recursive: true });
mkdirSync(path.join(cetTarget, "ipc"), { recursive: true });

cpSync(path.join(repoRoot, "mod", "init.lua"), path.join(cetTarget, "init.lua"));
cpSync(path.join(repoRoot, "mod", "assets", "capri.png"), path.join(cetTarget, "assets", "capri.png"));
cpSync(path.join(repoRoot, "mod", "modules"), path.join(cetTarget, "modules"), { recursive: true });
writeFileSync(path.join(cetTarget, "data", ".gitkeep"), "");
writeFileSync(path.join(cetTarget, "ipc", ".gitkeep"), "");

const hostStageRoot = path.join(stagingDir, "companion-host", "Capricorn-EX-Host");
mkdirSync(path.join(hostStageRoot, "host"), { recursive: true });
mkdirSync(path.join(hostStageRoot, "scripts"), { recursive: true });
mkdirSync(path.join(hostStageRoot, "voices"), { recursive: true });
mkdirSync(path.join(hostStageRoot, "models"), { recursive: true });

cpSync(path.join(repoRoot, "SOUL.md"), path.join(hostStageRoot, "SOUL.md"));
cpSync(path.join(repoRoot, "LICENSE"), path.join(hostStageRoot, "LICENSE"));
cpSync(path.join(repoRoot, ".env.example"), path.join(hostStageRoot, ".env.example"));
if (existsSync(path.join(repoRoot, "README.md"))) {
  for (const asset of [
    "README.md",
    "docs/portrait-hud.md",
    "docs/assets/banner.png",
    "docs/assets/portrait-hud.png",
    "docs/assets/studio-portrait.png",
    "mod/assets/capri.png"
  ]) {
    cpSync(path.join(repoRoot, asset), path.join(hostStageRoot, asset));
  }
}
if (existsSync(path.join(repoRoot, "skills"))) {
  cpSync(path.join(repoRoot, "skills"), path.join(hostStageRoot, "skills"), { recursive: true });
}
if (existsSync(path.join(repoRoot, "voices", "README.md"))) {
  cpSync(path.join(repoRoot, "voices", "README.md"), path.join(hostStageRoot, "voices", "README.md"));
}
writeFileSync(path.join(hostStageRoot, "models", ".gitkeep"), "");

for (const manifest of ["package.json", "package-lock.json"]) {
  cpSync(path.join(hostDir, manifest), path.join(hostStageRoot, "host", manifest));
}
cpSync(path.join(hostDir, "dist"), path.join(hostStageRoot, "host", "dist"), { recursive: true });

for (const scriptName of [
  "setup-host.cmd",
  "setup-host.mjs",
  "start-host.ps1",
  "start-host.cmd",
  "download-voice-models.ps1",
  "enroll-voice.cmd",
  "preview-voice.cmd"
]) {
  const srcScript = path.join(repoRoot, "scripts", scriptName);
  if (existsSync(srcScript)) {
    cpSync(srcScript, path.join(hostStageRoot, "scripts", scriptName));
  }
}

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
