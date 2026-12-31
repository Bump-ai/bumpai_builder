import {
  ChatOpenAICompletions,
  convertMessagesToCompletionsMessageParams,
} from '@langchain/openai';
import {
  BaseMessage,
  AIMessage,
} from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import type { CallbackManagerForLLMRun } from '@langchain/core/callbacks/manager';
import type { ChatCompletion, ChatCompletionChunk } from 'openai/resources/chat/completions';

interface KimiFields {
  model?: string;
  apiKey?: string;
  configuration?: Record<string, unknown>;
  streaming?: boolean;
  temperature?: number;
  [key: string]: unknown;
}

export class KimiChatOpenAICompletions extends ChatOpenAICompletions {
  constructor(fields?: KimiFields) {
    super(fields as any);
  }

  // Override to capture 'reasoning' field from Kimi API response
  protected override _convertCompletionsMessageToBaseMessage(
    message: any,
    rawResponse: ChatCompletion
  ) {
    const baseMessage = super._convertCompletionsMessageToBaseMessage(message, rawResponse);

    // Kimi API returns 'reasoning' instead of 'reasoning_content'
    if (message.reasoning) {
      const reasoningText = typeof message.reasoning === 'string'
        ? message.reasoning
        : message.reasoning?.text || JSON.stringify(message.reasoning);
      baseMessage.additional_kwargs.reasoning_content = reasoningText;
    }

    return baseMessage;
  }

  // Override to capture 'reasoning_text' from streaming deltas
  protected override _convertCompletionsDeltaToBaseMessageChunk(
    delta: any,
    rawResponse: ChatCompletionChunk,
    defaultRole?: any
  ) {
    const baseChunk = super._convertCompletionsDeltaToBaseMessageChunk(delta, rawResponse, defaultRole);

    // Kimi API streaming returns 'reasoning_text' in delta
    if (delta.reasoning_text) {
      baseChunk.additional_kwargs.reasoning_content = (baseChunk.additional_kwargs.reasoning_content || '') + delta.reasoning_text;
    }
    if (delta.reasoning_opaque) {
      baseChunk.additional_kwargs.reasoning_opaque = delta.reasoning_opaque;
    }

    return baseChunk;
  }

  private fixMessages(messages: BaseMessage[]): any[] {
    const mapped = convertMessagesToCompletionsMessageParams({
      messages,
      model: this.model,
    });

    const reasoningMap = new Map<string, string>();
    for (const msg of messages) {
      if (AIMessage.isInstance(msg) && msg.additional_kwargs?.reasoning_content) {
        const toolCalls = msg.tool_calls || msg.additional_kwargs?.tool_calls;
        if (toolCalls && Array.isArray(toolCalls)) {
          for (const tc of toolCalls) {
            const id = (tc as any).id as string | undefined;
            if (id) {
              reasoningMap.set(id, msg.additional_kwargs.reasoning_content as string);
            }
          }
        }
      }
    }

    return mapped.map((param: any) => {
      if (param.role === 'assistant' && param.tool_calls && Array.isArray(param.tool_calls)) {
        for (const tc of param.tool_calls) {
          if (tc.id && reasoningMap.has(tc.id)) {
            return { ...param, reasoning_content: reasoningMap.get(tc.id) };
          }
        }
      }
      return param;
    });
  }

  // Override non-streaming _generate to use fixMessages
  override async _generate(
    messages: BaseMessage[],
    options: this['ParsedCallOptions'],
    runManager?: CallbackManagerForLLMRun
  ): Promise<any> {
    const params = this.invocationParams(options);
    const fixedMessages = this.fixMessages(messages);

    if (params.stream) {
      const stream = this._streamResponseChunks(messages, options, runManager);
      const finalChunks: Record<number, ChatGenerationChunk> = {};
      for await (const chunk of stream) {
        const index = (chunk.generationInfo?.completion as number) ?? 0;
        if (finalChunks[index] === undefined) finalChunks[index] = chunk;
        else finalChunks[index] = finalChunks[index].concat(chunk);
      }
      const generations = Object.entries(finalChunks)
        .sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10))
        .map(([, value]) => value);
      return { generations, llmOutput: {} };
    }

    const data = await this.completionWithRetry(
      { ...params, stream: false, messages: fixedMessages },
      { signal: options?.signal, ...options?.options }
    );

    const generations = [];
    for (const part of data?.choices ?? []) {
      const generation = {
        text: part.message?.content ?? '',
        generationInfo: { finish_reason: part.finish_reason },
        message: this._convertCompletionsMessageToBaseMessage(
          part.message ?? { role: 'assistant' },
          data
        ),
      };
      generation.message = new AIMessage(
        Object.fromEntries(Object.entries(generation.message).filter(([key]) => !key.startsWith('lc_')))
      );
      generation.message.response_metadata = {
        ...generation.message.response_metadata,
        finish_reason: part.finish_reason,
      };
      generations.push(generation);
    }
    return { generations, llmOutput: { tokenUsage: {
      promptTokens: data?.usage?.prompt_tokens ?? 0,
      completionTokens: data?.usage?.completion_tokens ?? 0,
      totalTokens: data?.usage?.total_tokens ?? 0,
    } } };
  }

  // Override streaming to use fixMessages
  override async *_streamResponseChunks(
    messages: BaseMessage[],
    options: this['ParsedCallOptions'],
    runManager?: CallbackManagerForLLMRun
  ): AsyncGenerator<ChatGenerationChunk> {
    const fixedMessages = this.fixMessages(messages);
    const params = {
      ...this.invocationParams(options, { streaming: true }),
      messages: fixedMessages,
      stream: true as const,
    };

    let defaultRole: string | undefined;
    const streamIterable = await this.completionWithRetry(params, options);

    for await (const data of streamIterable) {
      if (options.signal?.aborted) return;
      const choice = data?.choices?.[0];
      if (!choice) continue;
      const { delta } = choice;
      if (!delta) continue;

      const chunk = this._convertCompletionsDeltaToBaseMessageChunk(delta, data, defaultRole as any);
      defaultRole = delta.role ?? defaultRole;

      if (typeof chunk.content !== 'string') continue;

      const generationInfo: Record<string, unknown> = {
        prompt: options.promptIndex ?? 0,
        completion: choice.index ?? 0,
      };
      if (choice.finish_reason != null) {
        generationInfo.finish_reason = choice.finish_reason;
        generationInfo.system_fingerprint = data.system_fingerprint;
        generationInfo.model_name = data.model;
        generationInfo.service_tier = data.service_tier;
      }
      if (this.logprobs) generationInfo.logprobs = choice.logprobs;

      const generationChunk = new ChatGenerationChunk({
        message: chunk,
        text: chunk.content,
        generationInfo,
      });
      yield generationChunk;
      await runManager?.handleLLMNewToken(generationChunk.text ?? '', generationInfo as any, undefined, undefined, undefined, { chunk: generationChunk });
    }
  }
}
