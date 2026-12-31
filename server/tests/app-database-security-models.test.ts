import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { getModelConfig } from "../config/llm_models.js";
import {
  createSecurityReviewModel,
  securityReviewContent,
} from "../services/app-security/review-model.js";
test("scan adapters call only the configured broker with exact models, bounded output and no tools", async () => {
  const before = [
    process.env.CREDENTIAL_BROKER_ENABLED,
    process.env.CREDENTIAL_BROKER_INTERNAL_URL,
  ];
  const app = express(),
    requests: any[] = [];
  app.use(express.json());
  app.post(/.*/, (req, res) => {
    requests.push({
      path: req.path,
      body: req.body,
      auth: req.headers.authorization || req.headers["x-api-key"],
    });
    const model = req.body.model,
      mode = req.body.messages?.at(-1)?.content,
      text =
        mode === "reasoning-only" ? null : JSON.stringify({ findings: [] });
    if (req.path.endsWith("/responses"))
      return res.json({
        id: "resp_fixture",
        object: "response",
        created_at: 1,
        status: "completed",
        error: null,
        incomplete_details: null,
        model,
        output: [
          {
            id: "msg_fixture",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text, annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      });
    if (req.path.endsWith("/messages"))
      return res.json({
        id: "msg_fixture",
        type: "message",
        role: "assistant",
        model,
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    res.json({
      id: "chatcmpl_fixture",
      object: "chat.completion",
      created: 1,
      model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: text,
            reasoning_content: "private synthetic reasoning",
          },
          finish_reason: mode === "truncated" ? "length" : "stop",
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  process.env.CREDENTIAL_BROKER_ENABLED = "true";
  process.env.CREDENTIAL_BROKER_INTERNAL_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const models = [
      "glm-5.3",
      "gpt-5.6-luna",
      "minimax-m3",
      "ollama:glm-5.2",
      "deepseek:deepseek-v4-pro",
      "openai:gpt-6.2-sol",
    ];
    for (const id of models) {
      const config = getModelConfig(id),
        client = createSecurityReviewModel(
          config,
          "fixture-broker-session",
          "security-fixture",
        );
      const response = await client.invoke(
        [
          { role: "system", content: "Return JSON only" },
          { role: "user", content: "Read-only synthetic review" },
        ],
        { signal: AbortSignal.timeout(10000) },
      );
      assert.deepEqual(securityReviewContent(response.content), {
        findings: [],
      });
      const request = requests.at(-1);
      assert.equal(request.body.model, config.modelString);
      assert.match(String(request.auth), /fixture-broker-session/);
      assert.equal(request.body.tools, undefined);
      assert.equal(
        request.body.max_output_tokens ??
          request.body.max_completion_tokens ??
          request.body.max_tokens,
        /^glm-5\./.test(config.modelString) ? 32768 : 10000,
      );
      if (id === "glm-5.3") {
        assert.equal(request.body.reasoning_effort, "high");
        assert.deepEqual(request.body.thinking, { type: "enabled" });
        assert.deepEqual(request.body.response_format, { type: "json_object" });
      }
      if (config.provider === "openai") {
        assert.equal(request.path, "/v1/providers/openai/responses/responses");
        assert.equal(request.body.reasoning.effort, "low");
        assert.equal(request.body.store, false);
      }
      assert.ok(request.path.includes(`/providers/${config.provider}/`));
    }
    assert.equal(requests.length, models.length);
    const glm = createSecurityReviewModel(
      getModelConfig("glm-5.3"),
      "fixture-broker-session",
      "security-fixture",
    );
    for (const mode of ["reasoning-only", "truncated"]) {
      const response = await glm.invoke([{ role: "user", content: mode }]);
      const finish = response.response_metadata.finish_reason;
      assert.equal(finish, mode === "truncated" ? "length" : "stop");
      assert.throws(
        () => securityReviewContent(response.content, finish),
        new RegExp(mode === "truncated" ? "truncated" : "empty"),
      );
    }
    assert.equal(requests.length, models.length + 2); // one request each, never an automatic retry
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    ["CREDENTIAL_BROKER_ENABLED", "CREDENTIAL_BROKER_INTERNAL_URL"].forEach(
      (key, i) => {
        if (before[i] === undefined) delete process.env[key];
        else process.env[key] = before[i];
      },
    );
  }
});
