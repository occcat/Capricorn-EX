const TECHNICAL_LEAK_PATTERNS: readonly RegExp[] = [
  /```[\s\S]*?```/g,
  /\b(?:Items|Vehicle|Attacks|BaseStatusEffect|Perks|TweakDB)\.[A-Za-z0-9_.-]+/g,
  /\bcp2077_[a-z0-9_]+\b/gi,
  /\bcapri[.:][A-Za-z0-9_]+(?:\([^()\n]*\))?/g,
  /\b__capri_tick\b/g,
  /\bBLACKWALL_[A-Z_]+\b/g,
  /\b(?:HauntedBlackwallForceKill|HauntedCyberdeck_Legendary|Preset_Borg4a_HauntedGun|BlackWallProgram|SystemCollapse|WeaponMalfunction|CyberwareMalfunction)\b/g,
  /\b24h_weather_[a-z_]+\b/gi,
  /\b(?:sq032_johnny_friend|capricorn_sync_stage|loadstring)\b/g,
  /\b(?:Game\.[A-Za-z0-9_]+|GetTargetingSystem|GetStatusEffectSystem|GetDeviceSystem|GetStatPoolsSystem|GetTimeSystem|GetPreventionSystem|GetVehicleSystem|GetTransactionSystem|GetWeatherSystem|GetQuestsSystem|GetTeleportationFacility|AddToInventory|TweakDBID\.new)\b/g,
  /\b(?:MCP|JSON-RPC|TypeBox|OpenAI|GPT-Live|Pi Agent|Cyber Engine Tweaks|TweakDB|LuaJIT)\b/gi,
  /\{[\s]*"[A-Za-z0-9_]+"\s*:[\s\S]*\}/g
];

const ASSISTANT_CLICHE_PATTERNS: readonly RegExp[] = [
  /作为(?:一个|一名)?\s*(?:AI|人工智能|语言模型|语音助手)[^，。！？,.!?]*[，。！？,.!?]?/gi,
  /(?:我很乐意为您提供帮助|很高兴为您服务|已为您调用工具|工具执行成功|正在调用接口)[，。！？,.!?]?/gi,
  /\bAs an AI(?: language model| assistant)?[^.!?]*[.!?]?/gi
];

export interface SanitizedWorldFact {
  cleanFact: string;
  hadTechnicalLeak: boolean;
}

export function containsPersonaLeak(text: string): boolean {
  for (const pattern of TECHNICAL_LEAK_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) return true;
  }
  for (const pattern of ASSISTANT_CLICHE_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) return true;
  }
  return false;
}

export function sanitizeToWorldFact(rawText: string, fallbackFact: string): SanitizedWorldFact {
  const hadTechnicalLeak = containsPersonaLeak(rawText);
  let cleaned = rawText;

  for (const pattern of TECHNICAL_LEAK_PATTERNS) {
    cleaned = cleaned.replace(pattern, "");
  }
  for (const pattern of ASSISTANT_CLICHE_PATTERNS) {
    cleaned = cleaned.replace(pattern, "");
  }

  cleaned = cleaned
    .replace(/\(-?\d+\.\d+,\s*-?\d+\.\d+,\s*-?\d+\.\d+\)/g, "目标坐标")
    .replace(/[`*#_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned || cleaned.length < 3) {
    return { cleanFact: fallbackFact, hadTechnicalLeak: true };
  }

  return {
    cleanFact: cleaned.slice(0, 360),
    hadTechnicalLeak
  };
}
