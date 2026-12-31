import { readFileSync } from "node:fs";
import path from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { GameToolDescriptor } from "./game-tools.js";

export type CapricornSkillName = "cet-lua-codemode" | "blackwall-protocol";

export function readSkillMarkdown(name: CapricornSkillName, dir: string): string | null {
  try {
    return readFileSync(path.join(dir, name, "SKILL.md"), "utf8");
  } catch {
    return null;
  }
}

export function createReadSkillToolDescriptor(skillsDir = path.resolve(import.meta.dirname, "../../../skills")): GameToolDescriptor {
  const schema = Type.Object({
    skill: Type.Union(
      [
        Type.Literal("cet-lua-codemode"),
        Type.Literal("blackwall-protocol"),
        Type.Literal("all")
      ],
      {
        description:
          "Skill manual to read: 'cet-lua-codemode' (capri.* Lua API, RED4 IDs, firewall rules), 'blackwall-protocol' (Canto/Erebus/Gateway IDs, civilian safety, HUD & Capri persona rules), or 'all'."
      }
    )
  });

  const description =
    "Read Capricorn-EX tactical Skill Over MCP manuals (cet-lua-codemode, blackwall-protocol, or all) containing complete capri.* Lua helper signatures, iconic Blackwall & Night City TweakDB IDs, Blackwall dual-firewall redlines, and Capri persona isolation rules. Call this before writing complex cp2077_lua_codemode scripts or executing Blackwall protocols.";

  const handler = async (
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; worldFact: string; details: Record<string, unknown> }> => {
    const rawSkill = typeof args.skill === "string" ? args.skill.trim() : "all";
    const targetNames: CapricornSkillName[] =
      rawSkill === "cet-lua-codemode"
        ? ["cet-lua-codemode"]
        : rawSkill === "blackwall-protocol"
          ? ["blackwall-protocol"]
          : rawSkill === "all"
            ? ["cet-lua-codemode", "blackwall-protocol"]
            : [];

    if (targetNames.length === 0) {
      const recoveryHint =
        "参数 skill 仅支持 \"cet-lua-codemode\"、\"blackwall-protocol\" 或 \"all\"，请修正后重试。";
      return {
        ok: false,
        worldFact: "未找到名为「" + rawSkill + "」的摩羯战术技能手册。",
        details: {
          requestedSkill: rawSkill,
          availableSkills: ["cet-lua-codemode", "blackwall-protocol", "all"],
          recoveryHint
        }
      };
    }

    const sections: string[] = [];
    const loadedUris: string[] = [];
    for (const name of targetNames) {
      const content = readSkillMarkdown(name, skillsDir);
        if (!content) {
        return {
          ok: false,
          worldFact: "技能手册「" + name + "」文件尚未就绪。",
          details: {
            requestedSkill: name,
            recoveryHint: "请检查 skills/<skillName>/SKILL.md 是否存在，或直接使用基础 cp2077_* 工具。"
          }
        };
      }
      loadedUris.push("skill://capricorn-ex/" + name + "/SKILL.md");
      sections.push(content);
    }

    const combinedMarkdown = sections.join("\n\n===\n\n");
    return {
      ok: true,
      worldFact: combinedMarkdown,
      details: {
        skill: rawSkill,
        uris: loadedUris,
        charCount: combinedMarkdown.length
      }
    };
  };

  const piDescription = "Read the full tactical manual only for details missing from the built-in Lua and Blackwall reference, e.g. RED4 constants or troubleshooting.";
  const piTool: ToolDefinition = {
    name: "cp2077_read_skill",
    label: "Read Capricorn Tactical Skill Manual",
    description: piDescription,
    promptSnippet: "cp2077_read_skill: " + piDescription,
    parameters: schema,
    execute: async (_toolCallId, params) => {
      const outcome = await handler((params ?? {}) as Record<string, unknown>);
      return {
        content: [{ type: "text", text: outcome.worldFact }],
        details: outcome.details
      };
    }
  };

  return {
    name: "cp2077_read_skill",
    description,
    inputSchema: schema,
    invoke: handler,
    piTool
  };
}
