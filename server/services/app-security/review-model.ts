import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { KimiChatOpenAICompletions } from "../KimiChatOpenAICompletions.js";
import { providerBrokerRoute } from "../credentials/CredentialBrokerClient.js";
import { openCodeClientOptions } from "../OpenCodeClientOptions.js";
import type { ModelConfig } from "../../config/llm_models.js";
import { SecurityReviewError } from "./review-errors.js";
/** Same broker adapters as generation; no tools and no automatic request retries. */
export function createSecurityReviewModel(
  config: ModelConfig,
  apiKey: string,
  conversationId: string,
): any {
  const route = providerBrokerRoute(config);
  if (config.provider === "openai") {
    return new ChatOpenAI({
      model: config.modelString,
      apiKey,
      ...(route ? { configuration: { baseURL: route.baseUrl } } : {}),
      useResponsesApi: true,
      reasoning: { effort: "low" },
      zdrEnabled: true,
      maxTokens: 10000,
      maxRetries: 0,
    });
  }
  if (!route)
    throw Error("Selected security reviewer requires an active broker route");
  const common = {
    model: config.modelString,
    apiKey,
    // GLM reasoning and the final JSON share the output budget. Its default
    // max reasoning effort can otherwise consume the entire report allowance.
    maxTokens: /^glm-5\./.test(config.modelString) ? 32768 : 10000,
    maxRetries: 0,
  };
  if (config.provider === "opencode") {
    const clientOptions = openCodeClientOptions(conversationId);
    if (config.protocol === "responses")
      return new ChatOpenAI({
        ...common,
        configuration: { baseURL: route.baseUrl, ...clientOptions },
        useResponsesApi: true,
        temperature: 1,
      });
    if (config.protocol === "messages")
      return new ChatAnthropic({
        ...common,
        anthropicApiUrl: route.anthropicApiUrl,
        clientOptions,
        temperature: 1,
      });
    return new KimiChatOpenAICompletions({
      ...common,
      configuration: { baseURL: route.baseUrl, ...clientOptions },
      temperature: 1,
      ...(/^glm-5\./.test(config.modelString)
        ? {
            modelKwargs: {
              response_format: { type: "json_object" },
              ...(/^glm-5\.[23](?:-|$)/.test(config.modelString)
                ? { thinking: { type: "enabled" }, reasoning_effort: "high" }
                : {}),
            },
          }
        : {}),
    });
  }
  return new KimiChatOpenAICompletions({
    ...common,
    configuration: { baseURL: route.baseUrl },
    temperature: 0.4,
    ...(config.provider === "deepseek"
      ? { modelKwargs: { thinking: { type: "disabled" } } }
      : /^glm-5\.[23](?:-|$)/.test(config.modelString)
        ? { modelKwargs: { reasoning_effort: "high" } }
        : {}),
  });
}
export function securityReviewContent(value: unknown, finishReason?: string) {
  if (
    ["length", "max_tokens", "max_output_tokens"].includes(finishReason || "")
  )
    throw new SecurityReviewError("truncated");
  const text =
    typeof value === "string"
      ? value
      : Array.isArray(value)
        ? value
            .map((part) =>
              typeof part === "string"
                ? part
                : part?.type === "text"
                  ? part.text
                  : "",
            )
            .join("")
        : "";
  if (Buffer.byteLength(text) > 120000) throw new SecurityReviewError("size");
  if (!text.trim()) throw new SecurityReviewError("empty");
  const json = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(json);
  } catch {
    throw new SecurityReviewError("format");
  }
}
