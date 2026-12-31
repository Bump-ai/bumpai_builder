import { load } from 'cheerio';
import { createPublicHtmlDownloader } from './RemoteImageImportService.js';

const download = createPublicHtmlDownloader();

export function summarizeWebsite(html: string, url: string) {
  const $ = load(html);
  const compact = (text: string) => text.replace(/\s+/g, ' ').trim();
  const title = compact($('title').first().text()).slice(0, 180);
  const description = compact($('meta[name="description"]').attr('content') || '').slice(0, 500);
  const metadata = ['og:title', 'og:description', 'twitter:title', 'twitter:description'].flatMap(name => {
    const value = compact($(`meta[property="${name}"], meta[name="${name}"]`).first().attr('content') || '').slice(0, 500);
    return value ? [`${name}: ${value}`] : [];
  });
  $('script, noscript, style, template, iframe, svg, [hidden]').remove();
  const sections = $('h1, h2, h3, nav, main section, img, button, form').slice(0, 60).map((_index, node) => {
    const element = $(node);
    const text = compact(element.attr('alt') || element.attr('aria-label') || element.text()).slice(0, 220);
    return text ? `${node.tagName}: ${text}` : '';
  }).get().filter(Boolean);
  const text = compact($('body').text()).slice(0, 12_000);
  return { url, title, reference: [
    `Public page: ${url}`, `Title: ${title}`, `Description: ${description}`, ...metadata,
    '', 'Page structure:', ...sections, '', 'Page text:', text,
  ].join('\n') };
}

export async function readWebsiteReference(url: string, signal?: AbortSignal) {
  const page = await download(url, { signal });
  return summarizeWebsite(page.html, page.url);
}
