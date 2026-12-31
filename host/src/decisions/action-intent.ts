// A route is not permission to change the world. Recheck at the tool boundary too.
export function actionIntent(utterance: string) {
  const text = utterance.normalize("NFKC").trim().replace(/[。!！]+$/, "");
  if (/别(?!忘了)|不[要用许想准必能够再可]|无需|甭|免了|停手|禁止|取消|算了|改成|改为|撤销|先停|\b(?:never|don['’]t|do not|stop|cancel)\b/i.test(text)) {
    return { kind: "cancel" } as const;
  }
  const money = /欧金|余额|给点钱|加点钱|刷.*钱|eddies/i.test(text);
  if (/说过|表示|提议|建议我|告诉我|想过|他让|她让|他说|她说|你说|我说|有人说|提到|听说|记住|别忘了|想起|如果|假如|假设|比如|举例|转述|[“”「」"『』]|我喜欢|我偏爱|想知道|\b(?:said|suppose|imagine)\b/i.test(text)) {
    return { kind: "read" } as const;
  }
  if (/[?？]|吗|呢$|能否|是否|为啥|可否|什么|怎么|如何|怎样|介绍|解释|查一下|多少|几星|还是|\b(?:what|why|how|explain|describe)\b/i.test(text)) {
    return { kind: money ? "balance" : "read" } as const;
  }
  if (!money) {
    const parts = text.replace(/^(?:喂[, ]*)?摩羯[, ]*/, "").replace(/^(?:条子|警察|追兵|敌人)(?:已经)?追(?:上|过)?来了![, ]*/, "")
      .split(/(?:[,。;]\s*)?(?:然后|再(?=给|帮|清|叫|补|回)|接着|并且|同时)/);
    const steps = parts.map(part => fastStep(part.trim()));
    if (parts.length <= 4 && steps.every(step => step !== undefined)) return { kind: "steps", steps } as const;
    return { kind: "other" } as const;
  }
  const match = text.match(/^(?:摩羯[, ]*)?(?:请)?(?:帮我|给我|替我)?\s*(加|增加|转入|给|扣除|扣|减)\s*([1-9]\d{0,6})\s*欧金$/);
  if (match && Number(match[2]) <= 1_000_000) {
    return { kind: "money", amount: Number(match[2]) * (/扣|减/.test(match[1]!) ? -1 : 1) } as const;
  }
  return { kind: /给|加|扣|减|刷|转入/.test(text) ? "clarify" : "balance" } as const;
}

// Recognize the entire request before allowing the first write in a sequence.
function fastStep(part: string): { tool: string; args: Record<string, unknown>; label: string } | undefined {
  const text = part.replace(/\s+/g, "").replace(/^(?:请|先|立刻|马上)*(?:帮我|替我)?/, "").replace(/(?:一下|吧)$/, "");
  if (/^(?:(?:把)?(?:NCPD)?通缉(?:星级)?(?:清掉|清零|清空|消掉|抹掉)|(?:清|清掉|清除|清空|消除|抹掉)(?:NCPD)?通缉(?:星级)?|消星)(?:,我(?:最|很|真)?讨厌(?:警察|条子|追兵|通缉)了?)?$/i.test(text)) {
    return { tool: "cp2077_set_wanted_level", args: { stars: 0 }, label: "清通缉" };
  }
  if (/^(?:给我)?(?:回血|补血|加满血|治疗|把血加满)$/.test(text)) {
    return { tool: "cp2077_modify_vital", args: { healthPercent: 100, restoreStamina: true }, label: "回血" };
  }
  if (/^(?:给我)?(?:叫|召唤|来)(?:一?辆)?(?:车|(?:石中剑|草薙|保时捷(?:911)?)车?)$/.test(text)) {
    return { tool: "cp2077_spawn_vehicle", args: { vehicle: text }, label: "叫车" };
  }
  const weather = text.match(/^(?:把)?(?:天气)?(?:改|调|切换|换|切|来)(?:成|到|为|一?场)?(下雨|晴天|酸雨|沙尘暴)$/)?.[1];
  if (weather) return { tool: "cp2077_set_time_weather", args: { weather }, label: "天气" };
  const item = text.match(/^(?:给我?(?:背包里塞)?|来|塞|刷|配)(?:一?[把个件套])?(?:趁手的)?(刀|武士刀|觉|尽忠丸|3516|远地点|斯安威斯坦|篇章|厄瑞玻斯|黑墙网关|黑墙芯片|黑墙接入仓|黑墙冲锋枪)$/)?.[1];
  if (item) return { tool: "cp2077_give_item", args: { item: item === "刀" ? "武士刀" : item, quantity: 1 }, label: "装备" + item };
  const pulse = text.match(/^(?:释放|施放|发动|开启|激活|触发|放个|使用|来一发|fire|activate|trigger|use|launch)?(?:黑墙(?:网关)?脉冲|blackwallpulse)(?:(\d{1,2})(?:米|m))?$/i);
  if (pulse) {
    const radiusMeters = Number(pulse[1] ?? 20);
    if (radiusMeters >= 5 && radiusMeters <= 50) return { tool: "cp2077_blackwall_pulse", args: { radiusMeters }, label: "黑墙脉冲" };
  }
}
