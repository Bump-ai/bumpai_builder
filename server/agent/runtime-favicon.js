const { createHash } = require('node:crypto');
const { diagnosticUrl } = require('./runtime-diagnostics');

const MAX_ICON_BYTES = 1024 * 1024;
const MAX_ICONS = 32;
// Exact contents of the stock template assets, independent of their filenames.
const STARTER_ICON_HASHES = new Set([
    '4a748afd443918bb16591c834c401dae33e87861ab5dbad0811c3a3b4a9214fb',
    '35ef61ed53b323ae94a16a8ec659b3d0af3880698791133f23b084085ab1c2e5',
]);
const REPAIR = 'Reuse this app\'s own logo as a local asset under public/ and correct its <link rel="icon"> in index.html. Preserve custom icons and light/dark variants, then rebuild.';
const isStarterIcon = body => STARTER_ICON_HASHES.has(createHash('sha256').update(body.toString('utf8').trim()).digest('hex'));

function createRuntimeFaviconCheck(page) {
    return {
        async check({ timeoutMs = 4000 } = {}) {
            const deadline = Date.now() + Math.max(100, Math.min(timeoutMs, 10000));
            const errors = [];
            let verificationContext;
            let checkedIcons = 0;
            const fail = (source, reason) => errors.push(`Favicon Error: ${source ? `${diagnosticUrl(source)} ` : ''}${reason}. ${REPAIR}`);
            try {
                const { origin, icons } = await page.evaluate(() => ({
                    origin: location.origin,
                    icons: [...document.head.querySelectorAll('link')]
                        .filter(link => link.rel.split(/\s+/).some(token => token.toLowerCase() === 'icon'))
                        .map(link => ({ source: link.getAttribute('href')?.trim() ? link.href : '', type: link.type })),
                }));
                if (!icons.length) {
                    fail('', 'index.html has no explicit browser favicon');
                    return { errors, checkedIcons };
                }
                if (icons.length > MAX_ICONS) {
                    fail('', `index.html declares more than ${MAX_ICONS} favicon links; keep only the intended icons and theme variants`);
                    return { errors, checkedIcons };
                }

                // Decode fetched bytes in a separate blank browser context. This
                // never alters the app's DOM, lazy images, styles, CSP, or links.
                verificationContext = await page.context().browser().newContext();
                const verificationPage = await verificationContext.newPage();
                for (const icon of icons) {
                    checkedIcons++;
                    if (!icon.source) { fail('', 'a browser favicon link has an empty href'); continue; }
                    if (Date.now() >= deadline) { fail(icon.source, 'verification exceeded its time limit'); continue; }
                    let url;
                    try { url = new URL(icon.source); }
                    catch { fail('', 'a browser favicon link has an invalid href'); continue; }
                    let dataUrl;
                    if (url.protocol === 'data:') {
                        if (!/^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i.test(icon.source)) {
                            fail(icon.source, 'the embedded favicon is not an image'); continue;
                        }
                        if (icon.source.length > MAX_ICON_BYTES * 2) {
                            fail(icon.source, 'the embedded favicon exceeds the image size limit'); continue;
                        }
                        try {
                            // The image data: scheme is already checked above;
                            // this cannot issue a network request. Use the data
                            // URL byte decoder so percent-encoded binary images
                            // are not corrupted by UTF-8 string decoding.
                            const embedded = await fetch(icon.source, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
                            const body = Buffer.from(await embedded.arrayBuffer());
                            if (body.length > MAX_ICON_BYTES) {
                                fail(icon.source, 'the embedded favicon exceeds the image size limit'); continue;
                            }
                            if (isStarterIcon(body)) {
                                fail(icon.source, 'the favicon still contains the stock Vite or React logo'); continue;
                            }
                        } catch {
                            fail(icon.source, 'the embedded favicon could not be decoded'); continue;
                        }
                        dataUrl = icon.source;
                    } else {
                        if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin || url.username || url.password) {
                            fail(icon.source, 'the favicon is not a durable same-origin asset; import the exact verified logo locally instead of using an external or temporary URL'); continue;
                        }
                        let body;
                        let mimeType;
                        let fetched = false;
                        for (let redirects = 0; redirects <= 3; redirects++) {
                            let response;
                            try {
                                // Disable automatic redirects so this check never
                                // follows a local URL onto an arbitrary origin.
                                response = await page.context().request.get(url.href, {
                                    timeout: Math.max(1, deadline - Date.now()), maxRedirects: 0,
                                });
                                const status = response.status();
                                if (status >= 300 && status < 400) {
                                    const location = response.headers().location;
                                    const redirected = location && new URL(location, url);
                                    if (!redirected || redirected.origin !== origin || !['http:', 'https:'].includes(redirected.protocol) || redirected.username || redirected.password) {
                                        fail(icon.source, 'the favicon redirects outside the app or to an invalid location'); break;
                                    }
                                    if (redirects === 3) { fail(icon.source, 'the favicon has too many redirects'); break; }
                                    url = redirected;
                                    continue;
                                }
                                if (!response.ok()) { fail(icon.source, `the browser favicon returned HTTP ${status}`); break; }
                                body = await response.body();
                                mimeType = response.headers()['content-type']?.split(';')[0].trim() || icon.type || 'application/octet-stream';
                                if (body.length > MAX_ICON_BYTES) { fail(icon.source, 'the favicon exceeds the image size limit'); break; }
                                if (isStarterIcon(body)) {
                                    fail(icon.source, 'the favicon still contains the stock Vite or React logo'); break;
                                }
                                dataUrl = `data:${mimeType};base64,${body.toString('base64')}`;
                                fetched = true;
                                break;
                            } catch {
                                fail(icon.source, Date.now() >= deadline - 10 ? 'the favicon did not finish loading within the verification deadline' : 'the favicon could not be fetched');
                                break;
                            } finally {
                                await response?.dispose();
                            }
                        }
                        if (!fetched) continue;
                    }
                    const decoded = await verificationPage.evaluate(({ source, timeout }) => new Promise(resolve => {
                        const image = new Image();
                        let done = false;
                        const finish = result => {
                            if (done) return;
                            done = true;
                            clearTimeout(timer);
                            image.onload = null;
                            image.onerror = null;
                            image.removeAttribute('src');
                            resolve(result);
                        };
                        const timer = setTimeout(() => finish('timeout'), timeout);
                        image.onload = () => image.decode().then(
                            () => finish(image.naturalWidth > 0 && image.naturalHeight > 0 ? 'decoded' : 'invalid'),
                            () => finish('invalid'),
                        );
                        image.onerror = () => finish('invalid');
                        image.src = source;
                    }), { source: dataUrl, timeout: Math.max(1, deadline - Date.now()) });
                    if (decoded !== 'decoded') fail(icon.source, decoded === 'timeout'
                        ? 'the favicon did not decode within the verification deadline'
                        : 'the favicon did not decode into a usable image; a missing file, HTML fallback, or corrupt image cannot be used as a browser icon');
                }
            } catch {
                fail('', 'browser favicon verification could not complete');
            } finally {
                await verificationContext?.close();
            }
            return { errors: [...new Set(errors)], checkedIcons };
        },
    };
}

module.exports = { createRuntimeFaviconCheck };
