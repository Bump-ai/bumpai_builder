export const PUBLIC_SITE_ORIGIN = process.env.NEXT_PUBLIC_SITE_ORIGIN || "https://builder.example.com";

export function publicCanonical(path: string) {
  return { canonical: PUBLIC_SITE_ORIGIN + path };
}
