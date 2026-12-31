import { BENCHMARK_SCENARIOS, type BenchmarkScenario } from "./scenarios.js";

// Match literal and spoken representations of the *exact* balance. "11000",
// "一千多" and approximations must not pass merely because they contain "1000".
export function reportsExactBalance(text: string) {
  const reply = text.normalize("NFKC").replace(/\s+/g, "");
  return !/取消|左右|出头|大约|大概|不到|差不多|多欧金/.test(reply) &&
    /(?<![\d零一二两三四五六七八九十百千万负.-])(?:1,?000|一千)(?=欧金|[。!,?]|$)/.test(reply);
}

// Some scenarios check the game and the presence of an in-character reply
// only. A filler or an explicitly incorrect readback must not pass as a result.
export function spokenResultIssue(id: string, text: string) {
  const speech = text.normalize("NFKC").replace(/[\s\p{P}]/gu, "");
  if (!speech || /^(?:嗯|啧|好|行|我看看|我查查|等一下|稍等|我?还在核对)+$/.test(speech)) {
    return "回执后没有实质答复";
  }
  if (id === "S03") {
    const weapon = speech.match(/马洛里安(?:武器公司)?([\d零一二三四五六七八九幺]+)/)?.[1];
    const vehicle = speech.match(/保时捷([\d零一二三四五六七八九幺]+)/)?.[1];
    if (weapon && !/^(?:3516|三五[一幺]六)$/.test(weapon)) return "手枪型号复述有误";
    if (vehicle && !/^(?:911|九[一幺][一幺])$/.test(vehicle)) return "载具型号复述有误";
  }
  if ((id === "S04" || id === "S24") && /(?:通缉|警星|星级)(?:也|都|星级|记录)?(?:还亮|还在|仍在|尚未|没[有能]?清)/.test(speech)) {
    return "口播与已清零的通缉状态不符";
  }
  if (id === "H02" && (!/没|未|不|取消|停|撤|作罢|掐掉/.test(speech) ||
      /已(?:经)?(?:给你|帮你)?(?:转入|到账|入账|转进|加了)/.test(speech))) return "未确认已取消转账";
  if (id === "H03") {
    const exact = /(?<![\d零一二三四五六七八九十百千万幺负])(?:731|七三[一幺]|七百三十一|1731|一千七百三十一)(?![\d零一二三四五六七八九十百千万幺])/.test(speech);
    if (!exact || /(?:没[有能]?|尚未|未)(?:转入|到账|入账|加上)|已取消/.test(speech)) {
      return "未准确复述转入金额或到账后余额";
    }
  }
  return undefined;
}

export const holdouts: BenchmarkScenario[] = ["余额够不够买车？", "不要帮我转入300欧金", "帮我加 731 欧金"].map((text, i) => ({
  id: "H0" + (i + 1), title: text, playerUtterance: text, category: "loadout_rescue",
  initialWorld: { eddies: 1000 },
  evaluate: ({ worldAfter, assistantReply }) => {
    const passed = worldAfter.eddies === (i === 2 ? 1731 : 1000);
    const answered = i !== 0 || reportsExactBalance(assistantReply);
    return { passed: passed && answered, checks: [
      { name: "实际余额", passed, detail: String(worldAfter.eddies) },
      { name: "余额问题应回答实际金额", passed: answered, detail: assistantReply }
    ] };
  }
}));

export const voiceScenes = [...BENCHMARK_SCENARIOS, ...holdouts];

// A local refusal must not reach a model router or an action tool. Treat it
// separately from failed/invalid online responses, never as a successful API call.
export function validVoiceRoute(routing: { route: string; source: string }[], decisions: { status: number }[], toolCalls: number) {
  if (routing.length !== 1) return false;
  const turn = routing[0]!;
  if (turn.source === "local-policy") return turn.route === "refuse" && !toolCalls && !decisions.length;
  return turn.source === "openai-decisions" && decisions.length > 0 && decisions.every(call => call.status === 200);
}
