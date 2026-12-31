'use strict';
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');

const MAX_HOLD_MS = 240000;

/** Private agent IPC. This file contains no credentials and exposes no HTTP route in Vite. */
function createPreviewUpdates(controlFile, now = Date.now) {
    const holds = new Map();
    let flush = randomUUID();
    function persist() {
        const time = now();
        for (const [id, expiresAt] of holds) if (expiresAt <= time) holds.delete(id);
        const value = { version: 1, flush, holds: [...holds].map(([id, expiresAt]) => ({ id, expiresAt })) };
        const temporary = `${controlFile}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
            fs.renameSync(temporary, controlFile);
        } finally { fs.rmSync(temporary, { force: true }); }
        return { success: true, active: holds.size };
    }
    return {
        begin(id) {
            if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(id)) throw new Error('Invalid preview batch ID');
            // Retry is idempotent: it never extends a hold past its original deadline.
            if (!holds.has(id)) {
                if (holds.size >= 32) throw new Error('Too many preview batches');
                holds.set(id, now() + MAX_HOLD_MS);
            }
            return persist();
        },
        end(id) {
            holds.delete(id);
            if (!holds.size) flush = randomUUID();
            return persist();
        },
        flush() { flush = randomUUID(); return persist(); },
        reset() { holds.clear(); flush = randomUUID(); return persist(); },
    };
}
module.exports = { createPreviewUpdates, MAX_HOLD_MS };
