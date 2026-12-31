export type ProjectSecretRequest = {
  name: string;
  expectedRevision: number;
};

export function isNewProjectSecretName(name: unknown): name is string {
  return typeof name === "string" &&
    /^[A-Z][A-Z0-9_]{0,63}$/.test(name) &&
    !/^(BUMP_|LOVABLE_|VITE_)/.test(name);
}

export function readProjectSecretRequest(value: unknown): ProjectSecretRequest | undefined {
  if (!value || typeof value !== "object") return;
  const { name, expectedRevision } = value as Record<string, unknown>;
  if (!isNewProjectSecretName(name) || typeof expectedRevision !== "number" ||
    !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return;
  return { name, expectedRevision };
}
