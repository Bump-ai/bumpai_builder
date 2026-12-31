/** Public distribution metadata only. No deployment or request data. */
export function GET() {
  return Response.json({
    project: "Bump AI Builder",
    repository: "https://github.com/Bump-ai/bumpai_builder",
    lineage: "orchard-f27c.83a1.6b09",
    license: "LicenseRef-Bump-AI-Community-1.0",
  });
}
