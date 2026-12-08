import { SAFE_QUEST_FACTS } from "../codex/cyberpunk-codex.js";

export type BlackwallViolationCode =
  | "BLACKWALL_EMPTY_SCRIPT"
  | "BLACKWALL_BYTECODE_PROHIBITED"
  | "BLACKWALL_SCRIPT_TOO_LARGE"
  | "BLACKWALL_SYNTAX_UNBALANCED"
  | "BLACKWALL_SANDBOX_ESCAPE"
  | "BLACKWALL_TWEAKDB_MUTATION"
  | "BLACKWALL_QUEST_TIMELINE_LOCK";

export interface LuaFirewallOptions {
  maxBytes?: number;
  allowlistedQuestFacts?: ReadonlySet<string>;
}

export interface LuaFirewallResult {
  allowed: boolean;
  instrumentedCode?: string;
  violationCode?: BlackwallViolationCode;
  reason?: string;
  recoveryHint?: string;
}

const DEFAULT_MAX_BYTES = 16384;
const BYTECODE_SIGNATURE_CHAR_CODE = 27; // 0x1b
const TICK_HOOK_INJECTION = " __capri_tick();";

const LUA_KEYWORDS: ReadonlySet<string> = new Set([
  "and",
  "break",
  "do",
  "else",
  "elseif",
  "end",
  "false",
  "for",
  "function",
  "goto",
  "if",
  "in",
  "local",
  "nil",
  "not",
  "or",
  "repeat",
  "return",
  "then",
  "true",
  "until",
  "while",
]);

const SANDBOX_ESCAPE_IDENTIFIERS: ReadonlySet<string> = new Set([
  "io",
  "os",
  "debug",
  "package",
  "ffi",
  "jit",
  "require",
  "dofile",
  "loadfile",
  "loadstring",
  "load",
  "setfenv",
  "getfenv",
  "ImGui",
  "sqlite3",
  "db",
  "spdlog",
  "collectgarbage",
  "_G",
]);

const TWEAKDB_MUTATION_IDENTIFIERS: ReadonlySet<string> = new Set([
  "SetFlat",
  "SetFlatNoUpdate",
  "CreateRecord",
  "DeleteRecord",
  "CloneRecord",
  "UpdateRecord",
]);

const QUEST_FACT_WRITE_METHODS: ReadonlySet<string> = new Set([
  "SetFactStr",
  "SetFact",
]);

type LuaTokenKind = "keyword" | "identifier" | "string" | "number" | "symbol";

interface LuaToken {
  readonly kind: LuaTokenKind;
  readonly value: string;
  readonly stringValue?: string;
  readonly start: number;
  readonly end: number;
  readonly line: number;
}

interface LexOutcome {
  readonly ok: true;
  readonly tokens: readonly LuaToken[];
}

interface LexFailure {
  readonly ok: false;
  readonly reason: string;
  readonly recoveryHint: string;
}

type BlockFrameKind =
  | "function_body"
  | "if_cond"
  | "if_body"
  | "if_else"
  | "while_header"
  | "while_body"
  | "for_header"
  | "for_body"
  | "do_body"
  | "repeat_body";

interface BlockFrame {
  kind: BlockFrameKind;
  readonly parenDepth: number;
  readonly openLine: number;
  readonly keyword: string;
}

interface ParenFrame {
  readonly open: "(" | "[" | "{";
  readonly expectedClose: ")" | "]" | "}";
  readonly line: number;
}

export function inspectAndInstrumentLuaCode(
  rawCode: string,
  options?: LuaFirewallOptions,
): LuaFirewallResult {
  if (typeof rawCode !== "string" || rawCode.trim().length === 0) {
    return {
      allowed: false,
      violationCode: "BLACKWALL_EMPTY_SCRIPT",
      reason: "Lua 脚本内容为空或仅包含空白字符。",
      recoveryHint:
        "请传入非空的 Lua 5.1 战术脚本，例如调用 `return capri.pos()` 或 `return #capri.enemies(30)` 查询夜之城现场状态。",
    };
  }

  for (let i = 0; i < rawCode.length; i += 1) {
    if (rawCode.charCodeAt(i) === BYTECODE_SIGNATURE_CHAR_CODE) {
      return {
        allowed: false,
        violationCode: "BLACKWALL_BYTECODE_PROHIBITED",
        reason: "检测到预编译 Lua/LuaJIT 二进制字节码特征符 (\\x1b)，黑墙拒绝加载非明文脚本。",
        recoveryHint:
          "严禁传入二进制字节码或包含 `\\x1b` 控制字符的载荷；请直接编写纯文本 Lua 5.1 源代码并调用 `capri.*` 或 `Game.*` API。",
      };
    }
  }

  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
  const byteLength = Buffer.byteLength(rawCode, "utf8");
  if (byteLength > maxBytes) {
    return {
      allowed: false,
      violationCode: "BLACKWALL_SCRIPT_TOO_LARGE",
      reason: `Lua 脚本体积 (${byteLength} bytes) 超出黑墙单次载荷上限 (${maxBytes} bytes)。`,
      recoveryHint: `请精简脚本逻辑至 ${maxBytes} 字节以内，优先复用 \`capri.enemies(maxDist)\`、\`capri.blackwall(radius)\`、\`capri.disableDevices(maxDist)\`、\`capri.teleportBehind(target)\` 等高阶战术辅助 API。`,
    };
  }

  const lexed = tokenizeLua(rawCode);
  if (!lexed.ok) {
    return {
      allowed: false,
      violationCode: "BLACKWALL_SYNTAX_UNBALANCED",
      reason: lexed.reason,
      recoveryHint: lexed.recoveryHint,
    };
  }

  const allowlistedFacts = options?.allowlistedQuestFacts ?? SAFE_QUEST_FACTS;
  const policyFailure = checkSecurityPolicies(lexed.tokens, allowlistedFacts);
  if (policyFailure) {
    return policyFailure;
  }

  const balanceAndHooks = verifyBalanceAndCollectHooks(lexed.tokens);
  if (!balanceAndHooks.ok) {
    return {
      allowed: false,
      violationCode: "BLACKWALL_SYNTAX_UNBALANCED",
      reason: balanceAndHooks.reason,
      recoveryHint: balanceAndHooks.recoveryHint,
    };
  }

  const instrumentedCode = applyHookInsertions(rawCode, balanceAndHooks.hookOffsets);
  return {
    allowed: true,
    instrumentedCode,
  };
}

function checkSecurityPolicies(
  tokens: readonly LuaToken[],
  allowlistedFacts: ReadonlySet<string>,
): LuaFirewallResult | null {
  const containerStack: Array<"(" | "[" | "{"> = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) {
      continue;
    }

    if (tok.kind === "symbol") {
      if (tok.value === "(" || tok.value === "[" || tok.value === "{") {
        const prevBeforeBracket = i > 0 ? tokens[i - 1] : undefined;
        if (
          tok.value === "[" &&
          prevBeforeBracket?.kind === "identifier" &&
          prevBeforeBracket.value === "TweakDB"
        ) {
          const keyTok = tokens[i + 1];
          const closeTok = tokens[i + 2];
          if (
            keyTok?.kind === "string" &&
            keyTok.stringValue !== undefined &&
            closeTok?.kind === "symbol" &&
            closeTok.value === "]" &&
            TWEAKDB_MUTATION_IDENTIFIERS.has(keyTok.stringValue)
          ) {
            return buildTweakDbViolation(keyTok.stringValue, keyTok.line);
          }
        }

        const questBracketMatch = matchQuestFactWriteTarget(tokens, i);
        if (questBracketMatch) {
          const violation = validateQuestFactCallArgs(
            tokens,
            questBracketMatch.label,
            questBracketMatch.afterCalleeIndex,
            tok.line,
            allowlistedFacts,
          );
          if (violation) {
            return violation;
          }
        }

        containerStack.push(tok.value);
        continue;
      }
      if (tok.value === ")" || tok.value === "]" || tok.value === "}") {
        containerStack.pop();
        continue;
      }
    }

    const prev = i > 0 ? tokens[i - 1] : undefined;
    const next = tokens[i + 1];
    const isMemberAccess =
      prev?.kind === "symbol" && (prev.value === "." || prev.value === ":");
    const enclosingContainer = containerStack[containerStack.length - 1];
    const isTableConstructorFieldKey =
      enclosingContainer === "{" &&
      prev?.kind === "symbol" &&
      (prev.value === "{" || prev.value === "," || prev.value === ";") &&
      next?.kind === "symbol" &&
      next.value === "=";

    // Rule 2: Host / CET sandbox escape identifiers (standalone identifiers; do not mis-block foo.os or { os = ... })
    if (
      tok.kind === "identifier" &&
      !isMemberAccess &&
      !isTableConstructorFieldKey &&
      SANDBOX_ESCAPE_IDENTIFIERS.has(tok.value)
    ) {
      return {
        allowed: false,
        violationCode: "BLACKWALL_SANDBOX_ESCAPE",
        reason: `第 ${tok.line} 行检测到受黑墙封锁的宿主机/沙箱逃逸标识符 \`${tok.value}\`。`,
        recoveryHint:
          `禁止访问宿主机系统、文件系统、动态加载器或 ImGui/SQLite 全局对象（如 \`${tok.value}\`）。` +
          "请改用纯游戏内 `capri.*`（如 `capri.player()`, `capri.enemies()`, `capri.blackwall()`, `capri.teleportBehind()`）或 `Game.*` API；" +
          "调试与日志输出请改用 `capri.log(...)` 或 `print(...)`。",
      };
    }

    // Rule 3: Static TweakDB mutation interception
    if (tok.kind === "identifier" && TWEAKDB_MUTATION_IDENTIFIERS.has(tok.value)) {
      return buildTweakDbViolation(tok.value, tok.line);
    }

    // Rule 4: Main quest timeline lock protection (SetFactStr, SetFact, capri.setFact)
    const questCallMatch = matchQuestFactWriteTarget(tokens, i);
    if (questCallMatch) {
      const violation = validateQuestFactCallArgs(
        tokens,
        questCallMatch.label,
        questCallMatch.afterCalleeIndex,
        tok.line,
        allowlistedFacts,
      );
      if (violation) {
        return violation;
      }
    }
  }

  return null;
}

function validateQuestFactCallArgs(
  tokens: readonly LuaToken[],
  label: string,
  afterCalleeIndex: number,
  line: number,
  allowlistedFacts: ReadonlySet<string>,
): LuaFirewallResult | null {
  const openParen = tokens[afterCalleeIndex];
  const firstArg = tokens[afterCalleeIndex + 1];
  const afterFirstArg = tokens[afterCalleeIndex + 2];

  const allowlistSummary = formatAllowlistedFacts(allowlistedFacts);
  const isStaticStringCall =
    openParen?.kind === "symbol" &&
    openParen.value === "(" &&
    firstArg?.kind === "string" &&
    firstArg.stringValue !== undefined &&
    afterFirstArg?.kind === "symbol" &&
    (afterFirstArg.value === "," || afterFirstArg.value === ")");

  if (!isStaticStringCall || firstArg?.stringValue === undefined) {
    return {
      allowed: false,
      violationCode: "BLACKWALL_QUEST_TIMELINE_LOCK",
      reason: `第 ${line} 行调用 \`${label}\` 时第一个参数不是静态字符串字面量，无法通过黑墙时间线锁校验。`,
      recoveryHint:
        `修改任务事实时，第一个参数 \`factName\` 必须是静态字符串字面量且属于白名单 [${allowlistSummary}]，` +
        "例如 `capri.setFact(\"capricorn_sync_stage\", 1)`。若仅需读取任务状态，请使用不受限制的只读查询 `capri.getFact(factName)` 或 `Game.GetQuestsSystem():GetFactStr(factName)`。",
    };
  }

  if (!allowlistedFacts.has(firstArg.stringValue)) {
    return {
      allowed: false,
      violationCode: "BLACKWALL_QUEST_TIMELINE_LOCK",
      reason: `第 ${line} 行尝试改写受保护的剧情事实节点 \`"${firstArg.stringValue}"\`，已被黑墙主线时间线锁拦截。`,
      recoveryHint:
        `禁止改写非白名单剧情节点以防损坏存档主线分支。当前允许写入的 \`factName\` 白名单仅为：[${allowlistSummary}]（例如 \`capri.setFact("capricorn_sync_stage", 1)\` 或 \`capri.setFact("sq032_johnny_friend", 1)\`）。` +
        "如需只读查询任意任务节点，请改用不受限制的 `capri.getFact(factName)` 或 `Game.GetQuestsSystem():GetFactStr(factName)`。",
    };
  }

  return null;
}

function buildTweakDbViolation(methodName: string, line: number): LuaFirewallResult {
  return {
    allowed: false,
    violationCode: "BLACKWALL_TWEAKDB_MUTATION",
    reason: `第 ${line} 行检测到静态 TweakDB 修改接口 \`${methodName}\`，黑墙禁止篡改全局静态数据记录。`,
    recoveryHint:
      "禁止调用 `SetFlat`、`SetFlatNoUpdate`、`CreateRecord`、`DeleteRecord`、`CloneRecord`、`UpdateRecord` 修改静态 TweakDB 记录以防污染存档缓存。" +
      "允许使用只读接口 `TweakDB:GetFlat(key)` 或 `capri.getTweak(key)` 查询数值；如需施加实时战斗效果，请改用 `capri.applyEffect(target, effectId)`、`capri.setEnemyHpPercent(target, pct)` 或 `capri.heal(pct)`。",
  };
}

function matchQuestFactWriteTarget(
  tokens: readonly LuaToken[],
  index: number,
): { label: string; afterCalleeIndex: number } | null {
  const tok = tokens[index];
  if (!tok) {
    return null;
  }

  if (tok.kind === "identifier" && QUEST_FACT_WRITE_METHODS.has(tok.value)) {
    return {
      label: tok.value,
      afterCalleeIndex: index + 1,
    };
  }

  if (tok.kind === "identifier" && tok.value === "setFact") {
    const prev = index > 0 ? tokens[index - 1] : undefined;
    const prevObj = index > 1 ? tokens[index - 2] : undefined;
    const isCapriQualified =
      prev?.kind === "symbol" &&
      (prev.value === "." || prev.value === ":") &&
      prevObj?.kind === "identifier" &&
      prevObj.value === "capri";
    return {
      label: isCapriQualified ? `capri${prev.value}setFact` : "setFact",
      afterCalleeIndex: index + 1,
    };
  }

  if (tok.kind === "symbol" && tok.value === "[") {
    const strTok = tokens[index + 1];
    const closeBracket = tokens[index + 2];
    if (
      strTok?.kind === "string" &&
      strTok.stringValue !== undefined &&
      closeBracket?.kind === "symbol" &&
      closeBracket.value === "]" &&
      (QUEST_FACT_WRITE_METHODS.has(strTok.stringValue) || strTok.stringValue === "setFact")
    ) {
      return {
        label: strTok.stringValue,
        afterCalleeIndex: index + 3,
      };
    }
  }

  return null;
}

function formatAllowlistedFacts(facts: ReadonlySet<string>): string {
  const items = Array.from(facts).map((item) => `"${item}"`);
  return items.length > 0 ? items.join(", ") : "(空)";
}

function verifyBalanceAndCollectHooks(
  tokens: readonly LuaToken[],
):
  | { readonly ok: true; readonly hookOffsets: readonly number[] }
  | { readonly ok: false; readonly reason: string; readonly recoveryHint: string } {
  const parenStack: ParenFrame[] = [];
  const blockStack: BlockFrame[] = [];
  const hookOffsets: number[] = [];

  let awaitingFunctionParams = false;
  let functionKeywordLine = 0;
  let functionParamParenDepth: number | null = null;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) {
      continue;
    }

    if (awaitingFunctionParams) {
      if (tok.kind === "identifier") {
        continue;
      }
      if (tok.kind === "symbol" && (tok.value === "." || tok.value === ":")) {
        continue;
      }
      if (tok.kind === "symbol" && tok.value === "(") {
        parenStack.push({ open: "(", expectedClose: ")", line: tok.line });
        functionParamParenDepth = parenStack.length;
        awaitingFunctionParams = false;
        continue;
      }
      return {
        ok: false,
        reason: `第 ${functionKeywordLine} 行 \`function\` 声明缺少合法的参数列表括号 \`(...)\`（在第 ${tok.line} 行遇到 \`${tok.value}\`）。`,
        recoveryHint:
          "请检查 `function` 语法，确保形如 `function name(a, b) ... end` 或 `local fn = function(x) ... end`，且括号与 `end` 成对闭合。",
      };
    }

    if (tok.kind === "symbol") {
      if (tok.value === "(") {
        parenStack.push({ open: "(", expectedClose: ")", line: tok.line });
        continue;
      }
      if (tok.value === "[") {
        parenStack.push({ open: "[", expectedClose: "]", line: tok.line });
        continue;
      }
      if (tok.value === "{") {
        parenStack.push({ open: "{", expectedClose: "}", line: tok.line });
        continue;
      }
      if (tok.value === ")" || tok.value === "]" || tok.value === "}") {
        const topParen = parenStack[parenStack.length - 1];
        if (!topParen || topParen.expectedClose !== tok.value) {
          return {
            ok: false,
            reason: `第 ${tok.line} 行出现未匹配的闭合括号 \`${tok.value}\`。`,
            recoveryHint:
              "请检查脚本中的圆括号 `()`、方括号 `[]` 与花括号 `{}` 是否完全成对匹配。",
          };
        }

        const currentDepth = parenStack.length;
        parenStack.pop();

        const topBlock = blockStack[blockStack.length - 1];
        if (topBlock && topBlock.parenDepth >= currentDepth) {
          return {
            ok: false,
            reason: `第 ${topBlock.openLine} 行开启的 \`${topBlock.keyword}\` 代码块在第 ${tok.line} 行括号 \`${tok.value}\` 闭合前仍未闭合。`,
            recoveryHint:
              "请确保括号内部定义的匿名 `function (...) ... end` 或控制块在闭合括号 `)` / `}` 前已正确书写 `end` 或 `until`。",
          };
        }

        if (tok.value === ")" && functionParamParenDepth !== null && currentDepth === functionParamParenDepth) {
          functionParamParenDepth = null;
          hookOffsets.push(tok.end);
          blockStack.push({
            kind: "function_body",
            parenDepth: parenStack.length,
            openLine: functionKeywordLine,
            keyword: "function",
          });
        }
        continue;
      }
    }

    if (tok.kind !== "keyword") {
      continue;
    }

    const currentParenDepth = parenStack.length;

    if (tok.value === "function") {
      if (functionParamParenDepth !== null) {
        return {
          ok: false,
          reason: `第 ${functionKeywordLine} 行 \`function\` 参数列表尚未闭合，第 ${tok.line} 行又出现了嵌套 \`function\`。`,
          recoveryHint: "Lua 函数参数列表中不能嵌套定义函数，请先闭合 `)` 再编写函数体与 `end`。",
        };
      }
      awaitingFunctionParams = true;
      functionKeywordLine = tok.line;
      continue;
    }

    if (tok.value === "if") {
      blockStack.push({
        kind: "if_cond",
        parenDepth: currentParenDepth,
        openLine: tok.line,
        keyword: "if",
      });
      continue;
    }

    if (tok.value === "then") {
      const topBlock = blockStack[blockStack.length - 1];
      if (!topBlock || topBlock.kind !== "if_cond" || topBlock.parenDepth !== currentParenDepth) {
        return {
          ok: false,
          reason: `第 ${tok.line} 行出现未匹配的 \`then\`（缺少对应的 \`if\` 或 \`elseif\` 条件，或条件内括号未闭合）。`,
          recoveryHint: "请确保每个 `if <条件> then ... end` 与 `elseif <条件> then` 的括号及关键字严格配对。",
        };
      }
      topBlock.kind = "if_body";
      continue;
    }

    if (tok.value === "elseif") {
      const topBlock = blockStack[blockStack.length - 1];
      if (!topBlock || topBlock.kind !== "if_body" || topBlock.parenDepth !== currentParenDepth) {
        return {
          ok: false,
          reason: `第 ${tok.line} 行 \`elseif\` 位置非法（必须位于 \`if ... then\` 分支之后、\`else\` 之前）。`,
          recoveryHint: "请检查 `if ... then ... elseif ... then ... else ... end` 结构是否完整且顺序正确。",
        };
      }
      topBlock.kind = "if_cond";
      continue;
    }

    if (tok.value === "else") {
      const topBlock = blockStack[blockStack.length - 1];
      if (!topBlock || topBlock.kind !== "if_body" || topBlock.parenDepth !== currentParenDepth) {
        return {
          ok: false,
          reason: `第 ${tok.line} 行 \`else\` 位置非法（缺少对应的 \`if ... then\` 或重复书写了 \`else\`）。`,
          recoveryHint: "每个 `if ... then` 语句最多只能包含一个 `else` 分支，且最后必须以 `end` 闭合。",
        };
      }
      topBlock.kind = "if_else";
      continue;
    }

    if (tok.value === "while") {
      blockStack.push({
        kind: "while_header",
        parenDepth: currentParenDepth,
        openLine: tok.line,
        keyword: "while",
      });
      continue;
    }

    if (tok.value === "for") {
      blockStack.push({
        kind: "for_header",
        parenDepth: currentParenDepth,
        openLine: tok.line,
        keyword: "for",
      });
      continue;
    }

    if (tok.value === "do") {
      hookOffsets.push(tok.end);
      const topBlock = blockStack[blockStack.length - 1];
      if (
        topBlock &&
        topBlock.parenDepth === currentParenDepth &&
        (topBlock.kind === "while_header" || topBlock.kind === "for_header")
      ) {
        topBlock.kind = topBlock.kind === "while_header" ? "while_body" : "for_body";
      } else if (
        topBlock &&
        (topBlock.kind === "while_header" || topBlock.kind === "for_header") &&
        topBlock.parenDepth !== currentParenDepth
      ) {
        return {
          ok: false,
          reason: `第 ${topBlock.openLine} 行 \`${topBlock.keyword}\` 循环头部存在未闭合的括号，直到第 ${tok.line} 行 \`do\`。`,
          recoveryHint: "请闭合 `while` 或 `for` 条件表达式中的全部括号后再书写 `do ... end`。",
        };
      } else {
        blockStack.push({
          kind: "do_body",
          parenDepth: currentParenDepth,
          openLine: tok.line,
          keyword: "do",
        });
      }
      continue;
    }

    if (tok.value === "repeat") {
      hookOffsets.push(tok.end);
      blockStack.push({
        kind: "repeat_body",
        parenDepth: currentParenDepth,
        openLine: tok.line,
        keyword: "repeat",
      });
      continue;
    }

    if (tok.value === "until") {
      const topBlock = blockStack[blockStack.length - 1];
      if (!topBlock || topBlock.kind !== "repeat_body" || topBlock.parenDepth !== currentParenDepth) {
        return {
          ok: false,
          reason: `第 ${tok.line} 行出现未匹配的 \`until\`（缺少对应的 \`repeat\` 或块内存在未闭合结构）。`,
          recoveryHint: "请确保 `repeat ... until <条件>` 成对出现，且块内所有 `if` / `for` / `while` / `function` 已用 `end` 闭合。",
        };
      }
      blockStack.pop();
      continue;
    }

    if (tok.value === "end") {
      const topBlock = blockStack[blockStack.length - 1];
      if (
        !topBlock ||
        topBlock.parenDepth !== currentParenDepth ||
        (topBlock.kind !== "function_body" &&
          topBlock.kind !== "if_body" &&
          topBlock.kind !== "if_else" &&
          topBlock.kind !== "while_body" &&
          topBlock.kind !== "for_body" &&
          topBlock.kind !== "do_body")
      ) {
        return {
          ok: false,
          reason: `第 ${tok.line} 行出现多余或未对齐的 \`end\`（未找到可闭合的 \`function\` / \`if..then\` / \`do\` 代码块）。`,
          recoveryHint:
            "请检查 `if ... then ... end`、`for ... do ... end`、`while ... do ... end`、`function(...) ... end` 的开启与 `end` 数量是否一致（注意 `repeat` 必须用 `until` 而非 `end` 闭合）。",
        };
      }
      blockStack.pop();
      continue;
    }
  }

  if (awaitingFunctionParams || functionParamParenDepth !== null) {
    return {
      ok: false,
      reason: `第 ${functionKeywordLine} 行 \`function\` 定义未闭合参数列表或缺少函数体与 \`end\`。`,
      recoveryHint: "请补全 `function(...) ... end` 的参数右括号 `)` 与结尾 `end`。",
    };
  }

  if (parenStack.length > 0) {
    const unclosed = parenStack[parenStack.length - 1];
    return {
      ok: false,
      reason: `第 ${unclosed?.line ?? 1} 行开启的括号 \`${unclosed?.open ?? "("}\` 到脚本末尾仍未闭合（缺少 \`${unclosed?.expectedClose ?? ")"}\`）。`,
      recoveryHint: "请补全所有未闭合的 `)`、`]` 或 `}` 括号。",
    };
  }

  if (blockStack.length > 0) {
    const unclosed = blockStack[blockStack.length - 1];
    const expectedCloser =
      unclosed?.kind === "repeat_body"
        ? "until <条件>"
        : unclosed?.kind === "if_cond"
          ? "then ... end"
          : unclosed?.kind === "while_header" || unclosed?.kind === "for_header"
            ? "do ... end"
            : "end";
    return {
      ok: false,
      reason: `第 ${unclosed?.openLine ?? 1} 行开启的 \`${unclosed?.keyword ?? "block"}\` 语句到脚本末尾仍未闭合（缺少 \`${expectedCloser}\`）。`,
      recoveryHint: `请在脚本对应位置补全 \`${expectedCloser}\`，确保 Lua 5.1 控制流语法完整平衡。`,
    };
  }

  return {
    ok: true,
    hookOffsets,
  };
}

function applyHookInsertions(rawCode: string, hookOffsets: readonly number[]): string {
  if (hookOffsets.length === 0) {
    return rawCode;
  }
  const sorted = [...hookOffsets].sort((a, b) => a - b);
  const chunks: string[] = [];
  let cursor = 0;
  for (const offset of sorted) {
    chunks.push(rawCode.slice(cursor, offset));
    chunks.push(TICK_HOOK_INJECTION);
    cursor = offset;
  }
  chunks.push(rawCode.slice(cursor));
  return chunks.join("");
}

function tokenizeLua(src: string): LexOutcome | LexFailure {
  const tokens: LuaToken[] = [];
  const len = src.length;
  let pos = 0;
  let line = 1;

  const advanceNewline = (idx: number): number => {
    const ch = src[idx];
    const next = src[idx + 1];
    line += 1;
    if ((ch === "\n" && next === "\r") || (ch === "\r" && next === "\n")) {
      return idx + 2;
    }
    return idx + 1;
  };

  while (pos < len) {
    const ch = src[pos];
    if (ch === undefined) {
      break;
    }

    if (ch === "\n" || ch === "\r") {
      pos = advanceNewline(pos);
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\f" || ch === "\v") {
      pos += 1;
      continue;
    }

    // Comments: -- line comment or --[=[ ... ]=] block comment
    if (ch === "-" && src[pos + 1] === "-") {
      const commentLine = line;
      const bracketLevel = matchLongBracketOpen(src, pos + 2);
      if (bracketLevel >= 0) {
        const contentStart = pos + 2 + bracketLevel + 2;
        const closed = scanLongBracketClose(src, contentStart, bracketLevel);
        if (!closed.found) {
          return {
            ok: false,
            reason: `第 ${commentLine} 行开启的块注释 \`--[${"=".repeat(bracketLevel)}[\` 到脚本末尾仍未闭合。`,
            recoveryHint: `请在块注释结尾补全匹配的 \`]${"=".repeat(bracketLevel)}]\`，或改用单行 \`--\` 注释。`,
          };
        }
        line += countNewlines(src, pos, closed.endOffset);
        pos = closed.endOffset;
        continue;
      }

      pos += 2;
      while (pos < len && src[pos] !== "\n" && src[pos] !== "\r") {
        pos += 1;
      }
      continue;
    }

    // Long string literal: [[ ... ]] or [=[ ... ]=]
    if (ch === "[") {
      const bracketLevel = matchLongBracketOpen(src, pos);
      if (bracketLevel >= 0) {
        const start = pos;
        const startLine = line;
        const rawBodyStart = pos + bracketLevel + 2;
        const closed = scanLongBracketClose(src, rawBodyStart, bracketLevel);
        if (!closed.found) {
          return {
            ok: false,
            reason: `第 ${startLine} 行开启的长字符串字面量 \`[${"=".repeat(bracketLevel)}[\` 到脚本末尾仍未闭合。`,
            recoveryHint: `请在长字符串末尾补全匹配的 \`]${"=".repeat(bracketLevel)}]\`，或改用普通双引号字符串。`,
          };
        }
        let bodyStart = rawBodyStart;
        if (src[bodyStart] === "\r" && src[bodyStart + 1] === "\n") {
          bodyStart += 2;
        } else if (src[bodyStart] === "\n" || src[bodyStart] === "\r") {
          bodyStart += 1;
        }
        const decoded = src.slice(bodyStart, closed.bodyEndOffset);
        tokens.push({
          kind: "string",
          value: src.slice(start, closed.endOffset),
          stringValue: decoded,
          start,
          end: closed.endOffset,
          line: startLine,
        });
        line += countNewlines(src, start, closed.endOffset);
        pos = closed.endOffset;
        continue;
      }
    }

    // Short string literal: '...' or "..."
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = pos;
      const startLine = line;
      pos += 1;
      let decoded = "";
      let closed = false;

      while (pos < len) {
        const cur = src[pos];
        if (cur === undefined) {
          break;
        }
        if (cur === quote) {
          pos += 1;
          closed = true;
          break;
        }
        if (cur === "\n" || cur === "\r") {
          break;
        }
        if (cur === "\\") {
          const escIndex = pos + 1;
          const esc = src[escIndex];
          if (esc === undefined) {
            pos += 1;
            break;
          }
          if (esc === "\n" || esc === "\r") {
            pos = advanceNewline(escIndex);
            decoded += "\n";
            continue;
          }
          if (esc === "z") {
            pos = escIndex + 1;
            while (pos < len) {
              const ws = src[pos];
              if (ws === "\n" || ws === "\r") {
                pos = advanceNewline(pos);
              } else if (ws === " " || ws === "\t" || ws === "\f" || ws === "\v") {
                pos += 1;
              } else {
                break;
              }
            }
            continue;
          }
          if (esc === "x") {
            const hex = src.slice(escIndex + 1, escIndex + 3);
            if (/^[0-9a-fA-F]{2}$/.test(hex)) {
              decoded += String.fromCharCode(Number.parseInt(hex, 16));
              pos = escIndex + 3;
              continue;
            }
          }
          if (esc === "u" && src[escIndex + 1] === "{") {
            const closeBrace = src.indexOf("}", escIndex + 2);
            if (closeBrace !== -1) {
              const hex = src.slice(escIndex + 2, closeBrace);
              if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
                const cp = Number.parseInt(hex, 16);
                if (cp <= 0x10ffff) {
                  decoded += String.fromCodePoint(cp);
                  pos = closeBrace + 1;
                  continue;
                }
              }
            }
          }
          if (isAsciiDigit(esc)) {
            let digits = esc;
            let cursor = escIndex + 1;
            const d2 = src[cursor];
            if (d2 !== undefined && isAsciiDigit(d2)) {
              digits += d2;
              cursor += 1;
              const d3 = src[cursor];
              if (d3 !== undefined && isAsciiDigit(d3)) {
                digits += d3;
                cursor += 1;
              }
            }
            const byteVal = Number.parseInt(digits, 10);
            decoded += String.fromCharCode(byteVal & 0xff);
            pos = cursor;
            continue;
          }
          decoded += decodeSimpleEscape(esc);
          pos = escIndex + 1;
          continue;
        }

        decoded += cur;
        pos += 1;
      }

      if (!closed) {
        return {
          ok: false,
          reason: `第 ${startLine} 行开启的字符串字面量 (${quote}...${quote}) 未闭合或包含未转义换行。`,
          recoveryHint: `请补全第 ${startLine} 行字符串的闭合引号 \`${quote}\`；如需跨行字符串请使用 \`[[ ... ]]\` 或 \`\\n\` 转义。`,
        };
      }

      tokens.push({
        kind: "string",
        value: src.slice(start, pos),
        stringValue: decoded,
        start,
        end: pos,
        line: startLine,
      });
      continue;
    }

    // Numbers: decimal or hex (0x...), including leading .5
    if (isAsciiDigit(ch) || (ch === "." && isAsciiDigit(src[pos + 1]))) {
      const start = pos;
      const startLine = line;
      if (ch === "0" && (src[pos + 1] === "x" || src[pos + 1] === "X")) {
        pos += 2;
        while (pos < len && isHexDigit(src[pos])) {
          pos += 1;
        }
        if (src[pos] === "." && src[pos + 1] !== ".") {
          pos += 1;
          while (pos < len && isHexDigit(src[pos])) {
            pos += 1;
          }
        }
        if (src[pos] === "p" || src[pos] === "P") {
          pos += 1;
          if (src[pos] === "+" || src[pos] === "-") {
            pos += 1;
          }
          while (pos < len && isAsciiDigit(src[pos])) {
            pos += 1;
          }
        }
      } else {
        while (pos < len && isAsciiDigit(src[pos])) {
          pos += 1;
        }
        if (src[pos] === "." && src[pos + 1] !== ".") {
          pos += 1;
          while (pos < len && isAsciiDigit(src[pos])) {
            pos += 1;
          }
        }
        if (src[pos] === "e" || src[pos] === "E") {
          pos += 1;
          if (src[pos] === "+" || src[pos] === "-") {
            pos += 1;
          }
          while (pos < len && isAsciiDigit(src[pos])) {
            pos += 1;
          }
        }
      }
      while (pos < len && isIdentifierContinue(src[pos])) {
        pos += 1;
      }
      tokens.push({
        kind: "number",
        value: src.slice(start, pos),
        start,
        end: pos,
        line: startLine,
      });
      continue;
    }

    // Identifiers and keywords
    if (isIdentifierStart(ch)) {
      const start = pos;
      const startLine = line;
      pos += 1;
      while (pos < len && isIdentifierContinue(src[pos])) {
        pos += 1;
      }
      const word = src.slice(start, pos);
      tokens.push({
        kind: LUA_KEYWORDS.has(word) ? "keyword" : "identifier",
        value: word,
        start,
        end: pos,
        line: startLine,
      });
      continue;
    }

    // Multi-character operators & punctuation
    const start = pos;
    const startLine = line;
    const twoChar = src.slice(pos, pos + 2);
    const threeChar = src.slice(pos, pos + 3);
    if (threeChar === "...") {
      pos += 3;
      tokens.push({ kind: "symbol", value: "...", start, end: pos, line: startLine });
      continue;
    }
    if (
      twoChar === ".." ||
      twoChar === "==" ||
      twoChar === "~=" ||
      twoChar === "<=" ||
      twoChar === ">=" ||
      twoChar === "::"
    ) {
      pos += 2;
      tokens.push({ kind: "symbol", value: twoChar, start, end: pos, line: startLine });
      continue;
    }

    pos += 1;
    tokens.push({ kind: "symbol", value: ch, start, end: pos, line: startLine });
  }

  return {
    ok: true,
    tokens,
  };
}

function matchLongBracketOpen(src: string, start: number): number {
  if (src[start] !== "[") {
    return -1;
  }
  let cursor = start + 1;
  let eqCount = 0;
  while (src[cursor] === "=") {
    eqCount += 1;
    cursor += 1;
  }
  if (src[cursor] === "[") {
    return eqCount;
  }
  return -1;
}

function scanLongBracketClose(
  src: string,
  fromIndex: number,
  eqCount: number,
): { found: true; bodyEndOffset: number; endOffset: number } | { found: false } {
  const len = src.length;
  let cursor = fromIndex;
  while (cursor < len) {
    if (src[cursor] === "]") {
      let check = cursor + 1;
      let matchedEq = 0;
      while (matchedEq < eqCount && src[check] === "=") {
        matchedEq += 1;
        check += 1;
      }
      if (matchedEq === eqCount && src[check] === "]") {
        return {
          found: true,
          bodyEndOffset: cursor,
          endOffset: check + 1,
        };
      }
    }
    cursor += 1;
  }
  return { found: false };
}

function countNewlines(src: string, fromIndex: number, toIndex: number): number {
  let count = 0;
  let idx = fromIndex;
  while (idx < toIndex) {
    const ch = src[idx];
    const next = src[idx + 1];
    if (ch === "\r" && next === "\n") {
      count += 1;
      idx += 2;
    } else if (ch === "\n" && next === "\r") {
      count += 1;
      idx += 2;
    } else if (ch === "\n" || ch === "\r") {
      count += 1;
      idx += 1;
    } else {
      idx += 1;
    }
  }
  return count;
}

function decodeSimpleEscape(esc: string): string {
  switch (esc) {
    case "a":
      return "\x07";
    case "b":
      return "\b";
    case "f":
      return "\f";
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case "v":
      return "\v";
    case "\\":
      return "\\";
    case '"':
      return '"';
    case "'":
      return "'";
    default:
      return esc;
  }
}

function isAsciiDigit(ch: string | undefined): boolean {
  if (!ch) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isHexDigit(ch: string | undefined): boolean {
  if (!ch) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 70) ||
    (code >= 97 && code <= 102)
  );
}

function isIdentifierStart(ch: string | undefined): boolean {
  if (!ch) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code >= 128
  );
}

function isIdentifierContinue(ch: string | undefined): boolean {
  return isIdentifierStart(ch) || isAsciiDigit(ch);
}
