import test from "node:test";
import assert from "node:assert/strict";
import { AppFunctionExecution } from "../models/AppFunctionExecution.mongoose.js";
import { AppFunctionInvocation } from "../models/AppFunction.mongoose.js";
import { AppJob, AppJobOccurrence } from "../models/AppJob.mongoose.js";

test("Function and Job JSON payloads preserve empty objects, nested values and null", () => {
  for (const Model of [AppFunctionExecution, AppJob, AppJobOccurrence]) {
    for (const input of [{}, { nested: {}, items: [{}, null, []] }, null]) {
      const serialized = JSON.parse(
        JSON.stringify(new Model({ input }).toObject()),
      );
      assert.deepEqual(serialized.input, input, Model.modelName);
    }
  }
  for (const Model of [AppFunctionExecution, AppFunctionInvocation]) {
    const serialized = JSON.parse(
      JSON.stringify(new Model({ result: {} }).toObject()),
    );
    assert.deepEqual(serialized.result, {}, Model.modelName);
  }
});
