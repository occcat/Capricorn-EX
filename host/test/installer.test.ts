import { expect, it } from "vitest";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

it("reuses a locked base install without optional voice downloads and diagnoses missing dependencies", () => {
  const root = mkdtempSync(path.join(tmpdir(), "capri installer "));
  const setup = path.join(root, "scripts/setup-host.mjs");
  const host = path.join(root, "host");
  try {
    mkdirSync(path.dirname(setup));
    cpSync(path.resolve(import.meta.dirname, "../../scripts/setup-host.mjs"), setup);
    for (const dir of ["src", "dist", "node_modules/base"]) mkdirSync(path.join(host, dir), { recursive: true });
    writeFileSync(path.join(host, "package.json"), JSON.stringify({ dependencies: { base: "1" }, optionalDependencies: { voice: "1" } }));
    writeFileSync(path.join(host, "package-lock.json"), JSON.stringify({ packages: { "node_modules/base": { version: "1" } } }));
    writeFileSync(path.join(host, "node_modules/base/package.json"), JSON.stringify({ version: "1" }));
    writeFileSync(path.join(host, "dist/cli.js"), "console.log(process.argv[2])");
    const run = (...args: string[]) => spawnSync(process.execPath, [setup, ...args], { encoding: "utf8" });
    expect(run().stdout.trim()).toBe("doctor");
    expect(run("--prepare").status).toBe(0);
    expect(run("--voice").stderr).toContain("Source checkout");
    writeFileSync(path.join(host, "node_modules/base/package.json"), JSON.stringify({ version: "0" }));
    expect(run().stderr).toContain("Source checkout");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
