const { randomUUID } = require('node:crypto');
const { diagnosticUrl } = require('./runtime-diagnostics');

// Observe the real browser layout. In particular, do not set loading="eager",
// scroll, call decode(), or resize images: those can conceal broken lazy layout.
async function createRuntimeImageCheck(page) {
    const stateKey = `__bumpImageErrors_${randomUUID()}`;
    await page.addInitScript(({ stateKey }) => {
        const errors = [];
        Object.defineProperty(window, stateKey, { value: errors });
        document.addEventListener('error', event => {
            if (!(event.target instanceof HTMLImageElement) || errors.length >= 100) return;
            // Capture before a component's onError replaces or hides the img.
            errors.push({ source: event.target.currentSrc || event.target.src, alt: event.target.alt });
        }, true);
    }, { stateKey });

    const readState = () => page.evaluate(({ stateKey }) => {
        const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        const intersect = (a, b, x = true, y = true) => ({
            left: x ? Math.max(a.left, b.left) : a.left,
            right: x ? Math.min(a.right, b.right) : a.right,
            top: y ? Math.max(a.top, b.top) : a.top,
            bottom: y ? Math.min(a.bottom, b.bottom) : a.bottom,
        });
        const hidden = style => style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) ||
            style.contentVisibility === 'hidden' || Number.parseFloat(style.opacity || '1') === 0;
        const clipped = value => ['hidden', 'clip', 'scroll', 'auto'].includes(value);
        const visibleRegion = (element, rectangle) => {
            let region = intersect(rectangle, viewport);
            for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
                const style = getComputedStyle(ancestor);
                if (hidden(style)) return false;
                if (ancestor !== element && (clipped(style.overflowX) || clipped(style.overflowY))) {
                    region = intersect(region, ancestor.getBoundingClientRect(), clipped(style.overflowX), clipped(style.overflowY));
                }
            }
            return region.right - region.left > 0 && region.bottom - region.top > 0;
        };
        const images = [];
        for (const img of document.images) {
            const rect = img.getBoundingClientRect();
            let collapsed = false;
            if (!visibleRegion(img, rect)) {
                // A common lazy-loading deadlock: a full-width image has zero
                // height within its visible, reserved aspect-ratio frame. Do
                // not flag arbitrary zero-size trackers or hidden carousels.
                const parent = img.parentElement;
                const parentRect = parent?.getBoundingClientRect();
                const parentStyle = parent && getComputedStyle(parent);
                collapsed = rect.height === 0 && rect.width >= 32 && parentRect?.height >= 32 &&
                    parentStyle.aspectRatio !== 'auto' && parentStyle.aspectRatio !== 'auto / auto' &&
                    rect.width >= parentRect.width * 0.9 && visibleRegion(img, parentRect);
                if (!collapsed) continue;
            }
            const source = img.currentSrc || img.getAttribute('src') && img.src || '';
            images.push({
                source, alt: img.alt,
                status: collapsed ? 'collapsed' : !source ? 'empty' : !img.complete ? 'pending' :
                    img.naturalWidth > 0 && img.naturalHeight > 0 ? 'ready' : 'broken',
            });
        }
        return { images, errors: window[stateKey] || [] };
    }, { stateKey });

    return {
        async check({ timeoutMs = 4000, pollMs = 100, settleMs = 300 } = {}) {
            const started = Date.now();
            const deadline = started + timeoutMs;
            let state;
            let previousSignature;
            let stableSince = started;
            do {
                state = await readState();
                const signature = JSON.stringify(state.images);
                if (signature !== previousSignature) stableSince = Date.now();
                previousSignature = signature;
                if (!state.images.some(image => image.status === 'pending' || image.status === 'collapsed') &&
                    Date.now() - stableSince >= settleMs) break;
                const remaining = deadline - Date.now();
                if (remaining <= 0) break;
                await page.waitForTimeout(Math.min(pollMs, remaining));
            } while (Date.now() <= deadline);

            const describe = image => {
                const alt = String(image.alt || '').replace(/https?:\/\/[^\s"'<>]+/g, diagnosticUrl).replace(/\s+/g, ' ').slice(0, 120);
                return `${alt ? JSON.stringify(alt) : '[unnamed image]'} (${image.source ? diagnosticUrl(image.source) : '[missing src]'})`;
            };
            const errors = state.errors.map(image => `Image Error: ${describe(image)} failed to load or decode.`);
            for (const image of state.images) {
                if (image.status === 'ready') continue;
                if (image.status === 'broken' && state.errors.some(error => error.source === image.source)) continue;
                const reason = {
                    pending: 'did not finish loading within the runtime image check deadline',
                    collapsed: 'has zero rendered height inside a visible image frame; give the image a stable layout so it can load normally',
                    empty: 'has no image source',
                    broken: 'did not decode into a usable image',
                }[image.status];
                errors.push(`Image Error: ${describe(image)} ${reason}.`);
            }
            return { errors: [...new Set(errors)], checkedImages: state.images.length };
        },
    };
}

module.exports = { createRuntimeImageCheck };
