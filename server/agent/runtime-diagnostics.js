// Capture failures from the browser's network events: HTTP errors such as 404
// do not emit requestfailed, and Chromium's console text omits the failing URL.
function diagnosticUrl(value) {
    if (!value) return '';
    try {
        const url = new URL(value);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return `[${url.protocol} URL]`;
        url.username = '';
        url.password = '';
        url.hash = '';
        // Query values may contain session tokens, signed asset credentials or
        // customer filters. Keep the endpoint and parameter names, not values.
        for (const key of new Set(url.searchParams.keys())) url.searchParams.set(key, '[redacted]');
        return url.toString();
    } catch {
        return '[unknown URL]';
    }
}

function diagnosticText(value) {
    return String(value).replace(/https?:\/\/[^\s"'<>]+/g, diagnosticUrl);
}

function sourceLocation(location) {
    if (!location?.url) return '';
    const line = Number.isInteger(location.lineNumber) && location.lineNumber >= 0 ? `:${location.lineNumber + 1}` : '';
    const column = line && Number.isInteger(location.columnNumber) && location.columnNumber >= 0 ? `:${location.columnNumber + 1}` : '';
    return ` (${diagnosticUrl(location.url)}${line}${column})`;
}

function isDuplicateResourceConsole(entry, failures) {
    if (!entry.location?.url) return false;
    const http = entry.text.match(/^Failed to load resource: the server responded with a status of (\d{3})(?: \([^\r\n]*\))?$/);
    const network = entry.text.match(/^Failed to load resource: (net::ERR_[A-Z0-9_]+)$/);
    if (!http && !network) return false;
    // Match the original URL and failure, never the redacted display URL or
    // resource category. Unrelated application console errors remain failures.
    return failures.some(failure => failure.url === entry.location.url &&
        (http ? failure.status === Number(http[1]) : failure.networkError === network[1]));
}

function createRuntimeDiagnostics(page) {
    const errors = [];
    const consoleEntries = [];
    const failures = [];
    const describeRequest = request => ({
        url: request.url(),
        resourceType: request.resourceType(),
        method: request.method(),
    });
    const listeners = {
        pageerror: error => errors.push(`Uncaught Exception: ${diagnosticText(error.message)}`),
        crash: () => errors.push('Page crashed during the runtime check.'),
        console: message => consoleEntries.push({ type: message.type(), text: message.text(), location: message.location() }),
        response: response => {
            if (response.status() >= 400) failures.push({
                ...describeRequest(response.request()),
                status: response.status(),
                statusText: response.statusText(),
            });
        },
        requestfailed: request => failures.push({
            ...describeRequest(request),
            networkError: request.failure()?.errorText || 'Unknown network failure',
        }),
    };
    for (const [event, listener] of Object.entries(listeners)) page.on(event, listener);

    return {
        addError: error => errors.push(diagnosticText(error)),
        result() {
            const networkErrors = failures.map(failure => {
                const request = `[${failure.resourceType}] ${failure.method} ${diagnosticUrl(failure.url)}`;
                // Media stays fatal too: an external image is not proof that
                // it is optional or that the app has a working fallback.
                return failure.status
                    ? `HTTP Error: ${failure.status}${failure.statusText ? ` ${diagnosticText(failure.statusText)}` : ''} ${request}`
                    : `Network Error: ${request} - ${diagnosticText(failure.networkError)}`;
            });
            const consoleErrors = consoleEntries
                .filter(entry => entry.type === 'error' && !isDuplicateResourceConsole(entry, failures))
                .map(entry => `Console Error: ${diagnosticText(entry.text)}${sourceLocation(entry.location)}`);
            return {
                errors: [...new Set([...errors, ...networkErrors, ...consoleErrors])],
                logs: consoleEntries.map(entry => `[${entry.type}] ${diagnosticText(entry.text)}${sourceLocation(entry.location)}`),
            };
        },
        dispose() {
            for (const [event, listener] of Object.entries(listeners)) page.off(event, listener);
        },
    };
}

module.exports = { createRuntimeDiagnostics, diagnosticUrl };
