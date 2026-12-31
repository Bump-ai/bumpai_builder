export interface WebsiteCandidate { id: string; url: string; route: string; label: string; source: 'starting page' | 'navigation' | 'sitemap'; blocked?: string }
export type PreviewViewport = 'desktop' | 'mobile';
export interface WebsiteSourceScreenshot { viewport: PreviewViewport; jpeg: string }
export interface WebsitePage { id: string; url: string; route: string; title: string; description: string; reference: string; metadata: Record<string, string>; structuredData?: string[]; links: { label: string; route: string }[]; assetIds: string[]; styles: string[]; sha256: string; screenshots?: WebsiteSourceScreenshot[] }
export interface WebsiteAsset { id: string; sourceUrl: string; localPath: string; mimeType: string; base64: string }
export interface WebsiteImportManifest { version: 1; origin: string; pages: WebsitePage[]; assets: WebsiteAsset[]; warnings: string[]; capturedAt: string }
export interface WebsiteDiscovery { id: string; origin: string; candidates: WebsiteCandidate[]; warnings: string[]; expiresAt: string }
export interface WebsiteImportSelection { id: string; candidateIds: string[] }
export const WEBSITE_IMPORT_BUSY = 'WEBSITE_IMPORT_BUSY';
export const websiteImportIdFromPrompt = (prompt: string) => /^Rebuild my selected website pages from approved import ([a-f0-9-]{36})\./.exec(prompt)?.[1];
export const IMPORT_BUILD_TOOLS = new Set(['inspect_preview', 'get_website_import', 'read_imported_page', 'list_import_assets', 'request_import_pages', 'get_context', 'list_files', 'read_file', 'create_file', 'write_file', 'replace_in_file', 'append_to_file', 'set_app_name', 'build_project', 'create_tasks', 'add_task', 'get_tasks', 'next_task', 'get_task', 'update_task', 'remove_task', 'move_task', 'remove_all_tasks']);
