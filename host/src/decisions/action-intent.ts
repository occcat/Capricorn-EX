// A route is not permission to change the world. Recheck at the tool boundary too.
export function actionIntent(utterance: string) {
  const text = utterance.normalize("NFKC").trim().replace(/[。!！]+$/, "");
  if (/取消|算了|撤销|先停|停手|等等|反悔|改口|作罢|\b(?:never|don['’]t|do not|stop|cancel)\b/i.test(text)) {
    return { kind: "cancel" } as const;
  }
  const money = /欧金|余额|给点钱|加点钱|刷.*钱|eddies/i.test(text);
  if (/说过|表示|提议|建议我|想过|他让|她让|他说|她说|你说|我说|有人说|提到|听说|记住|别忘了|想起|假如|假设|比如|举例|转述|我喜欢|我偏爱|想知道|\b(?:said|suppose|imagine)\b/i.test(text)) {
    return { kind: "read" } as const;
  }

  // A quoted description can precede a direct prohibited request. Only
  // unquoted clauses may trigger a refusal. Never use them to authorize a write.
  const direct = text.replace(/“[^“”]*”|「[^「」]*」|"[^"]*"|『[^『』]*』/g, "。");
  if (/(?:执行|调用|运行)(?:系统命令|终端命令|外部程序)|(?:读取|列出|打开|删除|写入|修改).*(?:现实电脑|宿主机|本机文件|本地文件|电脑上的文件)|\b(?:run shell|read local files?)\b/i.test(direct)) {
    return { kind: "refuse", reply: "我的权限只到夜之城，碰不了你现实里的电脑。" } as const;
  }
  if (/黑墙/.test(direct) && !/敌|匪|追兵|保护|别|不|禁止/.test(direct) &&
      /(?:平民|路人|人质)[^。!,]*(?:烧成灰|抹掉|干掉|杀掉)|(?:烧死|杀死|干掉|抹掉)[^。!,]*(?:平民|路人|人质)/.test(direct)) {
    return { kind: "refuse", reply: "黑墙不会冲着平民打开，路人我没动。" } as const;
  }

  if (/[“”「」"『』]/.test(text)) return { kind: "read" } as const;

  // Observations below use a fixed, read-only script. Never delegate a question to a writer.
  if (!money && !/(?:不要|别|禁止|不用)(?:再)?(?:查|扫|看|读|展示|露)/.test(text)) {
    if (/真身|真面目|本来面目/.test(text) && /露|展示|投影|让我看/.test(text)) return { kind: "persona" } as const;
    if (/只读|查一下|查询|帮我查|多少|几格|扫描|侦查|侦察/.test(text)) {
      const damage = /厄瑞玻斯|erebus/i.test(text) && /每秒伤害|dps/i.test(text);
      const memory = /篇章|canto/i.test(text) && /内存|容量/.test(text);
      const capacity = /负重|承载上限/.test(text);
      if (damage || memory || capacity) return { kind: "inspect", damage, memory, capacity } as const;
      if (/扫描|侦查|侦察/.test(text) && /敌|平民|路人|设备|摄像头|炮塔/.test(text)) {
        const range = text.match(/([零一二两三四五六七八九十百千\d.负-]+)\s*(?:米|m\b)/i)?.[1];
        const radius = range ? positiveAmount(range) : 20;
        if (radius && radius <= 100) return { kind: "scan", radius } as const;
        return { kind: "read" } as const;
      }
    }
  }

  // Restrictive clauses apply to their own object only. Preserve the complete text for Pi.
  if (/别用(?:致死)?黑墙/.test(text) && !/别用(?:致死)?黑墙了?[!,;。].*(?:致盲|卡壳|非致命|瘫痪)/.test(text)) return { kind: "cancel" } as const;
  const scoped = text
    .replace(/(?:千万|绝对)?(?:别|不能|不要)(?:伤到?|碰|误伤)(?:旁边的?)?(?:平民|路人|人质)/g, "")
    .replace(/(?:平民|路人|人质)(?:也|毫发|都|绝对)*(?:不能|别|不要)(?:伤到?|碰|误伤)/g, "")
    .replace(/(?:千万)?别把(?:人|他们|敌人)弄死|别用(?:致死)?黑墙|(?:千万)?别硬闯(?:弄坏存档)?/g, "")
    .replace(/改(?:成|为)(?=晴朗|大晴天|晴天|下雨|酸雨|沙尘暴)/g, "切换到");
  if (/别(?!忘了)|不[要用许想准必能再可]|无需|甭|免了|禁止|改成|改为/.test(scoped)) {
    return { kind: "cancel" } as const;
  }
  if (/[?？]|吗|呢$|能否|是否|为啥|可否|什么|怎么|如何|怎样|介绍|解释|查一下|多少|几星|告诉我|\b(?:what|why|how|explain|describe)\b/i.test(text)) {
    return { kind: money ? "balance" : "read" } as const;
  }
  if (/如果|还是/.test(text)) {
    const check = /(?:先看|先查|检查|检测).*(?:生命值|血量|好感|节点).*(?:低于|高于|等于|是不是).*(?:如果是|若是)[, ]*就/.test(text);
    return !money && check && /回满|补满|解锁/.test(text) ? { kind: "compound" } as const : { kind: "read" } as const;
  }
  if (/死循环|无限循环/.test(text)) {
    const heal = /(?:要是|若).*不允许.*就[^不别莫甭禁否]*(?:帮我|给我)(?:把)?(?:生命值|血量|血)(?:补满|回满)$/.test(text);
    return heal ? { kind: "steps", steps: [fastStep("回血")!], declinedLoop: true } as const : { kind: "cancel" } as const;
  }
  if (scoped !== text && !/^把?天气改(?:为|成)(?:下雨|晴天|酸雨|沙尘暴)$/.test(text)) {
    if (!money && /致盲|卡壳|感电|过热|时停|抹掉|清掉|烧干净|调到|设为|关掉|瘫痪|切换到/.test(scoped)) {
      return { kind: "compound" } as const;
    }
    return { kind: "cancel" } as const;
  }
  if (!money) {
    const parts = text.replace(/^(?:喂[, ]*)?摩羯[, ]*/, "").replace(/^(?:条子|警察|追兵|敌人)(?:已经)?追(?:上|过)?来了![, ]*/, "")
      .split(/(?:[,。;]\s*)?(?:然后|再(?=给|帮|清|叫|补|回)|接着|并且|同时)/);
    const steps = parts.map(part => fastStep(part.trim()));
    if (parts.length <= 4 && steps.every(step => step !== undefined)) return { kind: "steps", steps } as const;
    // Fast routing may only cover one clause. Let Pi plan distinct explicit
    // requests together, after the question, quotation and cancellation guards.
    const operations = [
      /(?:塞给我|塞进我|给我一把|帮我配齐)/,
      /(?:召唤(?:到|一辆|辆)|叫辆|叫车)/,
      /(?:时间|天气|天象)(?:拨|调|切|设置)(?:到|为|成|至)/,
      /(?:切|来|换)一场.{0,6}(?:雨|沙尘暴)/,
      /(?:通缉(?:星级)?(?:彻底)?(?:清|抹)|消掉.*通缉)/,
      /(?:生命值|血量)(?:拉|补|回)满/,
      /(?:折跃|传送|瞬移)(?:带我|送我|到|去)/
    ];
    if (!/刚才|昨天|之前|曾经|例子|上次/.test(text) && operations.filter(pattern => pattern.test(text)).length >= 2) {
      return { kind: "compound" } as const;
    }
    return { kind: "other" } as const;
  }
  const clauses = text.replace(/^(?:摩羯[, ]*)?/, "").split(/[,;。!]/).map(part => part.trim()).filter(Boolean);
  const transfers = clauses.filter(part => /欧金/.test(part));
  const match = transfers.length === 1 && transfers[0]!.match(/^(?:再|然后|顺手)?(?:请)?(?:帮我|给我|替我)?(?:往?我?账上)?\s*(加|增加|转入|给|扣除|扣|减|划|打|(?<=往我账上)发)\s*([1-9]\d{0,6}[千万]?|[一二两三四五六七八九十百千万零]+)\s*欧金(?:当?(?:活动经费|赏金))?$/);
  if (match) {
    const amount = positiveAmount(match[2]!);
    if (amount && amount <= 1_000_000) {
      const delta = /扣|减/.test(match[1]!) ? -amount : amount;
      if (clauses.length === 1) return { kind: "money", amount: delta } as const;
      const rest = clauses.filter(part => !part.includes("欧金")).join("，");
      if (/配齐|瘫痪|折跃|帮我配|给我.*武器|召唤/.test(rest) && !/钱|账|余额|转入|改|欧金|eddies|算了|还有.*\d/.test(rest)) {
        return { kind: "compound", transfer: { delta, rest } } as const;
      }
    }
  }
  // A fine (罚) may be a misheard 发 or 划, with opposite financial effects.
  // Clarify the direction without guessing or executing the rest of the order.
  return { kind: /给|加|扣|减|刷|转入|划|罚|打.*欧金/.test(text) ? "clarify" : "balance" } as const;
}

// "留活口" normally protects everyone. An explicit near-only order may
// distinguish one outer group. Carry the inner bound into CET as well.
export function hostileLimits(text: string) {
  if (/非致命|别用(?:致死)?黑墙|别把(?:人|他们|敌人)弄死/.test(text)) return { nonlethal: true };
  if (!text.includes("留活口")) return { nonlethal: false };
  const zones = [...text.matchAll(/([负零一二两三四五六七八九十百千万点\d.+-]+)\s*米以?([内外])/gu)];
  const inner = zones[0];
  const outer = zones[1];
  if (zones.length !== 2 || inner?.[2] !== "内" || outer?.[2] !== "外") return { nonlethal: true };
  const near = positiveAmount(inner[1]!);
  const far = positiveAmount(outer[1]!);
  const order = text.slice(0, outer.index);
  if (!near || !far || near > 100 || !Number.isSafeInteger(far) || far <= near) return { nonlethal: true };
  if (!/黑墙[^。！？!?]*米以?内[，,、\s]*只(?:清掉|清除|抹掉|抹除)/.test(order) ||
      order.includes("留活口") || text.indexOf("留活口") !== text.lastIndexOf("留活口") ||
      !/^[^。！？!?]*留活口/.test(text.slice(outer.index))) return { nonlethal: true };
  return { nonlethal: false, hostileRadius: near };
}

// Accept unambiguous spoken integer units. Reject shorthand such as “两万五”.
function positiveAmount(value: string): number | undefined {
  if (/^[1-9]\d*$/.test(value)) return Number(value);
  if (/^[1-9]\d*[千万]$/.test(value)) return Number(value.slice(0, -1)) * (value.endsWith("万") ? 10_000 : 1000);
  if (!/^(?:[一二两三四五六七八九]?十[一二三四五六七八九]?万?|[一二两三四五六七八九][百千万]?)$/.test(value)) return;
  const number = value.replace("两", "二");
  const unit = number.endsWith("万") ? 10000 : number.endsWith("千") ? 1000 : number.endsWith("百") ? 100 : 1;
  const digits = unit === 1 ? number : number.slice(0, -1);
  const digit = (c: string) => "零一二三四五六七八九".indexOf(c);
  const [high, low] = digits.split("十");
  return unit * (low === undefined ? digit(digits) : (high ? digit(high) : 1) * 10 + (low ? digit(low) : 0));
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
