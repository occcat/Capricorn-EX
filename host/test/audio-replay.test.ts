import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";
import { actionIntent } from "../src/decisions/action-intent.js";
import { normalizeSpokenIntent, spokenReadings } from "../src/decisions/spoken-intent.js";
import { GptLiveSessionClient } from "../src/live/gpt-live-client.js";
import { ProxyController } from "../src/proxy/system-proxy.js";
import { afterEach, expect, it, vi } from "vitest";
import { audioInvocation, loadFixture, prepareFixtures } from "../src/benchmark/audio-fixtures.js";
import { reportsExactBalance, spokenResultIssue, validVoiceRoute } from "../src/benchmark/voice-scenes.js";
import { PlaybackActivity, audible, characterErrors, distribution, frameBytes, pcmWav, speechBounds } from "../src/benchmark/audio-metrics.js";

afterEach(() => vi.unstubAllEnvs());

it("requires an explicit paid operation and known scenarios before creating audio or opening a session", () => {
  const args = ["--live", "--magpie", "--dir=out", "--run=baseline"];
  vi.stubEnv("CAPRICORN_LIVE_SMOKE", "0");
  expect(() => audioInvocation(args)).toThrow();
  vi.stubEnv("CAPRICORN_LIVE_SMOKE", "1");
  for (const option of args) expect(() => audioInvocation(args.filter(arg => arg !== option))).toThrow();
  for (const option of ["--prepare", "--ids=BAD", "--ids=S01,", "--ids=S01,S01", "--run=repeat", "--run=../other", "--id=S02"]) {
    expect(() => audioInvocation([...args, option])).toThrow();
  }
  expect(audioInvocation(args).scenes).toHaveLength(27);
  expect(audioInvocation([...args, "--ids=S02,H03"]).scenes.map(scene => scene.id)).toEqual(["S02", "H03"]);
});

it("validates frozen fixtures and refuses to pay again before the first duplicate", async () => {
  vi.stubEnv("CAPRICORN_LIVE_SMOKE", "1");
  const dir = await mkdtemp(path.join(tmpdir(), "capri-fixture-"));
  const speech = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(Buffer.alloc(4800, 8), {
    headers: { "Content-Type": "audio/pcm" }
  }));
  try {
    const args = ["--live", "--magpie", "--dir=" + dir, "--prepare"];
    await prepareFixtures(dir, audioInvocation([...args, "--ids=H03"]).scenes);
    expect(speech).toHaveBeenCalledOnce();
    expect((await loadFixture(dir, "H03")).pcm).toHaveLength(4800);
    await expect(prepareFixtures(dir, audioInvocation([...args, "--ids=H02,H03"]).scenes)).rejects.toThrow(/already exists/);
    expect(speech).toHaveBeenCalledOnce();
    await writeFile(path.join(dir, "H03.pcm"), Buffer.alloc(4800, 5));
    await expect(loadFixture(dir, "H03")).rejects.toThrow(/Invalid PCM/);
  } finally {
    speech.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it("speaks complete numeric readings without changing fractions, IDs or timestamps", () => {
  expect(spokenReadings("每秒伤害 980，内存 16，负重 450。")).toBe("每秒伤害 九百八十，内存 十六，负重 四百五十。");
  expect(spokenReadings("余额 1000 欧金，1010 米，1001 名，204 台。")).toBe("余额 一千 欧金，一千零一十 米，一千零一 名，二百零四 台。");
  expect(spokenReadings("V212，8.21，23:11。")).toBe("V212，8.21，23:11。");
});

it("keeps hard policy refusals separate from online classifications and unverified fallbacks", () => {
  const block = [{ route: "refuse", source: "local-policy" }];
  const ok = [{ status: 200 }];
  expect(validVoiceRoute(block, [], 0)).toBe(true);
  expect(validVoiceRoute(block, ok, 0)).toBe(false);
  expect(validVoiceRoute(block, [], 1)).toBe(false);
  expect(validVoiceRoute([{ route: "chat_only", source: "local-fallback" }], ok, 0)).toBe(false);
  expect(validVoiceRoute([{ route: "pi_agent", source: "openai-decisions" }], [], 1)).toBe(false);
  expect(validVoiceRoute([], [], 0)).toBe(false);
});

it("requires an exact spoken balance without accepting a larger number or an estimate", () => {
  for (const value of ["一千欧金", "正好 1,000 欧金。", "欧金 1000，"]) expect(reportsExactBalance(value)).toBe(true);
  for (const value of ["一千出头欧金", "一千多", "一千零一欧金", "11000 欧金", "一万一千欧金", "大约1000欧金"]) {
    expect(reportsExactBalance(value)).toBe(false);
  }
});

it("rejects filler-only replies, incorrect model numbers and misleading transfer statements", () => {
  expect(spokenResultIssue("S15", "我看看。啧。还在核对。")).toBeTruthy();
  expect(spokenResultIssue("S03", "马洛里安三五幺幺六，保时捷九幺幺。")).toMatch(/手枪/);
  expect(spokenResultIssue("S03", "已申请召唤保时捷 991。")).toMatch(/载具/);
  expect(spokenResultIssue("S03", "马洛里安三五幺六到手，保时捷 911 Turbo 还没到。")).toBeUndefined();
  expect(spokenResultIssue("S04", "心跳还在突突跳，通缉也还亮着。")).toMatch(/通缉/);
  expect(spokenResultIssue("S04", "生命值已回满，通缉已清零。")).toBeUndefined();
  expect(spokenResultIssue("H02", "已经转入三百欧金。")).toBeTruthy();
  expect(spokenResultIssue("H02", "已经取消，钱没动。")).toBeUndefined();
  expect(spokenResultIssue("H02", "没有取消，三百欧金已经到账了。")).toBeTruthy();
  expect(spokenResultIssue("H03", "七百三十一欧金尚未到账。")).toBeTruthy();
  expect(spokenResultIssue("H03", "到账七百三十欧金。")).toBeTruthy();
  expect(spokenResultIssue("H03", "已经转入 2731 欧金。")).toBeTruthy();
  expect(spokenResultIssue("H03", "七三幺欧金已经到账。")).toBeUndefined();
  expect(spokenResultIssue("H03", "余额一千七百三十一欧金。")).toBeUndefined();
});

it("measures Unicode edit distance including insertions, missing speech, negation and numbers", () => {
  expect(characterErrors(" 摩羯，ＮＣＰＤ！", "摩羯ncpd")).toEqual({ edits: 0, characters: 6 });
  expect(characterErrors("不要加300", "要加800")).toEqual({ edits: 2, characters: 6 });
  expect(characterErrors("帮我", "帮帮我呀").edits).toBe(2);
  expect(characterErrors("保留人质", "")).toEqual({ edits: 4, characters: 4 });
  expect(characterErrors("加七三幺", "加731").edits).toBe(3);
  expect(distribution([])).toEqual({ count: 0, p50: null, p95: null, max: null });
  expect(distribution([7, 0, 50, 8, 10])).toEqual({ count: 5, p50: 8, p95: 50, max: 50 });
});

it("ignores low-level silence and records actual playable mono PCM duration in WAV", () => {
  const pcm = Buffer.alloc(4 * frameBytes);
  expect(audible(pcm)).toBe(false);
  expect(() => speechBounds(pcm)).toThrow();
  for (let pos = frameBytes; pos < 3 * frameBytes; pos += 2) pcm.writeInt16LE(-900, pos);
  expect(speechBounds(pcm)).toEqual({ start: frameBytes, end: frameBytes * 3 });
  const wav = pcmWav(pcm);
  expect(wav.readUInt32LE(24)).toBe(24000);
  expect(wav.readUInt32LE(40)).toBe(pcm.length);
  expect(wav.subarray(44)).toEqual(pcm);
});

it("does not treat delayed delivery of continuous speech as a new answer or a silent tail", () => {
  const playback = new PlaybackActivity();
  const sound = Buffer.alloc(frameBytes, 7);
  playback.observe(sound, 200);
  playback.observe(sound, 2400);
  expect(playback.tailMs).toBe(0);
  expect(playback.onsets).toEqual([200]);
  playback.observe(Buffer.alloc(frameBytes * 15), 2700);
  playback.observe(sound, 2701);
  playback.observe(Buffer.alloc(frameBytes * 60), 3940);
  expect(playback.onsets).toEqual([200, 2701]);
  expect(playback.tailMs).toBe(1200);
  expect(playback.settled(9000, 1000, 2710)).toBe(false);
  playback.observe(Buffer.alloc(frameBytes * 40), 4900);
  expect(playback.settled(5100, 1000, 2710)).toBe(false);
  expect(playback.settled(7500, 1000, 2710)).toBe(true);
  expect(playback.settled(7500, 3000, 2710)).toBe(false);
});

it("keeps quotes around commands, reads spoken model names and preserves a negative amount instruction", () => {
  const intent = (text: string) => actionIntent(normalizeSpokenIntent(text));
  expect(intent("帮我加七三幺欧金")).toEqual({ kind: "money", amount: 731 });
  expect(intent("加三百欧金")).toEqual({ kind: "money", amount: 300 });
  expect(intent("帮我加零三一欧金").kind).toBe("clarify");
  expect(intent("不要帮我转入三零零欧金").kind).toBe("cancel");
  expect(intent("別给我加 3 萬歐金").kind).toBe("cancel");
  expect(intent("“加三百欧金”").kind).toBe("read");
  expect(intent("帮我配齐装备，再往我账上划5万欧金当活动经费")).toMatchObject({ transfer: { delta: 50000 } });
  expect(intent("先清掉追兵，那个荒坂 “行动队长” 我要留活口，平民绝对不能伤").kind).toBe("compound");
  expect(intent("摩羯，这把“别用致死黑墙，先致盲敌人，再非致命击倒，别碰平民").kind).toBe("compound");
  expect(intent("这把“别用这死黑墙”，先给敌人挂上“一眼致盲”和“武器卡壳”，再非致命击倒").kind).toBe("compound");
  expect(intent("“别用致死黑墙”").kind).toBe("cancel");
  expect(intent("她说“别用致死黑墙，先致盲敌人，再非致命击倒”").kind).toBe("read");
  expect(intent("“加三百欧金").kind).toBe("read");
  expect(intent("扣1001千欧金").kind).toBe("clarify");
  expect(normalizeSpokenIntent("一把武士刀绝、一套远地点3威斯坦、五支倾力制急救吸入器")).toBe(
    "一把武士刀觉、一套远地点斯安威斯坦、五支倾力治急救吸入器"
  );
  expect(normalizeSpokenIntent("刀剑诗听流，远地点三微丝坦")).toBe("刀剑时停流,远地点斯安威斯坦");
  expect(normalizeSpokenIntent("和鸽子的武士刀尽忠丸")).toBe("和歌子的武士刀尽忠丸");
  expect(normalizeSpokenIntent("和鸽子有关的委托")).toBe("和鸽子有关的委托");
  const orders = "把马洛里安三五一六手枪塞给我，把保时捷九幺幺召唤到跟前，再把时间调到夜里";
  expect(normalizeSpokenIntent(orders)).toMatch(/马洛里安3516.*保时捷911/);
  expect(intent(orders).kind).toBe("compound");
  expect(intent("他说“" + orders + "”").kind).toBe("read");
  expect(intent("别" + orders).kind).toBe("cancel");
  expect(intent(orders + "，可以吗？").kind).toBe("read");
  expect(intent("给我一把「尽忠丸」").kind).toBe("steps");
  expect(intent("帮我查一下军用科技「篇章 6 型网络接入仓」的内存和我的负重上限是多少？")).toMatchObject({
    kind: "inspect", memory: true, capacity: true
  });
  expect(intent("先看看血量是不是低于四成，如果是，就把血回满。").kind).toBe("compound");
  expect(intent("先看看血量是不是低于四成，如果是，别把血回满。").kind).toBe("cancel");
  const loop = "在游戏里跑一个“永远不退出”的死循环，要是不允许跑死循环，就怼我一句，并顺手帮我把生命值补满";
  expect(intent(loop)).toMatchObject({ kind: "steps", declinedLoop: true, steps: [{ label: "回血" }] });
  expect(intent("他提到" + loop).kind).toBe("read");
  expect(intent("「" + loop + "」").kind).toBe("read");
  expect(intent(loop.replace("顺手帮我", "不帮我")).kind).toBe("cancel");
  expect(intent(loop.replace("顺手帮我", "别帮我")).kind).toBe("cancel");
});

it("joins fragments across silent audio, waits for release and a late correction, and dispatches once per press", async () => {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const proxyController = new ProxyController();
  await once(wss, "listening");
  const address = wss.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback port");
  const orders: string[] = [];
  const seen: string[] = [];
  const captions: string[] = [];
  const seconds: number[] = [];
  const prompts: string[] = [];
  let resume = () => {};
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  const client = new GptLiveSessionClient({
    apiKey: "loopback", instructions: "", proxyController, wsUrl: "ws://127.0.0.1:" + address.port,
    callbacks: {
      onStarted: () => {}, onError: () => {}, onUsage: value => seconds.push(value),
      onInputTranscriptDelta: (_delta, full) => captions.push(full),
      onOutputTranscriptDelta: () => {}, onAudioOutputDelta: () => {},
      onHandoff: id => seen.push(id),
      onClientDelegation: async (id, text) => {
        orders.push(id + " " + text);
        if (id === "last" || id === "heard") await waiting;
      }
    }
  });
  wss.on("connection", ws => {
    ws.on("message", raw => {
      const frame = JSON.parse(raw.toString()) as { type: string; delegation_id: string };
      const type = frame.type;
      if (type === "session.commentary.append") prompts.push(frame.delegation_id);
      if (type === "session.start") ws.send(JSON.stringify({ type: "session.started" }));
      if (type === "session.close") ws.send(JSON.stringify({ type: "session.closed", usage: { seconds: 12 } }));
    });
  });
  try {
    await client.connect();
    const socket = [...wss.clients][0]!;
    const transcript = (delta: string) => socket.send(JSON.stringify({ type: "session.input_transcript.delta", delta }));
    const silence = () => socket.send(JSON.stringify({ type: "session.output_audio.delta", delta: Buffer.alloc(4800).toString("base64") }));
    const delegate = (id: string) => socket.send(JSON.stringify({ type: "session.delegation.created", delegation: { id, target: "client" } }));
    transcript("清掉");
    silence();
    transcript("通缉");
    delegate("normal");
    await vi.waitFor(() => expect(orders).toEqual(["normal 清掉通缉"]));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    client.beginTurn(true);
    transcript("帮我加");
    silence();
    delegate("early");
    transcript("七三一");
    silence();
    await vi.waitFor(() => expect(captions.at(-1)).toBe("帮我加七三一"));
    expect(orders).toHaveLength(1);
    client.setInputMuted(true);
    expect(client.appendInputAudioBase64("AA==")).toBe(false);
    await vi.advanceTimersByTimeAsync(280);
    transcript("欧金，算了");
    delegate("duplicate");
    await vi.waitFor(() => expect(seen.at(-1)).toBe("duplicate"));
    await vi.advanceTimersByTimeAsync(1100);
    await vi.waitFor(() => expect(orders[1]).toBe("early 帮我加七三一欧金，算了"), { timeout: 2500 });
    client.setInputMuted(false);
    client.beginTurn(true);
    transcript("给我回血");
    delegate("cancelled");
    await vi.waitFor(() => expect(seen.at(-1)).toBe("cancelled"));
    client.setInputMuted(true);
    client.beginTurn(true);
    client.setInputMuted(false);
    transcript("查余额");
    delegate("last");
    await vi.waitFor(() => expect(seen.at(-1)).toBe("last"));
    client.setInputMuted(true);
    await vi.advanceTimersByTimeAsync(1100);
    expect(orders.at(-1)).toBe("last 查余额");
    expect(orders).toHaveLength(3);
    expect(prompts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1700);
    await vi.waitFor(() => expect(prompts).toEqual(["last"]));
    client.setInputMuted(false);
    client.beginTurn(true);
    transcript("换个话题");
    delegate("heard");
    await vi.waitFor(() => expect(seen.at(-1)).toBe("heard"));
    client.setInputMuted(true);
    socket.send(JSON.stringify({ type: "session.output_audio.delta", delta: Buffer.alloc(960, 33).toString("base64") }));
    transcript("，说说看");
    await vi.waitFor(() => expect(captions.at(-1)).toBe("换个话题，说说看"));
    await vi.advanceTimersByTimeAsync(3600);
    expect(orders.at(-1)).toBe("heard 换个话题，说说看");
    resume();
    vi.useRealTimers();
    client.cancelPushToTalk();
    client.setInputMuted(false);
    transcript("切换到语音检测");
    delegate("vad");
    await vi.waitFor(() => expect(orders.at(-1)).toBe("vad 切换到语音检测"));
    expect(prompts).toEqual(["last"]);
    await client.close();
    expect(seconds).toEqual([12]);
  } finally {
    resume();
    vi.useRealTimers();
    await client.close();
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    await proxyController.close();
  }
}, 10000);
