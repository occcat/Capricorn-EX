import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const cwd = fileURLToPath(new URL("../host/", import.meta.url));
const voice = process.argv.includes("--voice");
const read = name => JSON.parse(readFileSync(path.join(cwd, name), "utf8"));
const packages = read("package.json");
const lock = read("package-lock.json").packages;
const dependencies = Object.keys({ ...packages.dependencies, ...(voice && packages.optionalDependencies) });
const missing = dependencies.filter(name => {
  const dir = "node_modules/" + name;
  const file = dir + "/package.json";
  return !existsSync(path.join(cwd, file)) || read(file).version !== lock[dir]?.version;
});
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 19)) throw new Error("Install Node.js 22.19 or later.");
if (missing.length) {
  if (existsSync(path.join(cwd, "src"))) throw new Error("Source checkout detected. Run npm ci in host.");
  const args = ["ci", "--omit=dev", voice ? "--include=optional" : "--omit=optional", "--no-fund", "--no-audit"];
  const windows = process.platform === "win32";
  const child = spawnSync(windows ? "cmd.exe" : "npm", windows ? ["/d", "/c", "npm.cmd", ...args] : args,
    { cwd, stdio: "inherit" });
  if (child.status !== 0) throw new Error("Install failed. Check npm and your network, then retry.");
  const absent = dependencies.filter(name => !existsSync(path.join(cwd, "node_modules", name, "package.json")));
  if (absent.length) throw new Error("Missing packages: " + absent.join(", "));
}
if (!process.argv.includes("--prepare")) {
  const check = spawnSync(process.execPath, ["dist/cli.js", "doctor"], { cwd, stdio: "inherit" });
  process.exitCode = check.status ?? 1;
}
