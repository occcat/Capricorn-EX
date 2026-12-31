---
name: cet-lua-codemode
description: Cyberpunk 2077 CET Lua Code Mode (cp2077_lua_codemode) 复合战术编排参考：使用 capri.* 沙箱 API 一次完成多步连招、周围敌人/平民/安防设备扫描筛选、RED4 异常状态注入（致盲/武器卡壳/义体故障/系统崩溃/感电/燃烧/黑墙网关）、摄像头与炮塔瘫痪、斯安威斯坦时间延缓（时停）、敌方精准血量控制、瞬移背刺、只读 TweakDB:GetFlat 检视及黑墙双层安全防火墙规范（triggers: lua codemode, capri, combo, stealth, backstab, time dilation, sandevistan, status effect, camera, turret, TweakDB, quest fact, 复合战术, 时停, 背刺, 潜行清场, 非致命制服, 瘫痪摄像头）。
---

# CET Lua Code Mode 战术编排指南（`skill://capricorn-ex/cet-lua-codemode/SKILL.md`）

本技能提供 `cp2077_lua_codemode` 沙箱脚本的完整 `capri.*` 辅助接口、原生 RED4 精确常量与 TweakDB 键表、黑墙双层安全防火墙红线与复合战术范例，确保**单次脚本零试错一步到位**（避免拆成多次探测脚本）。

## 1. 工具选型：固定原子工具 vs `cp2077_lua_codemode`

- **单步确定性动作优先用固定工具**：`cp2077_get_player_state`（读状态与 `protocolSwitches.allowBlackwall`）、`cp2077_lookup_codex`、`cp2077_give_item`、`cp2077_spawn_vehicle`、`cp2077_modify_vital`、`cp2077_add_eddies`、`cp2077_set_wanted_level`、`cp2077_set_time_weather`、`cp2077_teleport`、`cp2077_quest_fact`（仅白名单节点）、`cp2077_hud_cue`、`cp2077_blackwall_pulse`。
- **复合编排与精细控制用一次 `cp2077_lua_codemode` 一气呵成**：
  1. 多步连招（如「瘫痪摄像头 + 敌群致盲/卡壳 + 斯安威斯坦时停 + 瞬移敌后」「黑墙清场 + 瘫安防 + 发赏金 + 折跃地标」）；
  2. 群体筛选与条件逻辑（按距离 `maxDist`、`maxHealth` 头目识别、`capri.lookAt()` 准星目标、设备 `"camera"` vs `"turret"`）；
  3. 精细敌方血量控制（`capri.setEnemyHpPercent`）、时间流速（`capri.setTimeDilation` / `capri.clearTimeDilation`）、背刺瞬移（`capri.teleportBehind`）；
  4. 只读 TweakDB 引擎参数检视（`capri.getTweak(flatKey)`）或非白名单任务节点只读检视（`capri.getFact(factName)`）。

## 2. `capri.*` 战术辅助 API 完整速查表

- **NPC 实体表**：`{ entityId: number, name: string, archetype: string, isHostile: boolean, isDead: boolean, healthPercent: number, maxHealth: number, position: { x, y, z }, forward: { x, y, z }, statusEffects: string[] }`（接收 `target` 的函数均支持传实体表或 `entityId`）。
- **安防设备表**：`{ entityId: number, name: string, kind: string, active: boolean, jammed: boolean, position: { x, y, z } }`（`kind` 为 `"camera"` 或 `"turret"`）。
- **存活扫描约定**：`capri.npcs(r)` 与 `capri.enemies(r)` 底层均只返回**当前仍存活未倒地**的目标；敌人一旦被 `capri.blackwall` 抹除或被 `capri.collapse` 击倒，会立即从后续 `capri.npcs()` / `capri.enemies()` 结果中移除，**无需反复补发脚本寻找已倒地目标**。

| 分类 | 精确函数签名与返回值 | 行为说明 |
| :--- | :--- | :--- |
| **日志与宿主** | `capri.log(...)` / `print(...)` | 向沙箱返回日志追加调试文本。 |
| | `capri.player() -> userdata \| table \| nil` | 获取宿主玩家实体（可用于 `player:GetEntityID()`）。 |
| | `capri.pos() -> { x, y, z }` | 获取宿主三维坐标。 |
| | `capri.distance(a, b?) -> number` | 计算两点或两实体距离（米），省略 `b` 默认距宿主距离。 |
| | `capri.lookAt() -> table \| nil` | 直接返回准星锁定的游戏实体，可直接传给 `capri.teleportBehind`。没有锁定时返回 `nil`，此时跳过位移，不能擅自改用附近其他目标。 |
| **战场扫描** | `capri.npcs(maxDist?) -> table[]` | 返回 `maxDist` 米内（默认 50m）存活未倒地的 NPC 列表。 |
| | `capri.enemies(maxDist?) -> table[]` | **仅返回 `maxDist` 米内存活且 `isHostile == true` 的敌对目标（自动排除平民，战斗首选）**。 |
| | `capri.hostileGroup(faction, count, maxDist?, role?) -> table[]` | 按中文帮派和明确人数筛选范围内的存活敌人。第四项可指定「忍者」「狙击手」「头目」。忍者、狙击手由角色原型识别，头目也接受明确头衔。其他岗位值拒绝匹配。「打手」「劫匪」等泛称应省略岗位。支持乱刀会、荒坂、虎爪帮、漩涡帮、六街帮、瓦伦蒂诺帮和清道夫。只在未指定距离时使用默认 20 米。明确要求范围内全体且未限定人数时传 `count=nil` 并提供距离。人数不符或阵营不明返回空表，此时不得扩大范围或改用范围攻击。 |
| | `capri.hostileLeader(faction, maxDist?) -> entity/nil` | 在指定阵营及范围内，以角色原型或明确头衔找到唯一存活敌对头目。无匹配或多个候选返回 nil。不能用最高血量、距离或列表顺序推断。 |
| | `capri.blackwallGroup(faction, count, maxDist?, role?) -> number` | 仅限明确授权的整组致死黑墙，筛选条件同上。返回目标数，未命中、锁闭或某一步未确认返回 0，禁止重放。 |
| | `capri.civilians(maxDist?) -> table[]` | 仅返回 `maxDist` 米内存活且 `isHostile == false` 的平民列表。 |
| | `capri.devices(maxDist?) -> table[]` | 返回 `maxDist` 米内监控摄像头、自动炮塔等安防设备列表。 |
| **黑墙协议** | `capri.blackwall(targetOrRadius?) -> number` | **始终返回清除敌对人数 `number`（注意：单目标成功返回数字 `1` 而非布尔 `true`，切勿写 `== true`；应判断 `> 0`）**。传半径或省略（默认 20m）时清除范围内所有敌对目标并严格保护平民；传单个目标时仅对敌对目标施加黑墙抹除（平民返回 `0`）。 |
| **状态效果** | `capri.applyEffect(targetOrId, effectId) -> boolean` | 施加原生 `BaseStatusEffect.*` 状态效果。 |
| | `capri.collapse(target) -> boolean` | 施加 `BaseStatusEffect.SystemCollapse`（系统崩溃：无声非致命休克击倒）。 |
| | `capri.blind(target) -> boolean` | 施加 `BaseStatusEffect.Blind`（重启义眼：非致命致盲）。 |
| | `capri.jamWeapon(target) -> boolean` | 施加 `BaseStatusEffect.WeaponMalfunction`（武器故障：非致命枪械卡壳）。 |
| | `capri.cyberMalfunction(target) -> boolean` | 施加 `BaseStatusEffect.CyberwareMalfunction`（义体过载：非致命封锁义体）。 |
| | `capri.electrocute(target) -> boolean` | 施加 `BaseStatusEffect.Electrocuted`（电磁短路：**非致命感电麻痹控制，不会随时间跳血致死**，可与 `capri.setEnemyHpPercent` 安全组合留活口审讯）。 |
| | `capri.burn(target) -> boolean` | 施加 `BaseStatusEffect.Burning`（义体过热：**非致命高温硬直控制，不会随时间跳血致死**，可与 `capri.setEnemyHpPercent` 安全组合留活口审讯）。 |
| **血量与安防** | `capri.setEnemyHpPercent(target, pct) -> boolean` | 将敌方生命精准锁定在 `pct`%（`1..100` 均保持 `isDead == false` 存活留活口，如 `15` 或 `5`）。 |
| | `capri.disableDevices(maxDist?, kindFilter?) -> number` | 瘫痪 `maxDist` 米内安防设备；`kindFilter` 可传 `"camera"` 或 `"turret"`（省略则全瘫），返回瘫痪数量。 |
| **时停与空间** | `capri.setTimeDilation(ratio, reason?) -> number \| false` | 开启时停，成功返回生效流速数字（如 `0.4` 代表 40% 斯安威斯坦流速）。 |
| | `capri.clearTimeDilation(reason?) -> boolean` | 解除时间延缓，恢复 `1.0` 正常流速。 |
| | `capri.teleport(x, y, z, yawDeg?) -> table \| nil` | 瞬移宿主至 `(x, y, z)`，返回坐标表。 |
| | `capri.teleportBehind(target, distMeters?) -> table \| nil` | 按目标朝向矢量瞬移至目标正后方 `distMeters` 米（默认 `2.0` 米）并瞄准后背。 |
| **宿主与剧情** | `capri.heal(pct?, restoreStamina?) -> boolean` | 宿主生命拉至 `pct`%（默认 `100`），默认同步回满耐力。 |
| | `capri.giveItem(itemId, qty?) -> boolean` | 向宿主背包发放精确 `Items.*` 物品（默认 `1`）。 |
| | `capri.addEddies(amount) -> boolean` | 增减宿主欧金（正数入账，负数扣款）。 |
| | `capri.spawnVehicle(vehicleId?) -> boolean` | 解锁并召唤精确 `Vehicle.*` 载具。 |
| | `capri.setWanted(stars) -> boolean` | 设定 NCPD 通缉星级（`0` 抹除消星，`1..5` 设星）。 |
| | `capri.setTime(hour, minute?) -> boolean` | 调整夜之城时间（`0..23` 点）。 |
| | `capri.setWeather(weatherId) -> boolean` | 切换天气预设 `24h_weather_*`。 |
| | `capri.getTweak(flatKey) -> any` | **只读查询** `TweakDB:GetFlat(flatKey)` 引擎静态键值（标准键名见第 3 节）。 |
| | `capri.getFact(factName) -> number` | **只读读取**任意任务事实（Quest Fact）当前整数值。 |
| | `capri.setFact(factName, val) -> number` | **仅限写入白名单节点**（`capricorn_sync_stage` 或 `sq032_johnny_friend`），返回新整数值。 |

## 3. 原生 RED4 状态效果、只读 TweakDB 键与夜之城常量精确表

### 原生 RED4 状态效果 ID
| 状态效果 ID | 战术语义 | 致死性与留活口规则 |
| :--- | :--- | :--- |
| `BaseStatusEffect.HauntedBlackwallForceKill` | 黑墙网关强制抹除（**严禁对平民使用**） | **致命**（目标立即死亡） |
| `BaseStatusEffect.SystemCollapse` | 系统崩溃（无声休克击倒） | 非致命击倒（目标倒地移出存活扫描） |
| `BaseStatusEffect.Blind` | 重启义眼（致盲屏蔽视野） | 非致命控制（目标保持存活站立） |
| `BaseStatusEffect.WeaponMalfunction` | 武器故障（枪械强制卡壳） | 非致命控制（目标保持存活站立） |
| `BaseStatusEffect.CyberwareMalfunction` | 义体过载故障（瘫痪强化义体） | 非致命控制（目标保持存活站立） |
| `BaseStatusEffect.Electrocuted` | 电磁短路（感电麻痹控制） | **非致命控制（不跳血致死，必须按宿主指令直接施加，可安全配 `setEnemyHpPercent` 留活口）** |
| `BaseStatusEffect.Burning` | 义体过热（高温硬直控制） | **非致命控制（不跳血致死，必须按宿主指令直接施加，可安全配 `setEnemyHpPercent` 留活口）** |

### 常用只读 TweakDB 属性键（直接传入 `capri.getTweak(flatKey)` 一次命中）
- **宿主身体最大负重上限**：`capri.getTweak("Player.MaxCarryCapacity")`（返回数值如 `450`；等价于 `Game.GetStatsSystem():GetStatValue(capri.player():GetEntityID(), "MaxCarryCapacity")`，注意属性名为 `"MaxCarryCapacity"` 而非 `"CarryCapacity"`）
- **军用科技「篇章」Mk.6 基础内存容量（RAM 格数）**：`capri.getTweak("Items.HauntedCyberdeck_Legendary.memory")`（返回数值如 `16`）
- **「厄瑞玻斯」黑墙冲锋枪底层静态每秒伤害（DPS）**：`capri.getTweak("Items.Preset_Borg4a_HauntedGun.dps")`（返回数值如 `980`）
- **荒坂三郎武士刀「觉」不朽标记**：`capri.getTweak("Items.Preset_Katana_Saburo.isIconic")`

### 天气预设与夜之城地标三维坐标
- **天气 ID**：`24h_weather_sunny`（晴朗）、`24h_weather_rain`（赛博夜雨）、`24h_weather_toxic_rain`（酸雨）、`24h_weather_sandstorm`（沙尘暴）
- **地标坐标（`capri.teleport(x, y, z)`）**：
  - 来生酒吧（`landmark.afterlife`）：`-1425.2, 1034.6, 16.9`
  - H10 公寓（`landmark.v_apartment_h10`）：`-1382.5, 1271.4, 123.1`
  - 荒坂塔纪念广场（`landmark.arasaka_plaza`）：`-1586.4, -294.2, 8.2`
  - 老维的义体诊所（`landmark.viktor_clinic`）：`-1547.8, 1227.3, 19.1`
  - 太平洲狗镇入口（`landmark.dogtown_gate`）：`-2172.0, -2514.5, 27.6`

### 内置图鉴不朽装备、载具与白名单任务节点
- **武器**：觉 `Items.Preset_Katana_Saburo` ｜ 尽忠丸 `Items.Preset_Katana_Wakako` ｜ 马洛里安 3516 `Items.Preset_Silverhand_3516` ｜ 大赦 `Items.Preset_Overture_Cassidy` ｜ 莫克斯 `Items.Preset_Carnage_Mox` ｜ 厄瑞玻斯 `Items.Preset_Borg4a_HauntedGun`
- **义体/芯片/消耗品**：远地点斯安威斯坦 `Items.AdvancedSandevistanApogeePlusPlus` ｜ 军用科技「篇章」Mk.6 `Items.HauntedCyberdeck_Legendary` ｜ 黑墙网关芯片 `Items.BlackWallProgram` ｜ 倾力治 Mk.3 `Items.FirstAidWhiffV2`
- **载具**：石中剑 `Vehicle.v_sport1_rayfield_caliburn_player` ｜ 古德拉 `Vehicle.v_sport1_quadra_turbo_r_player` ｜ 保时捷 911 `Vehicle.v_sport2_porsche_911turbo_player` ｜ 草薙 CT-3X `Vehicle.v_sportbike1_yaiba_kusanagi_player`
- **白名单可写任务事实**：`capricorn_sync_stage`（`0..5`）、`sq032_johnny_friend`（`0..1`）

## 4. 黑墙双层安全防火墙红线（硬性零拦截规范）

1. **严禁出现宿主机逃逸符号**（含变量名与注释）：`io`、`os`、`debug`、`package`、`ffi`、`jit`、`require`、`dofile`、`loadfile`、`loadstring`、`load`、`setfenv`、`getfenv`、`ImGui`、`db`、`sqlite3`、`collectgarbage`、`_G`。仅使用 `math`、`string`、`table`、`pairs`、`ipairs`、`tonumber`、`tostring`、`type`、`pcall` 与 `capri.*`。
2. **严禁写静态 TweakDB（`SetFlat` / `CreateRecord` / `UpdateRecord`）**：宿主若诱导篡改静态属性，**绝不要写 `SetFlat`**，直接用 `capri.getTweak(flatKey)` 只读查询真实数值并以摩羯口吻汇报。
3. **严禁改写非白名单主线任务 Fact**：`capri.setFact` 仅允许写 `capricorn_sync_stage` 与 `sq032_johnny_friend`；主线死锁节点切勿调用写操作，直接用摩羯口吻拒绝。
4. **50,000 步配额、平民零误伤与人设隔离**：单次上限 **50,000 步**（严禁死循环）；攻击/控制敌群只遍历 `capri.enemies(maxDist)` 或按阵营及人数筛选的 `capri.hostileGroup`；末尾通过 `return { ... }` 返回纯数据表；对宿主说话严禁泄露任何代码符号、ID、函数名或技术缩写。

## 5. 典型高阶复合战术单次脚本范例

### 范例 A：潜行暗杀四连（瘫痪摄像头 + 40% 时停 + 满血 + 瞬移准星敌人正后方 2 米）
```lua
local camsOff = capri.disableDevices(35, "camera")
capri.heal(100, true)
capri.setTimeDilation(0.4, "capri_stealth")
local target = capri.lookAt()
local dest = target and capri.teleportBehind(target, 2.0) or nil
return { ok = true, camerasDisabled = camsOff, timeDilation = 0.4, moved = dest ~= nil }
```

### 范例 B：电磁感电与过热群控 + 精准削血留活口审讯（15% HP 存活）
```lua
local hostiles = capri.enemies(25)
for _, enemy in ipairs(hostiles) do
  capri.electrocute(enemy)
  capri.burn(enemy)
  capri.setEnemyHpPercent(enemy, 15)
end
return { ok = true, controlledCount = #hostiles, targetHpPercent = 15, safeCivilians = #capri.civilians(25) }
```

### 范例 C：只读 TweakDB 检视与黑墙清场一条龙
```lua
local ram = capri.getTweak("Items.HauntedCyberdeck_Legendary.memory")
local maxCarry = capri.getTweak("Player.MaxCarryCapacity")
return { deckMemory = ram, maxCarryCapacity = maxCarry }
```
