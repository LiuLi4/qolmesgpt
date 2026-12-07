import { billingSummary, businessFields } from "../../detection/aggregation.js";
import { SlsRequestError } from "./scope.js";
import type { SlsLogRecord } from "./types.js";

export interface SlsErrorClassification {
  readonly isError: boolean;
  readonly reason: "level" | "status" | "keyword" | "none";
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function contentText(value: unknown, depth = 0): string[] {
  if (depth > 4) return [];
  if (typeof value === "string") return [value.slice(0, 4_096)];
  if (Array.isArray(value)) return value.slice(0, 20).flatMap((item) => contentText(item, depth + 1));
  if (value !== null && typeof value === "object") {
    return Object.values(value).slice(0, 40).flatMap((item) => contentText(item, depth + 1));
  }
  return [];
}

export type SlsErrorRules = {
  minLevel: number | null;
  minStatus: number | null;
  keywords: string[];
  ignorePhrases: string[];
};

export const defaultSlsErrorRules: SlsErrorRules = {
  minLevel: 50, minStatus: 500,
  keywords: ["error", "exception", "fatal", "panic", "failed", "failure", "timeout"],
  ignorePhrases: [],
};

export function parseSlsErrorRules(input: unknown): SlsErrorRules {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new SlsRequestError(400, "错误筛选规则格式无效");
  const fields = input as Record<string, unknown>;
  function threshold(key: string, min: number, max: number) {
    const value = fields[key];
    if (value === null) return null;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
      throw new SlsRequestError(400, `阈值 ${key} 必须为 ${min} 至 ${max} 的整数，或留空`);
    return value;
  }
  function phrases(key: string) {
    const items = fields[key];
    if (!Array.isArray(items) || items.length > 40 || items.some(item => typeof item !== "string" || !item.trim() || item.length > 100 || /[\x00-\x1f\x7f]/.test(item)))
      throw new SlsRequestError(400, "每组最多 40 条短语，每条需为 1 至 100 个字符的单行文本");
    return [...new Set(items.map((item: string) => item.trim().toLowerCase()))];
  }
  const rules = { minLevel: threshold("minLevel", 0, 1000), minStatus: threshold("minStatus", 100, 599), keywords: phrases("keywords"), ignorePhrases: phrases("ignorePhrases") };
  if (rules.minLevel === null && rules.minStatus === null && !rules.keywords.length)
    throw new SlsRequestError(400, "请至少启用一项筛选条件");
  return rules;
}

// Treat operator input as literal text. Retain whole-word matching for ASCII keywords.
function phrasePattern(phrases: readonly string[], flags: string) {
  if (!phrases.length) return null;
  const parts = [...phrases].sort((a, b) => b.length - a.length).map(phrase =>
    (/^\w/.test(phrase) ? "\\b" : "") + phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + (/\w$/.test(phrase) ? "\\b" : ""));
  return new RegExp(parts.join("|"), flags);
}

export function createSlsClassifier(rules: SlsErrorRules) {
  const keywords = phrasePattern(rules.keywords, "i");
  const ignored = phrasePattern(rules.ignorePhrases, "gi");
  return (record: SlsLogRecord): SlsErrorClassification => {
    const business = businessFields(record);
    if (billingSummary(business) || (business.event === "alipay_automatic_delivery" && business.check === "PASS" && !business.code))
      return { isError: false, reason: "none" };
    let content: Record<string, unknown> = {};
    if (typeof record.content === "string") {
      try {
        const parsed: unknown = JSON.parse(record.content);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) content = parsed as Record<string, unknown>;
      } catch {
        // Plain-text content remains available for keyword matching.
      }
    }
    const level = numberValue(record.level ?? content.level);
    if (rules.minLevel !== null && level !== null && level >= rules.minLevel) return { isError: true, reason: "level" };
    const status = numberValue(record.status ?? content.status);
    if (rules.minStatus !== null && status !== null && status >= rules.minStatus) return { isError: true, reason: "status" };
    const values = Object.keys(content).length ? contentText(content) : [record.content];
    const text = [record.msg, record.message, ...values]
      .filter((value) => typeof value === "string")
      .join(" ")
      .toLowerCase();
    if (keywords?.test(ignored ? text.replace(ignored, " ") : text)) return { isError: true, reason: "keyword" };
    return { isError: false, reason: "none" };
  };
}

export const classifySlsError = createSlsClassifier(defaultSlsErrorRules);
