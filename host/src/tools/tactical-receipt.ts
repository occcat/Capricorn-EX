import { CYBERPUNK_CODEX } from "../codex/cyberpunk-codex.js";
import { TacticalReceiptSchema, type TacticalCall } from "../schema/contracts.js";

const labels = {
  blind: "义眼致盲", jamWeapon: "武器卡壳", cyberMalfunction: "义体干扰", collapse: "非致命击倒",
  electrocute: "感电", burn: "过热", clearTimeDilation: "恢复正常流速"
};

// A separate payout must not be released on the strength of an unrelated
// success (e.g. moving the player when no enemies were hit).
export function requiredTactics(order: string) {
  const required: TacticalCall["kind"][] = [];
  if (/(?:用|放|开|启|释放)黑墙(?!网关芯片|冲锋枪)|黑墙(?:脉冲|把|抹除|清(?:掉|除))/.test(order)) required.push("blackwall");
  if (/关闭|关掉|瘫痪|黑掉|禁用/.test(order)) {
    if (/摄像头|摄像机|监控/.test(order)) required.push("camera");
    if (/炮塔/.test(order)) required.push("turret");
  }
  if (required.length && /折跃|瞬移|传送/.test(order)) required.push("teleport");
  return required;
}

// Summarize submitted requests, not confirmed world state. Names come from
// the catalogue, never a script, arbitrary IPC string or a model prediction.
export function tacticalSubject(data: unknown, required: readonly TacticalCall["kind"][] = []) {
  const calls = TacticalReceiptSchema.safeParse(data);
  if (!calls.success || required.some(kind => !calls.data.some(item => item.kind === kind))) return;
  const phrases = new Map<string, number>();
  for (const call of calls.data) {
    const label = describeCall(call);
    if (!label) return;
    phrases.set(label, (phrases.get(label) ?? 0) + (call.kind === "blackwall" ? call.count : 1));
  }
  const text = [...phrases].map(([label, n]) => n > 1 ? n + " 次" + label : label).join("、");
  return text.length <= 100 ? text : undefined;
}

function describeCall(call: TacticalCall) {
  switch (call.kind) {
    case "camera": return "关闭摄像头 " + call.count + " 台";
    case "turret": return "关闭炮塔 " + call.count + " 台";
    case "devices": return "关闭安防设备 " + call.count + " 台";
    case "blackwall": return "黑墙打击";
    case "setTimeDilation": return "时间流速调至 " + Number((call.value * 100).toFixed(2)) + "%";
    case "setEnemyHpPercent": return "敌方血量调至 " + call.value + "%";
    case "heal": return "生命值恢复至 " + call.value + "%";
    case "setWanted": return "通缉调至 " + call.value + " 星";
    case "teleportBehind": return "折跃到目标身后 " + call.value + " 米";
    case "teleport": {
      const landmark = CYBERPUNK_CODEX.find(item => item.category === "landmark" &&
        item.coords?.x === call.x && item.coords.y === call.y && item.coords.z === call.z);
      return landmark && "折跃到" + landmark.nameZh;
    }
    case "setWeather": {
      const weather = CYBERPUNK_CODEX.find(item => item.category === "weather" && item.id === call.id);
      return weather && "天气切换为" + weather.nameZh;
    }
    default: return labels[call.kind];
  }
}
