/**
 * Reads the built app's own primary brand colour so Bump can style the
 * confirmation emails it sends for that app. The value is resolved by the
 * browser from the app's compiled CSS, so any colour space Tailwind emits
 * (oklch, hsl, colour functions) arrives here already converted to sRGB.
 */
const PROBE_CLASS = 'bg-primary';
// Checked in order; the compiled utility is authoritative when it exists.
const THEME_PROPERTIES = ['--color-primary', '--primary', '--color-brand', '--brand', '--color-accent', '--accent'];

/** Runs inside the page, so every value it needs arrives as an argument. */
function readBrandColor({ probeClass, properties }) {
    function resolve(value) {
        if (typeof value !== 'string' || !value.trim()) return null;
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return null;
        // An invalid colour leaves fillStyle at its previous value, so two
        // different starting points reveal whether the browser accepted it.
        const accepted = ['#000000', '#ffffff'].map((sentinel) => {
            context.fillStyle = sentinel;
            context.fillStyle = value;
            return context.fillStyle;
        });
        if (accepted[0] !== accepted[1]) return null;
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
        // A translucent token cannot carry a solid button in an email client.
        if (alpha < 250) return null;
        return [red, green, blue].map((channel) => channel.toString(16).padStart(2, '0')).join('');
    }

    let found = null;
    const probe = document.createElement('div');
    probe.className = probeClass;
    probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;pointer-events:none';
    try {
        // Appended and removed within this one evaluation, so the app's layout,
        // lazy images and screenshots never observe the probe.
        document.body.appendChild(probe);
        found = resolve(getComputedStyle(probe).backgroundColor);
    } catch { /* The utility may not exist in this app's compiled CSS. */ }
    finally { probe.remove(); }

    if (!found) {
        const root = getComputedStyle(document.documentElement);
        for (const property of properties) {
            try { found = resolve(root.getPropertyValue(property)); }
            catch { found = null; }
            if (found) break;
        }
    }
    return found ? `#${found}` : null;
}

function createRuntimeBrandProbe(page) {
    return {
        /** Never throws: a missing brand colour only means an unbranded email. */
        async read({ timeoutMs = 2000 } = {}) {
            try {
                const color = await Promise.race([
                    page.evaluate(readBrandColor, { probeClass: PROBE_CLASS, properties: THEME_PROPERTIES }),
                    new Promise((resolve) => setTimeout(() => resolve(null), Math.max(100, Math.min(timeoutMs, 10000)))),
                ]);
                return typeof color === 'string' && /^#[0-9a-f]{6}$/.test(color) ? { color } : null;
            } catch {
                return null;
            }
        },
    };
}

module.exports = { createRuntimeBrandProbe, PROBE_CLASS, THEME_PROPERTIES };
