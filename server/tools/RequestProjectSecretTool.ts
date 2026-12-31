import { AppDatabaseError } from "../services/app-database/config.js";
import { databaseActor } from "../services/app-database/service.js";
import { listProjectSecrets } from "../services/app-database/secrets.js";
import { isNewProjectSecretName } from "../../src/lib/builder/secret-request.js";

export const REQUEST_PROJECT_SECRET_TOOL = "request_project_secret";

export class RequestProjectSecretTool {
  readonly name = REQUEST_PROJECT_SECRET_TOOL;
  readonly description = "Open a secure chat form for the project owner to add a missing private runtime credential, or replace an existing one when the owner explicitly asks. Provide only its name and action. Never ask the user to paste a value into chat, pass it as a tool argument, or copy it to app files. Public Vite configuration does not belong here.";

  constructor(private readonly aiProjectId: string, private readonly userId?: string) {}

  toGeminiFunction() {
    return {
      name: this.name,
      description: this.description,
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Uppercase environment-style secret name, e.g. EXAMPLE_API_KEY." },
          action: { type: "string", enum: ["add", "replace"] },
        },
        required: ["name", "action"],
        additionalProperties: false,
      },
    };
  }

  async execute(input: unknown) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => key !== "name" && key !== "action")) {
      throw new AppDatabaseError("Provide only the secret name and action.");
    }
    const { name, action } = input as Record<string, unknown>;
    if (!isNewProjectSecretName(name) || (action !== "add" && action !== "replace")) {
      throw new AppDatabaseError("Use a valid private secret name and select add or replace.");
    }
    const actor = await databaseActor(this.aiProjectId, this.userId);
    if (actor.role !== "owner") {
      throw new AppDatabaseError("Only the project owner can manage secrets.", "APP_DATABASE_FORBIDDEN", 403);
    }
    const { secrets } = await listProjectSecrets(actor.projectId);
    const existing = secrets.find(secret => secret.name === name);
    if (action === "add" && existing) {
      return { success: true, status: "already_saved", instructions: "The secret is saved. Its value is private. Function access still requires an owner grant." };
    }
    if (action === "replace" && !existing) {
      return { success: false, instructions: "This secret does not exist. Use add to request a new secret." };
    }
    return {
      success: true,
      status: "awaiting_owner_input",
      secretRequest: { name, expectedRevision: existing?.revision ?? 0 },
      instructions: "The secure chat form is shown to the owner. Explain what the credential is for. The value has not been saved yet. Ask the owner to use the form, then tell you to continue if there is more work. The form never grants Function access.",
    };
  }
}
