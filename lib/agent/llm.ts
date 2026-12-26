import OpenAI from 'openai';

export type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;
export type Tool = OpenAI.Chat.Completions.ChatCompletionTool;
/** `extra` is Gemini's signature for the call. Gemini 3 rejects the next request if it is not sent back. */
export interface ToolCall { id: string; name: string; args: string; extra?: unknown }
export interface Usage { input: number; output: number }
export interface Completion { text: string; toolCalls: ToolCall[]; usage: Usage; model: string }

/** Anything that can stream a chat completion with tools. Tests pass a scripted one. */
export type Llm = (messages: Message[], tools: Tool[], mustCallTool: boolean) => AsyncGenerator<string, Completion>;

const GATEWAY = 'https://ai-gateway.vercel.sh/v1';

async function credentials(): Promise<{ baseURL: string; apiKey: string } | undefined> {
  const { LLM_API_KEY, LLM_BASE_URL } = process.env;
  if (LLM_API_KEY) return { apiKey: LLM_API_KEY, baseURL: LLM_BASE_URL ?? GATEWAY };
  if (process.env.VERCEL) {
    // On Vercel the AI Gateway accepts the deployment's own identity, so no key is stored.
    const { getVercelOidcToken } = await import('@vercel/oidc');
    return { apiKey: await getVercelOidcToken(), baseURL: GATEWAY };
  }
  return undefined;
}

/** LLM_MODEL may list several models, separated by commas. Later ones are backups. */
const models = () => (process.env.LLM_MODEL ?? 'google/gemini-3.1-flash-lite').split(',').map((m) => m.trim());

/** Works with any OpenAI-compatible API: AI Gateway, Gemini, Groq, OpenRouter, Ollama. */
export async function* callLlm(messages: Message[], tools: Tool[], mustCallTool: boolean): AsyncGenerator<string, Completion> {
  const auth = await credentials();
  if (!auth) throw new Error('No LLM configured: set LLM_API_KEY');
  const client = new OpenAI({ ...auth, timeout: Number(process.env.LLM_TIMEOUT_MS ?? 25_000), maxRetries: 1 });
  // While a backup is left, switching beats waiting or retrying.
  const impatient = { timeout: Math.min(8_000, client.timeout), maxRetries: 0 };

  let lastError: unknown;
  for (const [i, model] of models().entries()) {
    let started = false;
    try {
      const stream = await client.chat.completions.create({
        model, messages, tools, tool_choice: mustCallTool ? 'required' : 'auto', temperature: 0.2, stream: true, stream_options: { include_usage: true },
      }, i < models().length - 1 ? impatient : {});
      const out: Completion = { text: '', toolCalls: [], usage: { input: 0, output: 0 }, model };
      for await (const chunk of stream) {
        if (chunk.usage) out.usage = { input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens };
        const delta = chunk.choices[0]?.delta;
        if (delta?.content) {
          started = true;
          out.text += delta.content;
          yield delta.content;
        }
        for (const part of delta?.tool_calls ?? []) {
          // Arguments arrive in pieces; `index` says which call a piece belongs to.
          const call = (out.toolCalls[part.index ?? 0] ??= { id: '', name: '', args: '' });
          if (part.id) call.id = part.id;
          if (part.function?.name) call.name = part.function.name;
          call.args += part.function?.arguments ?? '';
          const { extra_content } = part as { extra_content?: unknown };
          if (extra_content) call.extra = extra_content;
        }
      }
      out.toolCalls = out.toolCalls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` }));
      return out;
    } catch (err) {
      console.warn(`${model} failed`, err instanceof Error ? err.message.slice(0, 300) : err);
      lastError = err;
      if (started) break; // text is already on screen, so do not start over with another model
    }
  }
  throw lastError;
}
