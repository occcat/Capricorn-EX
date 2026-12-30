import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { MemoryCategory } from "../decisions/openai-decisions.js";

const StoredMemoryEntrySchema = z.object({
  id: z.string(),
  category: z.enum(["preference", "episode", "promise"]),
  summary: z.string().min(1).max(320),
  district: z.string().default("Night City"),
  createdAtMs: z.number().nonnegative(),
  lastRecalledAtMs: z.number().nonnegative()
});

export type StoredMemoryEntry = z.infer<typeof StoredMemoryEntrySchema>;

const MemoryFileSchema = z.object({
  version: z.literal(1),
  lastClearNonce: z.number().int().nonnegative().default(0),
  entries: z.array(StoredMemoryEntrySchema).default([])
});

export class ConversationMemoryStore {
  private readonly filePath: string;
  private loaded = false;
  private lastClearNonce = 0;
  private entries: StoredMemoryEntry[] = [];

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = MemoryFileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      this.lastClearNonce = parsed.data.lastClearNonce;
      this.entries = parsed.data.entries;
    } catch {
      this.entries = [];
    }
  }

  get count(): number {
    return this.entries.length;
  }

  async record(input: {
    category: Exclude<MemoryCategory, "none">;
    summary: string;
    district?: string;
    nowMs?: number;
  }): Promise<StoredMemoryEntry | null> {
    await this.load();
    const normalized = input.summary.replace(/\s+/g, " ").trim().slice(0, 300);
    if (normalized.length < 4) return null;

    const nowMs = input.nowMs ?? Date.now();
    const duplicate = this.entries.find(
      (entry) => entry.category === input.category && entry.summary.toLowerCase() === normalized.toLowerCase()
    );
    if (duplicate) {
      duplicate.lastRecalledAtMs = nowMs;
      await this.persist();
      return duplicate;
    }

    const created: StoredMemoryEntry = {
      id: `mem_${nowMs.toString(36)}_${this.entries.length + 1}`,
      category: input.category,
      summary: normalized,
      district: input.district ?? "Night City",
      createdAtMs: nowMs,
      lastRecalledAtMs: nowMs
    };
    this.entries.push(created);
    if (this.entries.length > 200) {
      this.entries = this.entries.slice(-200);
    }
    await this.persist();
    return created;
  }

  async recall(query: string, limit: number = 5, nowMs: number = Date.now()): Promise<StoredMemoryEntry[]> {
    await this.load();
    if (this.entries.length === 0) return [];

    const tokens = extractTokens(query);
    const scored = this.entries.map((entry) => {
      const entryTokens = extractTokens(`${entry.summary} ${entry.district}`);
      const overlap = tokens.filter((tok) => entryTokens.includes(tok)).length;
      const ageHours = Math.max(0, (nowMs - entry.createdAtMs) / 3_600_000);
      const recencyBonus = 1 / (1 + ageHours / 72);
      const categoryWeight = entry.category === "promise" ? 1.35 : entry.category === "preference" ? 1.2 : 1.0;
      const score = (overlap * 2.2 + recencyBonus) * categoryWeight;
      return { entry, score };
    });

    scored.sort((left, right) => right.score - left.score);
    return scored.slice(0, limit).map((item) => item.entry);
  }

  async formatPromptBlock(query: string, limit: number = 5): Promise<string> {
    const items = await this.recall(query, limit);
    if (items.length === 0) return "";
    const lines = items.map((item) => `- [${item.category} | ${item.district}] ${item.summary}`);
    return ["## 你与宿主的共同记忆碎片（自然融入语气，切勿生硬复读）", ...lines].join("\n");
  }

  async clearIfNonceAdvanced(nonce: number): Promise<boolean> {
    await this.load();
    if (nonce <= this.lastClearNonce) return false;
    await this.persist(nonce, []);
    this.lastClearNonce = nonce;
    this.entries = [];
    return true;
  }

  private async persist(lastClearNonce = this.lastClearNonce, entries = this.entries): Promise<void> {
    const dir = path.dirname(this.filePath);
    await mkdir(dir, { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(
      tempPath,
      JSON.stringify({ version: 1, lastClearNonce, entries }, null, 2),
      "utf8"
    );
    await rename(tempPath, this.filePath);
  }
}

function extractTokens(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9_]{2,}|[\u4e00-\u9fff]{2,}/g) ?? [];
  const cjkBigrams = matches.flatMap((token) => {
    if (!/^[\u4e00-\u9fff]{3,}$/.test(token)) return [token];
    const grams: string[] = [token];
    for (let index = 0; index < token.length - 1; index += 1) {
      grams.push(token.slice(index, index + 2));
    }
    return grams;
  });
  return [...new Set(cjkBigrams)];
}
