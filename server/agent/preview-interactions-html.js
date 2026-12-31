const { Transform } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');

const previewInteractionsPath = '/__bump_preview_interactions.js';

function previewInteractionsHtml() {
    return injectDocumentScript('<script defer src="' + previewInteractionsPath + '"></script>');
}

function injectDocumentScript(script) {
    const decoder = new StringDecoder('utf8');
    let pending = '';
    let injected = false;
    const inject = (html) => {
        const head = /<\/head\s*>/i.exec(html);
        if (head) return html.slice(0, head.index) + script + html.slice(head.index);
        return html + script;
    };
    return new Transform({
        transform(chunk, _encoding, done) {
            if (injected) return done(null, decoder.write(chunk));
            pending += decoder.write(chunk);
            const head = /<\/head\s*>/i.test(pending);
            if (head || pending.length > 65_536) {
                injected = true;
                const html = head ? inject(pending) : pending;
                pending = '';
                return done(null, html);
            }
            done();
        },
        flush(done) {
            const remaining = decoder.end();
            done(null, injected ? remaining : inject(pending + remaining));
        },
    });
}

module.exports = { previewInteractionsPath, previewInteractionsHtml, injectDocumentScript };

