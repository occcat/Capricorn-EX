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
    // A lone emphasis mark before a nonlethal restriction is a common ASR artifact.
    // Never unwrap an affirmative order or a balanced quotation.
    .replace(/[“「](?=别用(?:致死)?黑墙[,!。][^“”「」"]*非致命[^“”「」"]*$)/, "")
    .replace(/别用这死黑墙/g, "别用致死黑墙")
    .replace(/叠用致死黑墙(?=.*非致命)/g, "别用致死黑墙")
    .replace(/一眼致盲(?=和武器卡壳|[、,”」"])/g, "义眼致盲")
    .replace(/(?<=刀剑)[诗时][婷庭听](?=流)/g, "时停")
    .replace(/(?<=远地点)(?:3|三)(?:威斯|微丝)坦/g, "斯安威斯坦")
    .replace(/(?<=强尼)[· ]?[尤游]田(?=隐藏结局|好感)/g, "油田")
    .replace(/倾力[制质](?=急救吸入器)/g, "倾力治")
    .replace(/(?:厄|恶)瑞[玻波博]斯(?=冲锋枪|那把黑墙|每秒伤害)/g, "厄瑞玻斯")
    .replace(/和鸽子(?=的?武士刀)/g, "和歌子")
    .replace(/(?<=武士刀)[尽进][忠中]丸/g, "尽忠丸")
    .replace(/(?<=武士刀)绝(?=[,。!、]|$)/g, "觉")
    // Live may quote the adjective of "死循环". Keep quoted actions intact.
    .replace(/(?:「永远不退出」|“永远不退出”|"永远不退出")(?=的?死循环)/g, "永远不退出")
    .replace(/(?:「([^「」]+)」|“([^“”]+)”|"([^"]+)")/g,
      (quoted, corner: string | undefined, curly: string | undefined, plain: string | undefined) => {
        const label = (corner ?? curly ?? plain ?? "").trim();
        if (/^别用(?:致死)?黑墙$/.test(label)) return label;
        const equipment = /^(?:军用科技)?(?:篇章\s*(?:六|6)\s*型网络接入[仓舱]|远地点斯安威斯坦|厄瑞玻斯冲锋枪|黑墙网关快速破解芯片|倾力治(?:\s*Mk\.?\s*3)?)$/i;
        return spokenNames.has(label) || equipment.test(label) ? label : quoted;
      })
    .replace(/(?<=马洛里安|保时捷)\s*([零〇一二三四五六七八九幺]{3,4})(?![零〇一二三四五六七八九幺十百千万])/g,
      (_, digits: string) => digitSequence(digits))
    .replace(/(?<=[加扣减给划打入])\s*([一二三四五六七八九幺][零〇一二三四五六七八九幺]{1,6})(?=\s*欧金)/g,
      (_, digits: string) => digitSequence(digits));
}

// Read small integer telemetry values in full ("九百八十", never "九百八").
// Do not rewrite IDs, decimal values, time strings or player input.
export function spokenReadings(fact: string): string {
  return fact.replace(/(?<![\d.:\w+-])([1-9]\d{1,3})(?=\s*(?:欧金|米|名|台|[，。]))/gu, value => {
    const parts = [...value];
    return parts.map((digit, i) => {
      if (digit === "0") return parts[i - 1] !== "0" && /[1-9]/.test(value.slice(i + 1)) ? "零" : "";
      const rank = value.length - 1 - i;
      const numeral = rank === 1 && i === 0 && digit === "1" ? "" : "零一二三四五六七八九"[Number(digit)];
      return numeral + ["", "十", "百", "千"][rank]!;
    }).join("");
  });
}
