import "server-only";
import OpenAI, { APIConnectionTimeoutError, APIError, APIUserAbortError } from "openai";
import { getDb } from "@/lib/server/mongo";
import { SCHEMAS, SYSTEM_PROMPT, type SchemaName } from "./prompts";

// Env: OPENAI_API_KEY (required), OPENAI_MODEL (default below),
// OPENAI_INPUT_COST_PER_1M / OPENAI_OUTPUT_COST_PER_1M (USD, optional, for cost estimates).
const DEFAULT_MODEL = "gpt-5-mini";

export const aiConfigured = () => !!process.env.OPENAI_API_KEY;
export const aiModel = () => process.env.OPENAI_MODEL?.trim() || DEFAULT_MODEL;

let client: OpenAI | null = null;
function getClient() {
  if (!client) client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 150_000, maxRetries: 1 });
  return client;
}

export type Usage = { inputTokens: number; outputTokens: number; costUsd: number | null; model: string };

export class AiError extends Error {
  constructor(message: string, public status = 500) {
    super(message);
  }
}

function estimateCost(input: number, output: number): number | null {
  const i = Number(process.env.OPENAI_INPUT_COST_PER_1M);
  const o = Number(process.env.OPENAI_OUTPUT_COST_PER_1M);
  if (!Number.isFinite(i) || !Number.isFinite(o) || !process.env.OPENAI_INPUT_COST_PER_1M || !process.env.OPENAI_OUTPUT_COST_PER_1M) return null;
  return Math.round(((input * i + output * o) / 1_000_000) * 10_000) / 10_000;
}

/** Calls the Responses API with a strict JSON schema and returns the parsed object. */
export async function runStructured<T>(schema: SchemaName, input: string, signal: AbortSignal, maxOutputTokens = 6000): Promise<{ data: T; usage: Usage }> {
  if (!aiConfigured()) throw new AiError("OpenAI is not configured. Add OPENAI_API_KEY to the server environment.", 503);
  const model = aiModel();
  let res;
  try {
    res = await getClient().responses.create(
      {
        model,
        instructions: SYSTEM_PROMPT,
        input,
        max_output_tokens: maxOutputTokens,
        text: { format: { type: "json_schema", name: schema, schema: SCHEMAS[schema], strict: true } },
      },
      { signal },
    );
  } catch (e) {
    if (e instanceof APIUserAbortError || signal.aborted) throw new AiError("Generation cancelled.", 499);
    if (e instanceof APIConnectionTimeoutError) throw new AiError("OpenAI took too long to respond. Try again.", 504);
    if (e instanceof APIError) {
      console.error("OpenAI error", e.status, e.message);
      if (e.status === 401) throw new AiError("The OpenAI API key was rejected. Check OPENAI_API_KEY.", 502);
      if (e.status === 429) throw new AiError("OpenAI rate limit or quota reached. Wait a moment and try again.", 429);
      if (e.status === 404) throw new AiError(`The model "${model}" is not available for this API key. Check OPENAI_MODEL.`, 502);
      if (e.status === 400) throw new AiError("OpenAI rejected the request. The input may be too long.", 502);
      throw new AiError("OpenAI is unavailable right now. Try again shortly.", 502);
    }
    throw e;
  }

  const inputTokens = res.usage?.input_tokens ?? 0;
  const outputTokens = res.usage?.output_tokens ?? 0;
  const usage: Usage = { inputTokens, outputTokens, costUsd: estimateCost(inputTokens, outputTokens), model };

  if (res.status === "incomplete") {
    const reason = res.incomplete_details?.reason;
    throw new AiError(reason === "max_output_tokens" ? "The response hit the token limit before finishing. Try a shorter word count or fewer instructions." : "OpenAI stopped before finishing (content filter). Adjust the request.", 502);
  }
  const refusal = res.output.flatMap((o) => (o.type === "message" ? o.content : [])).find((c) => c.type === "refusal");
  if (refusal && refusal.type === "refusal") throw new AiError(`OpenAI declined: ${refusal.refusal}`, 422);

  let data: T;
  try {
    data = JSON.parse(res.output_text) as T;
  } catch {
    throw new AiError("OpenAI returned malformed output. Try again.", 502);
  }
  return { data, usage };
}

// ---------- usage log ----------

export async function recordUsage(userId: string, action: string, usage: Usage) {
  try {
    await (await getDb()).collection("ai_usage").insertOne({ at: new Date().toISOString(), userId, action, ...usage });
  } catch (e) {
    console.error("ai usage log failed", e);
  }
}

// ---------- rate limiting + duplicate-request guard (in-memory, per process) ----------

const WINDOW = 15 * 60_000;
const LIMIT = 40;
const hits = new Map<string, number[]>();
const inFlight = new Set<string>();

export function acquire(userId: string): string | null {
  if (inFlight.has(userId)) return "Another AI request is still running. Wait for it to finish or cancel it.";
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => t > now - WINDOW);
  if (recent.length >= LIMIT) return "AI request limit reached (40 per 15 minutes). Try again later.";
  recent.push(now);
  hits.set(userId, recent);
  inFlight.add(userId);
  return null;
}
export const release = (userId: string) => inFlight.delete(userId);
