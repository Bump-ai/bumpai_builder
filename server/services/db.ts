// File: server/services/db.ts
import mongoose from 'mongoose';
import { ensureRunnerIndexes } from './runners/initializeRunnerIndexes.js';

// Look for MONGODB_URI (Atlas) first, fallback to DATABASE_URL (Old), then Localhost
const URI = process.env.MONGODB_URI || process.env.DATABASE_URL || 'mongodb://127.0.0.1:27017/bumpai_local';

export const connectDB = async (options: { maxPoolSize?: number } = {}) => {
  try {
    // Determine if we are in production to tweak settings if needed
    const isProd = process.env.NODE_ENV === 'production';

    const conn = await mongoose.connect(URI, {
      // Mongoose 6+ / 7+ defaults are usually fine, 
      // but explicitly setting these helps avoid deprecation warnings in older versions
      serverSelectionTimeoutMS: 5000,
      ...options,
    });

    await ensureRunnerIndexes();

    console.log(`✅ MongoDB Connected: ${conn.connection.host}`);
    console.log(`📂 Database: ${conn.connection.name}`);
    console.log('Runner V2 indexes verified.');
    
  } catch (error) {
    console.error('❌ MongoDB Connection Error:', error);
    process.exit(1);
  }
};

export const closeDB = async () => {
    await mongoose.connection.close();
    console.log('MongoDB connection closed.');
};
