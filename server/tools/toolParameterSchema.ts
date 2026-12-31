import { z } from 'zod';

interface ParameterSchema {
  type?: string;
  description?: string;
  enum?: unknown[];
  items?: ParameterSchema;
  properties?: Record<string, ParameterSchema>;
  required?: string[];
  additionalProperties?: boolean;
}

/** Preserve nested tool specifications when exposing Gemini-style tools through LangChain. */
export function toolParameterSchema(schema: ParameterSchema): z.ZodTypeAny {
  let result: z.ZodTypeAny;
  switch (schema.type?.toLowerCase()) {
    case 'object': {
      const properties = Object.fromEntries(Object.entries(schema.properties || {}).map(([key, definition]) => {
        const nested = toolParameterSchema(definition);
        return [key, schema.required?.includes(key) ? nested : nested.optional()];
      }));
      result = schema.additionalProperties === true ? z.object(properties).passthrough() : z.object(properties);
      break;
    }
    case 'array': result = z.array(schema.items ? toolParameterSchema(schema.items) : z.any()); break;
    case 'string': result = schema.enum?.length && schema.enum.every(value => typeof value === 'string')
      ? z.enum(schema.enum as [string, ...string[]]) : z.string(); break;
    case 'integer': result = z.number().int(); break;
    case 'number': result = z.number(); break;
    case 'boolean': result = z.boolean(); break;
    default: result = z.any();
  }
  return schema.description ? result.describe(schema.description) : result;
}
