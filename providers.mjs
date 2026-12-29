// providers.mjs — the model transport behind reframe.mjs.
//
// Two adapters, one call shape: (system, user) => rewritten text. "anthropic"
// speaks the Claude API through the official SDK; "openai-compatible" speaks
// the /chat/completions dialect, which covers OpenAI itself, school-hosted
// gateways, Ollama, LM Studio, and any other local or self-hosted server —
// one config surface for all of them.
//
// `user` is text, or a list of {text} and {jpeg} parts (base64) for a model that
// can look at pictures. A text part marked `keep` is one that will be sent again
// soon: Claude then remembers it for a few minutes and charges a fraction for it.
//
// Errors are classified, not swallowed: a ProviderError with fatal=true means
// every remaining page would fail the same way (bad credentials, unreachable
// endpoint), so the sync aborts before touching content/. Non-fatal errors are
// page-level: reframe.mjs publishes that page unreframed with a warning.

import Anthropic from "@anthropic-ai/sdk"
import { resolveKey } from "./credentials.mjs"

export class ProviderError extends Error {
  constructor(message, { fatal = false, usage = null, cutOff = false } = {}) {
    super(message)
    this.name = "ProviderError"
    this.fatal = fatal
    this.cutOff = cutOff // the answer was longer than the model may write
    this.usage = usage // tokens billed before the failure, for the spend record
  }
}

// Part of the reframe cache key: two providers serving a model with the same
// name must not share cache entries.
export const providerId = (p) => [p.kind, p.baseUrl ?? "", p.model].join("|")

const claudePicture = (data) => ({
  type: "image",
  source: { type: "base64", media_type: "image/jpeg", data },
})
const openaiPicture = (data) => ({
  type: "image_url",
  image_url: { url: `data:image/jpeg;base64,${data}` },
})
const claudeText = (p) => ({
  type: "text",
  text: p.text,
  ...(p.keep ? { cache_control: { type: "ephemeral" } } : {}),
})
const claudeParts = (user) =>
  typeof user === "string"
    ? user
    : user.map((p) => (p.jpeg ? claudePicture(p.jpeg) : claudeText(p)))
// Many local servers take only plain text, so a list is used for pictures alone.
const openaiParts = (user) =>
  typeof user === "string"
    ? user
    : user.some((p) => p.jpeg)
      ? user.map((p) => (p.jpeg ? openaiPicture(p.jpeg) : { type: "text", text: p.text }))
      : user.map((p) => p.text).join("\n\n")

export function makeCaller(provider) {
  if (provider.kind === "anthropic") return anthropicCaller(provider)
  if (provider.kind === "openai-compatible") return openaiCaller(provider)
  throw new ProviderError(`unknown provider kind "${provider.kind}"`, { fatal: true })
}

// Asks the provider about a key without spending anything. {ok}, {wrong: what to
// tell the teacher}, or {unsure: why it could not be found out}.
export async function tryKey(provider, key) {
  if (provider.kind === "anthropic") {
    const client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 15000 })
    try {
      await client.models.retrieve(provider.model)
      return { ok: true }
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError)
        return { wrong: "Claude does not recognise that key. Copy it again, all of it." }
      if (err instanceof Anthropic.PermissionDeniedError || err instanceof Anthropic.NotFoundError)
        return { wrong: `That key is not allowed to use ${provider.model}.` }
      return { unsure: "Claude could not be reached to check the key." }
    }
  }
  try {
    const res = await fetch(provider.baseUrl.replace(/\/+$/, "") + "/models", {
      headers: key ? { authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(15000),
    })
    if (res.status === 401 || res.status === 403)
      return { wrong: key ? "The server does not accept that key." : "That server needs a key." }
    // Not every server has this address, so anything else proves nothing.
    return res.ok ? { ok: true } : { unsure: "The server answered, but the key was not checked." }
  } catch {
    return { unsure: `${provider.baseUrl} could not be reached. Is it running?` }
  }
}

function anthropicCaller(provider) {
  const { key } = resolveKey(provider.apiKeyEnv)
  const noCredentials = () =>
    new ProviderError(
      `No Claude API key was found (looked for ${provider.apiKeyEnv}). ` +
        `Add one in Settings in the app, or with \`npm run setup\`, then try again.`,
      { fatal: true },
    )
  let client
  try {
    // With no explicit key the SDK still resolves ANTHROPIC_API_KEY,
    // ANTHROPIC_AUTH_TOKEN, or an `ant auth login` profile on its own.
    client = key ? new Anthropic({ apiKey: key }) : new Anthropic()
  } catch {
    throw noCredentials()
  }
  return async (system, user) => {
    let res
    try {
      // Streamed because the SDK requires it at this max_tokens; .finalMessage()
      // returns the same Message shape create() does. No thinking parameter: the
      // rewrite is mechanical enough not to need it, and omitting it keeps every
      // Claude model usable behind one code path.
      res = await client.messages
        .stream({
          model: provider.model,
          max_tokens: provider.maxTokens ?? 32000,
          system,
          messages: [{ role: "user", content: claudeParts(user) }],
        })
        .finalMessage()
    } catch (err) {
      // The SDK looks for credentials when it sends, not when it is created, so
      // having none at all surfaces here, as an error that never reached the API.
      if (!key && !(err instanceof Anthropic.APIError)) throw noCredentials()
      if (err instanceof Anthropic.AuthenticationError)
        throw new ProviderError(
          `Claude rejected the API key in ${provider.apiKeyEnv}. ` +
            `Enter a new one in Settings in the app, or with \`npm run setup\`, then try again.`,
          { fatal: true },
        )
      // A timeout is one slow page. Any other connection failure is all of them.
      if (
        err instanceof Anthropic.APIConnectionError &&
        !(err instanceof Anthropic.APIConnectionTimeoutError)
      )
        throw new ProviderError(
          "Could not reach the Claude API. Check your internet connection, then build again.",
          { fatal: true },
        )
      const fatal =
        err instanceof Anthropic.PermissionDeniedError || !(err instanceof Anthropic.APIError)
      throw new ProviderError(err.message, { fatal })
    }
    const usage = {
      input: res.usage?.input_tokens ?? 0,
      output: res.usage?.output_tokens ?? 0,
      cacheWrite: res.usage?.cache_creation_input_tokens ?? 0,
      cacheRead: res.usage?.cache_read_input_tokens ?? 0,
    }
    if (res.stop_reason === "refusal")
      throw new ProviderError(`model refused (${res.stop_details?.category ?? "no category"})`, {
        usage,
      })
    if (res.stop_reason === "max_tokens")
      throw new ProviderError("rewrite hit max_tokens", { usage, cutOff: true })
    return {
      text: res.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join(""),
      usage,
    }
  }
}

function openaiCaller(provider) {
  const { key } = resolveKey(provider.apiKeyEnv)
  const url = provider.baseUrl.replace(/\/+$/, "") + "/chat/completions"
  return async (system, user) => {
    let res
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // Local servers (Ollama, LM Studio) need no key; send the header only
          // when one is configured.
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({
          model: provider.model,
          max_tokens: provider.maxTokens ?? 16000,
          messages: [
            { role: "system", content: system },
            { role: "user", content: openaiParts(user) },
          ],
        }),
      })
    } catch (err) {
      // Unreachable endpoint: every page would fail identically — abort the run.
      throw new ProviderError(
        `cannot reach ${url} (${err.cause?.code ?? err.message}). Is the server running?`,
        { fatal: true },
      )
    }
    if (res.status === 401 || res.status === 403)
      throw new ProviderError(
        `${url} rejected the credentials (HTTP ${res.status}) — check ${provider.apiKeyEnv}`,
        { fatal: true },
      )
    if (!res.ok)
      throw new ProviderError(
        `${url} returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`,
      )
    const data = await res.json()
    const choice = data.choices?.[0]
    if (choice?.finish_reason === "length")
      throw new ProviderError("rewrite hit max_tokens", { cutOff: true })
    const text = choice?.message?.content
    if (typeof text !== "string" || !text.trim()) throw new ProviderError("empty completion")
    // OpenAI-compatible servers report prompt/completion; many local ones omit
    // usage entirely, so every field falls back to zero rather than undefined.
    return {
      text,
      usage: {
        input: data.usage?.prompt_tokens ?? 0,
        output: data.usage?.completion_tokens ?? 0,
        cacheWrite: 0,
        cacheRead: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      },
    }
  }
}
