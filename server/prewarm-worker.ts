import 'dotenv/config';
import express from 'express';
import mongoose from 'mongoose';
import { connectDB } from './services/db.js';
import { prewarmManager } from './services/PrewarmManager.js';

const port = Number(process.env.PORT) || 3001;

console.log("⚡ Starting as Dedicated Prewarm Worker...");

const waitForDatabase = async () => {
    console.log('[Prewarm Worker] Waiting for main app to initialize the database...');
    while (true) {
        try {
            if (!mongoose.connection.db) {
                console.log('[Prewarm Worker] mongoose.connection.db is undefined, waiting...');
            } else {
                const collections = await mongoose.connection.db.listCollections().toArray();
                if (collections.length > 0) {
                    console.log(`[Prewarm Worker] Confirmed database is initialized (${collections.length} collections found).`);
                    return;
                } else {
                    console.log(`[Prewarm Worker] Database is empty. Waiting for main app to create it...`);
                }
            }
        } catch (error) {
            console.error('[Prewarm Worker] Error checking collections:', error);
        }
        await new Promise(resolve => setTimeout(resolve, 5000));
    }
};

connectDB().then(async () => {
    console.log('[Server] Database connected for Prewarm Worker');
    await waitForDatabase();
    prewarmManager.start();
}).catch(e => {
    console.error('[Server] Fatal: DB connection failed', e);
    process.exit(1);
});

// Extremely lightweight server just for K8s health probes
const workerApp = express();
workerApp.get('/', (req, res) => res.status(200).send('Prewarm Worker OK'));
workerApp.get('/health', (req, res) => res.status(200).json({ status: 'ok', role: 'prewarm_worker' }));

workerApp.listen(port, () => {
    console.log(`🛡️ Prewarm Worker Health Probe listening on port ${port}`);
});
