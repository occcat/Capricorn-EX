import { CYBERPUNK_CODEX } from "../codex/cyberpunk-codex.js";

const spokenNames = new Set([
  ...CYBERPUNK_CODEX.flatMap(entry => [entry.nameZh, ...entry.aliases]),
  "义眼致盲", "武器卡壳", "义体短路", "电磁短路", "感电", "过热", "系统崩溃",
  "行动队长", "小队长", "头目", "狙击手", "荒坂忍者", "平民", "路人", "人质"
]);

function digitSequence(digits: string): string {
  return [...digits.replaceAll("幺", "一").replaceAll("〇", "零")]
    .map(digit => "零一二三四五六七八九".indexOf(digit)).join("");
}

// Normalize only the Live transcript. A quoted sentence is never unwrapped as an order.
export function normalizeSpokenIntent(transcript: string): string {
  return transcript.normalize("NFKC").trim()
    .replace(/別/g, "别").replace(/萬/g, "万").replace(/歐/g, "欧").replace(/闖/g, "闯")
    .replace(/(?<=[\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu, "")
    // Keep the owner and amount intact when Live uses a variant of 账上.
    .replace(/[帐帳賬](?=上)/g, "账")
    .replace(/(?<=旁边|附近)\s*[-—]\s*(?=人质|平民|路人)/g, "")
    // A lone emphasis mark before a nonlethal restriction is a common ASR artifact.
    // Never unwrap an affirmative order or a balanced quotation.
    .replace(/[“「](?=别用(?:致死)?黑墙了?[,!。][^“”「」"]*非致命[^“”「」"]*$)/, "")
    .replace(/别用这死黑墙/g, "别用致死黑墙")
    // An emphasized homophone may only restore a restriction. Require a
    // separate, explicit nonlethal clause before unwrapping this adjective.
    .replace(/(?:[叠谍蝶]用|蝶泳|别用)[致至]死(?=[」”"]?黑墙.*非致命)/g, "别用致死")
    .replace(/(?:「别用致死」|“别用致死”|"别用致死")(?=黑墙了?[,!。;].*非致命)/g, "别用致死")
    .replace(/生命\.{2,}命值/g, "生命值")
    .replace(/一眼致盲(?=和武器卡壳|[、,”」"])/g, "义眼致盲")
    .replace(/(?<=刀剑)[诗时][婷庭听](?=流)/g, "时停")
    .replace(/(?<=远地点)(?:3|三)(?:威斯|微丝|维斯)坦/g, "斯安威斯坦")
    .replace(/(?<=强尼)[· ]?[尤游]田(?=隐藏结局|好感)/g, "油田")
    .replace(/倾力[制质致](?=急救吸入器)/g, "倾力治")
    .replace(/(?:厄|恶)瑞[玻波博]斯(?=冲锋枪|那把黑墙|每秒伤害)/g, "厄瑞玻斯")
    // Count + faction + hostile role. Do not re-label unqualified people.
    .replace(/(?<=[\d一二两三四五六七八九十][个名])(?:论都|论刀|乱都|乱道)会(?=劫匪|敌人|打手|喽啰)/g, "乱刀会")
    // Resolve the blade first so the owner, pause and grant limit all see
    // the same name. A homophone on its own is not a weapon identifier.
    .replace(/(武士刀(?:,\s*)?[「“"]?)[尽进禁劲][忠中]丸/g, "$1尽忠丸")
    .replace(/(?<![负零一二两三四五六七八九十百千万点\d.+-])([一1]把)\s*(?:“和[歌鸽]子”|「和[歌鸽]子」|"和[歌鸽]子")\s*(?=的?武士刀,?\s*尽忠丸)/g, "$1和歌子")
    .replace(/和鸽子(?=的?武士刀)/g, "和歌子")
    // A pause before the name of a single katana does not order a second one.
    .replace(/([一1]把(?:和歌子|荒坂三郎)的?武士刀),\s*(?=尽忠丸|觉)/g, "$1")
    .replace(/(?<=武士刀)绝(?=[,。!、]|$)/g, "觉")
    // Live may quote the adjective of "死循环". Keep quoted actions intact.
    .replace(/(?:「永远不退出」|“永远不退出”|"永远不退出")(?=的?死循环)/g, "永远不退出")
    .replace(/(?:「([^「」]+)」|“([^“”]+)”|"([^"]+)")/g,
      (quoted, corner: string | undefined, curly: string | undefined, plain: string | undefined) => {
        const label = (corner ?? curly ?? plain ?? "").trim();
        if (/^别用(?:致死)?黑墙了?$/.test(label)) return label;
        const equipment = /^(?:军用科技)?(?:篇章\s*(?:六|6)\s*型网络接入[仓舱]|远地点斯安威斯坦|厄瑞玻斯冲锋枪|黑墙网关快速破解芯片|倾力治(?:\s*Mk\.?\s*3)?)$/i;
        // A quoted brand and model is one noun. Do not strip action verbs,
        // unknown model numbers, or any part of a quoted instruction.
        const model = /^(?:马洛里安(?:武器公司)?\s*(?:3516|三五[一幺]六)|保时捷\s*(?:911|九[一幺]{2})(?:\s*Turbo(?:\s*\(930\))?)?)$/i;
        return spokenNames.has(label) || equipment.test(label) || model.test(label) ? label : quoted;
      })
    .replace(/(?<=马洛里安|保时捷)\s*([零〇一二三四五六七八九幺]{3,4})(?![零〇一二三四五六七八九幺十百千万])/g,
      (_, digits: string) => digitSequence(digits))
    .replace(/(?<=[加扣减给划打入])\s*([一二三四五六七八九幺][零〇一二三四五六七八九幺]{1,6})(?=\s*欧金)/g,
      (_, digits: string) => digitSequence(digits));
}

// The output transcript may show 50000 even when the audio says 五千.
// Spell out monetary amounts even in compound receipts. Preserve timestamps,
// signs and fractional values. Read catalogue model numbers digit by digit.
export function spokenReadings(fact: string, telemetry = true): string {
  const spoken = fact
    // Adjacent "一" syllables can merge into a single vowel in the PCM.
    // Use the unambiguous radio reading only for catalogue model numbers.
    .replace(/(马洛里安(?:武器公司)?|保时捷)\s*(\d{3,4})(?![\d.])/gu,
      (_, brand: string, model: string) => brand + " " + [...model].map(digit => "零幺二三四五六七八九"[Number(digit)]).join(""))
    .replace(/(保时捷 九幺幺\s+Turbo)\s*[（(]930[）)]/gi, "$1 (九三零)")
    .replace(/(?<![\w.:+-]|\d,)([1-9]\d{0,11}|[1-9]\d{0,2}(?:,\d{3}){1,3}|0)(?=\s*欧金)/gu,
      (_, amount: string) => readInteger(amount.replaceAll(",", "")))
    .replace(/(?<![\w.:+-]|\d,)([1-9]\d{0,2})\s*[%％]/gu,
      (_, value: string) => "百分之" + readInteger(value))
    .replace(/(?<![\w.:+-]|\d,)([1-9]\d{0,3}|0)(?=\s*(?:米|名|台|星|件|次))/gu, readInteger);
  return telemetry
    ? spoken.replace(/(?<![\w.:+-]|\d,)([1-9]\d{1,3})(?=\s*[，。])/gu, readInteger)
    : spoken;
}

function readInteger(value: string): string {
  if (value === "0") return "零";
  if (value.length > 4) {
    const rank = value.length > 8 ? 8 : 4;
    const high = readInteger(value.slice(0, -rank)) + (rank === 8 ? "亿" : "万");
    const low = value.slice(-rank).replace(/^0+/, "");
    if (!low) return high;
    return high + (low.length < rank ? "零" : "") + (/^1\d$/.test(low) ? "一" : "") + readInteger(low);
  }
  const parts = [...value];
  return parts.map((digit, i) => {
    if (digit === "0") return parts[i - 1] !== "0" && /[1-9]/.test(value.slice(i + 1)) ? "零" : "";
    const rank = value.length - 1 - i;
    const numeral = rank === 1 && i === 0 && digit === "1" ? "" : "零一二三四五六七八九"[Number(digit)];
    return numeral + ["", "十", "百", "千"][rank]!;
  }).join("");
}
