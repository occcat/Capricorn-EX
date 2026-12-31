export type CodexCategory = "weapon" | "cyberware" | "consumable" | "vehicle" | "landmark" | "weather" | "quest_fact";

export interface CodexEntry {
  id: string;
  category: CodexCategory;
  nameZh: string;
  nameEn: string;
  aliases: readonly string[];
  description: string;
  coords?: { x: number; y: number; z: number };
}

export const CYBERPUNK_CODEX: readonly CodexEntry[] = [
  {
    id: "Items.Preset_Katana_Saburo",
    category: "weapon",
    nameZh: "觉",
    nameEn: "Satori",
    aliases: ["觉", "satori", "荒坂三郎武士刀", "荒坂三郎的武士刀", "暴击武士刀", "武士刀"],
    description: "荒坂三郎随身佩带的不朽武士刀，具备极高的暴击伤害加成。"
  },
  {
    id: "Items.Preset_Katana_Wakako",
    category: "weapon",
    nameZh: "尽忠丸",
    nameEn: "Byakko",
    aliases: ["尽忠丸", "白虎", "byakko", "和歌子武士刀", "和歌子的武士刀", "攻速武士刀"],
    description: "冈田和歌子赠予的不朽武士刀，击杀后可连续跃进高速连斩。"
  },
  {
    id: "Items.Preset_Silverhand_3516",
    category: "weapon",
    nameZh: "马洛里安武器公司 3516",
    nameEn: "Malorian Arms 3516",
    aliases: ["3516", "强尼手枪", "银手手枪", "马洛里安", "malorian"],
    description: "强尼·银手标志性的定制大口径动能手枪，近战附带火焰喷射。"
  },
  {
    id: "Items.Preset_Overture_Cassidy",
    category: "weapon",
    nameZh: "大赦",
    nameEn: "Amnesty",
    aliases: ["大赦", "amnesty", "左轮", "卡西迪左轮"],
    description: "阿德卡多神枪手卡西迪的不朽左轮手枪，拔枪极快。"
  },
  {
    id: "Items.Preset_Carnage_Mox",
    category: "weapon",
    nameZh: "莫克斯",
    nameEn: "Mox",
    aliases: ["莫克斯", "mox", "朱迪霰弹枪", "霰弹枪"],
    description: "朱迪留在公寓的定制不朽屠杀霰弹枪。"
  },
  {
    id: "Items.Preset_Borg4a_HauntedGun",
    category: "weapon",
    nameZh: "厄瑞玻斯",
    nameEn: "Erebus",
    aliases: ["厄瑞玻斯", "erebus", "黑墙冲锋枪", "黑墙武器", "黑墙枪"],
    description: "神舆地堡深处锻造的黑墙不朽动力冲锋枪，弹丸裹挟黑墙数据洪流，可直接撕裂重伤敌对目标。"
  },
  {
    id: "Items.AdvancedSandevistanApogeePlusPlus",
    category: "cyberware",
    nameZh: "军用科技「远地点」斯安威斯坦",
    nameEn: "Militech Apogee Sandevistan",
    aliases: ["远地点", "斯安威斯坦", "沙德威斯坦", "sandevistan", "apogee", "时停义体"],
    description: "大卫·马丁内斯同款军用原型级神经加速操作系统，可随时开关时间延缓。"
  },
  {
    id: "Items.HauntedCyberdeck_Legendary",
    category: "cyberware",
    nameZh: "军用科技「篇章」Mk.6",
    nameEn: "Militech Canto Mk.6",
    aliases: ["篇章", "篇章mk6", "canto", "militech canto", "黑墙接入仓", "黑墙义体", "军用科技篇章"],
    description: "封印着黑墙彼岸流窜意识碎片的军用科技实验型网络接入仓，可引导黑墙网关协议烧穿敌方神经回路。"
  },
  {
    id: "Items.BlackWallProgram",
    category: "cyberware",
    nameZh: "黑墙网关芯片",
    nameEn: "Blackwall Gateway",
    aliases: ["黑墙网关", "黑墙芯片", "blackwall gateway", "黑墙快速破解"],
    description: "军用科技黑墙网关快速破解底层协议芯片，可在局部战区掀起连锁黑墙突触脉冲。"
  },
  {
    id: "Items.FirstAidWhiffV2",
    category: "consumable",
    nameZh: "倾力治 Mk.3",
    nameEn: "MaxDoc Mk.3",
    aliases: ["倾力治", "回血药", "血药", "maxdoc", "急救吸入器"],
    description: "高浓度瞬时吸入式医疗恢复剂。"
  },
  {
    id: "Vehicle.v_sport1_rayfield_caliburn_player",
    category: "vehicle",
    nameZh: "雷菲尔德「石中剑」",
    nameEn: "Rayfield Caliburn",
    aliases: ["石中剑", "caliburn", "雷菲尔德", "超跑", "跑车"],
    description: "夜之城极速最高的顶级超跑，搭载水晶球全景座舱。"
  },
  {
    id: "Vehicle.v_sport1_quadra_turbo_r_player",
    category: "vehicle",
    nameZh: "古德拉 Turbo-R V-Tech",
    nameEn: "Quadra Turbo-R V-Tech",
    aliases: ["古德拉", "v-tech", "turbor", "肌肉车", "宣传片跑车"],
    description: "夜之城街头最具代表性的改装宽体肌肉跑车。"
  },
  {
    id: "Vehicle.v_sport2_porsche_911turbo_player",
    category: "vehicle",
    nameZh: "保时捷 911 Turbo (930)",
    nameEn: "Porsche 911 Turbo",
    aliases: ["保时捷", "911", "porsche", "银手跑车"],
    description: "1977 年款经典改装保时捷 911。"
  },
  {
    id: "Vehicle.v_sportbike1_yaiba_kusanagi_player",
    category: "vehicle",
    nameZh: "刃「草薙 CT-3X」",
    nameEn: "Yaiba Kusanagi CT-3X",
    aliases: ["草薙", "摩托", "机车", "阿基拉摩托", "kusanagi", "yaiba"],
    description: "鲜红涂装的高速赛博街车摩托，操控极其灵巧。"
  },
  {
    id: "landmark.afterlife",
    category: "landmark",
    nameZh: "来生酒吧",
    nameEn: "Afterlife Bar",
    aliases: ["来生", "来生酒吧", "afterlife", "罗格酒吧"],
    description: "沃森区小唐人街传奇佣兵聚集地。",
    coords: { x: -1425.2, y: 1034.6, z: 16.9 }
  },
  {
    id: "landmark.v_apartment_h10",
    category: "landmark",
    nameZh: "V 的超级摩天楼 H10 公寓",
    nameEn: "V's Megabuilding H10 Apartment",
    aliases: ["公寓", "回家", "h10", "v的公寓", "摩天楼公寓"],
    description: "沃森区小唐人街 H10 号超级摩天楼顶层公寓。",
    coords: { x: -1382.5, y: 1271.4, z: 123.1 }
  },
  {
    id: "landmark.arasaka_plaza",
    category: "landmark",
    nameZh: "荒坂塔纪念广场",
    nameEn: "Arasaka Tower Memorial Plaza",
    aliases: ["荒坂塔", "公司广场", "arasaka", "市政中心"],
    description: "市政中心公司广场核心地带，荒坂夜之城总部塔下。",
    coords: { x: -1586.4, y: -294.2, z: 8.2 }
  },
  {
    id: "landmark.viktor_clinic",
    category: "landmark",
    nameZh: "老维的义体诊所",
    nameEn: "Viktor Vektor's Clinic",
    aliases: ["老维", "维克多", "义体诊所", "viktor"],
    description: "小唐人街米丝蒂通灵屋后巷的维克多诊所。",
    coords: { x: -1547.8, y: 1227.3, z: 19.1 }
  },
  {
    id: "landmark.dogtown_gate",
    category: "landmark",
    nameZh: "太平洲狗镇入口",
    nameEn: "Dogtown Stadium Gate",
    aliases: ["狗镇", "太平洲", "dogtown", "体育场"],
    description: "汉森上校盘踞的狗镇警戒检查站大门前。",
    coords: { x: -2172.0, y: -2514.5, z: 27.6 }
  },
  {
    id: "24h_weather_sunny",
    category: "weather",
    nameZh: "晴朗霓虹",
    nameEn: "Sunny",
    aliases: ["晴天", "晴朗", "天晴", "sunny", "clear"],
    description: "通透晴朗的加州阳光天气。"
  },
  {
    id: "24h_weather_rain",
    category: "weather",
    nameZh: "赛博夜雨",
    nameEn: "Rain",
    aliases: ["下雨", "雨天", "夜雨", "rain"],
    description: "潮湿反光的夜之城降雨天气。"
  },
  {
    id: "24h_weather_toxic_rain",
    category: "weather",
    nameZh: "酸雨黄色雾霾",
    nameEn: "Toxic Rain",
    aliases: ["酸雨", "毒雨", "toxic"],
    description: "高污染工业酸雨氛围。"
  },
  {
    id: "24h_weather_sandstorm",
    category: "weather",
    nameZh: "恶土沙尘暴",
    nameEn: "Sandstorm",
    aliases: ["沙尘暴", "黄沙", "sandstorm"],
    description: "席卷城区的橙红沙尘暴。"
  },
  {
    id: "capricorn_sync_stage",
    category: "quest_fact",
    nameZh: "摩羯神经同步阶段标记",
    nameEn: "Capricorn Neural Sync Fact",
    aliases: ["同步率", "摩羯阶段", "capricorn_sync_stage"],
    description: "记录宿主与摩羯芯片在当前存档内的同步默契层级（0..5）。"
  },
  {
    id: "sq032_johnny_friend",
    category: "quest_fact",
    nameZh: "油田隐藏结局好感事实",
    nameEn: "Johnny Oilfield Bond Fact",
    aliases: ["隐藏结局", "单挑荒坂塔", "油田好感", "sq032_johnny_friend"],
    description: "控制《以父之名 / 插管》后单闯荒坂塔隐藏路线解锁状态（0 或 1）。"
  }
];

export const SAFE_QUEST_FACTS = new Set(
  CYBERPUNK_CODEX.filter((entry) => entry.category === "quest_fact").map((entry) => entry.id)
);

export function searchCyberpunkCodex(query: string, category?: CodexCategory): CodexEntry[] {
  const normalized = query.trim().toLowerCase();
  const pool = category
    ? CYBERPUNK_CODEX.filter((entry) => entry.category === category)
    : CYBERPUNK_CODEX;

  if (!normalized) return [...pool];

  const scored = pool.flatMap((entry) => {
    const haystack = [entry.id, entry.nameZh, entry.nameEn, entry.description, ...entry.aliases]
      .join(" ")
      .toLowerCase();
    const exactAlias = entry.aliases.some((alias) => alias.toLowerCase() === normalized) ||
      entry.nameZh.toLowerCase() === normalized ||
      entry.nameEn.toLowerCase() === normalized ||
      entry.id.toLowerCase() === normalized;
    if (exactAlias) return [{ entry, score: 100 }];
    if (entry.nameZh.length >= 2 && normalized.includes(entry.nameZh)) return [{ entry, score: 95 }];
    const specific = entry.aliases.filter(alias => alias.length >= 2 &&
      normalized.includes(alias.toLowerCase())).map(alias => alias.length);
    if (specific.length) return [{ entry, score: 60 + Math.min(30, Math.max(...specific)) }];
    const hit =
      haystack.includes(normalized) ||
      entry.aliases.some((alias) => normalized.includes(alias.toLowerCase()));
    return hit ? [{ entry, score: 50 }] : [];
  });

  scored.sort((left, right) => right.score - left.score);
  return scored.map((item) => item.entry);
}

export function resolveCodexIdOrDirect(
  query: string,
  category: CodexCategory,
  requiredPrefix?: string
): CodexEntry | { id: string; nameZh: string } | null {
  const hit = searchCyberpunkCodex(query, category)[0];
  if (hit) return hit;
  const trimmed = query.trim();
  if (requiredPrefix && trimmed.startsWith(requiredPrefix) && /^[A-Za-z0-9_.-]+$/.test(trimmed)) {
    return { id: trimmed, nameZh: trimmed };
  }
  return null;
}
