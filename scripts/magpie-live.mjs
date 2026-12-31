#!/usr/bin/env node
// Developer-only, isolated Live websocket for Magpie versions whose native
// proxy is HTTP-only. No provider secrets are read by this script or the host.
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

if (process.argv.length !== 3 || process.env.CAPRICORN_LIVE_SMOKE !== "1") {
  throw new Error("Usage: CAPRICORN_LIVE_SMOKE=1 node scripts/magpie-live.mjs /path/to/magpie");
}
const root = realpathSync(process.argv[2]);
const original = path.join(root, "internal/gateway/realtime.go");
const source = readFileSync(original, "utf8");
if (createHash("sha256").update(source).digest("hex") !== "b590d4c14a99362aa93229066e746741ddd50ca75e0fad6c3e6c003bf263b4ab") {
  throw new Error("Unrecognized Magpie Realtime transport. Use the reviewed version 15b22cb1.");
}

// The overlay only replaces the Realtime URL builder in this temporary build.
// Magpie retains provider selection, masking, transport, authentication and relay.
const start = source.indexOf("\tswitch {", source.indexOf("func realtimeURL("));
const end = source.indexOf("\n}", start);
const transport = source.slice(0, start) + `
    if p.ID != "openai" || u.Scheme != "https" || u.Host != "api.openai.com" || u.Path != "/v1" || model != "gpt-live-1.1" {
        return "", "Expected the official OpenAI Live provider"
    }
    return "https://api.openai.com/v1/live/sessions", ""` + source.slice(end);

const entry = `package main
import (
    "fmt"
    "log"
    "net"
    "net/http"
    "time"

    "github.com/yetone/magpie/internal/gateway"
    "github.com/yetone/magpie/internal/gwmw"
    "github.com/yetone/magpie/internal/masking"
)

func main() {
    ln, err := net.Listen("tcp4", "127.0.0.1:0")
    if err != nil { log.Fatal(err) }
    defer gwmw.Mask(masking.Masker{})()
    gatewayHandler := gateway.New().Handler()
    server := http.Server{ReadHeaderTimeout: 5*time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        if r.Method != "GET" || r.URL.Path != "/v1/live/sessions" || r.URL.RawQuery != "" ||
            r.Header.Get("Authorization") != "Bearer magpie-capricorn-audio-l3" || r.Header.Get("Origin") != "" {
            http.NotFound(w, r)
            return
        }
        r.URL.Path = "/v1/realtime"
        r.URL.RawQuery = "model=openai%2Fgpt-live-1.1"
        gatewayHandler.ServeHTTP(w, r)
    })}
    fmt.Printf("CAPRICORN_MAGPIE_LIVE_PORT=%d\\n", ln.Addr().(*net.TCPAddr).Port)
    log.Fatal(server.Serve(ln))
}`;

const temp = mkdtempSync(path.join(tmpdir(), "capricorn-magpie-"));
const binary = path.join(temp, process.platform === "win32" ? "live.exe" : "live");
try {
  const overlay = path.join(temp, "overlay.json");
  const main = path.join(temp, "main.go");
  const relay = path.join(temp, "realtime.go");
  writeFileSync(main, entry);
  writeFileSync(relay, transport);
  writeFileSync(overlay, JSON.stringify({ Replace: {
    [original]: relay, [path.join(root, "cmd/caprilive/main.go")]: main
  } }));
  execFileSync("go", ["build", "-mod=readonly", "-overlay=" + overlay, "-o", binary, "./cmd/caprilive"], {
    cwd: root, stdio: "inherit"
  });
  const child = spawn(binary, { cwd: root, stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill(signal));
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 0;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
