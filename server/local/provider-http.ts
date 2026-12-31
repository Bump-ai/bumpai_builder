import type { Response } from 'express';

/** Offline transport fixture for exercising authenticated broker requests. */
export function sendLocalProviderResponse(res: Response, adapter: string, path: string, body?: Buffer) {
  let request: Record<string, unknown>;
  try { request = body ? JSON.parse(body.toString('utf8')) : {}; }
  catch { return res.status(400).json({ error: 'Invalid provider JSON' }); }
  const text = 'Local provider response. No external request was made.';
  const model = typeof request.model === 'string' ? request.model : 'local-fixture';
  const id = 'local-provider-response';
  const streaming = request.stream === true || path.includes('streamGenerateContent');
  const event = (name: string | null, value: unknown) => `${name ? `event: ${name}\n` : ''}data: ${JSON.stringify(value)}\n\n`;
  res.setHeader('Cache-Control', 'no-store');
  if (streaming) res.setHeader('Content-Type', 'text/event-stream');

  if (adapter.endsWith('/generative')) {
    const response = { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 } };
    return streaming ? res.end(event(null, response)) : res.json(response);
  }
  if (adapter.endsWith('/anthropic')) {
    const message = { id, type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } };
    if (!streaming) return res.json(message);
    return res.end([
      event('message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }),
      event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
      event('content_block_stop', { type: 'content_block_stop', index: 0 }),
      event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } }),
      event('message_stop', { type: 'message_stop' }),
    ].join(''));
  }
  if (path.includes('/responses')) {
    const item = { id: 'local-message', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
    const response = { id, object: 'response', model, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } };
    if (!streaming) return res.json(response);
    return res.end([
      event('response.created', { type: 'response.created', response: { ...response, status: 'in_progress', output: [] }, sequence_number: 0 }),
      event('response.output_item.added', { type: 'response.output_item.added', item: { ...item, status: 'in_progress', content: [] }, output_index: 0, sequence_number: 1 }),
      event('response.content_part.added', { type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] }, sequence_number: 2 }),
      event('response.output_text.delta', { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text, sequence_number: 3 }),
      event('response.output_text.done', { type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text, sequence_number: 4 }),
      event('response.output_item.done', { type: 'response.output_item.done', item, output_index: 0, sequence_number: 5 }),
      event('response.completed', { type: 'response.completed', response, sequence_number: 6 }),
    ].join(''));
  }
  const response = { id, object: 'chat.completion', created: 1, model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
  if (!streaming) return res.json(response);
  return res.end(event(null, { ...response, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }) +
    event(null, { ...response, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');
}
