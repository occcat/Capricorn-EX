import { CYBERPUNK_CODEX } from "../codex/cyberpunk-codex.js";
import type { CetIpcBridge } from "../ipc/cet-ipc-bridge.js";
import { assertZeroHostSystemTools, createCyberpunkGameTools, type GameToolDescriptor } from "../tools/game-tools.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export class CyberpunkGameMcpServer {
  private readonly bridge: CetIpcBridge;
  private readonly tools: Map<string, GameToolDescriptor>;

  constructor(bridge: CetIpcBridge) {
    this.bridge = bridge;
    const list = createCyberpunkGameTools(bridge);
    assertZeroHostSystemTools(list.map((tool) => tool.name));
    this.tools = new Map(list.map((tool) => [tool.name, tool]));
  }

  get registeredToolNames(): string[] {
    return [...this.tools.keys()];
  }

  async handleRequest(request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = request.id ?? null;

    if (request.method === "notifications/initialized") {
      return null;
    }

    if (request.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: {
            name: "capricorn-ex-game-mcp",
            version: "0.1.0"
          }
        }
      };
    }

    if (request.method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (request.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [...this.tools.values()].map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema
          }))
        }
      };
    }

    if (request.method === "tools/call") {
      const name = String(request.params?.name ?? "");
      const tool = this.tools.get(name);
      if (!tool) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unknown Cyberpunk game tool: ${name}` }
        };
      }
      const rawArgs = (request.params?.arguments ?? {}) as Record<string, unknown>;
      const outcome = await tool.invoke(rawArgs);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: !outcome.ok,
          content: [{ type: "text", text: outcome.worldFact }],
          structuredContent: { ok: outcome.ok, worldFact: outcome.worldFact }
        }
      };
    }

    if (request.method === "resources/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          resources: [
            {
              uri: "cp2077://state/player",
              name: "Player Neural Telemetry",
              mimeType: "application/json",
              description: "Live Cyberpunk 2077 player telemetry snapshot"
            },
            {
              uri: "cp2077://codex/catalog",
              name: "Night City Codex Catalog",
              mimeType: "application/json",
              description: "Built-in Cyberpunk 2077 iconic weapons, cyberware, vehicles, landmarks, and weather presets"
            }
          ]
        }
      };
    }

    if (request.method === "resources/read") {
      const uri = String(request.params?.uri ?? "");
      if (uri === "cp2077://state/player") {
        const polled = await this.bridge.pollInputs();
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(polled.telemetry)
              }
            ]
          }
        };
      }
      if (uri === "cp2077://codex/catalog") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(CYBERPUNK_CODEX)
              }
            ]
          }
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Unknown game resource URI: ${uri}` }
      };
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unsupported MCP method: ${request.method}` }
    };
  }
}
