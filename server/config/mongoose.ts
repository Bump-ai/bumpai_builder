// File: server/config/mongoose.ts
import mongoose from 'mongoose';

const MONGODB_URI = process.env.DATABASE_URL; 
if (!MONGODB_URI) {
  throw new Error(
    'Please define the DATABASE_URL environment variable inside your .env file'
  );
}

export const connectToDB = async (): Promise<void> => {
  if (mongoose.connection.readyState >= 1) {
    console.log('✅ Already connected to MongoDB');
    return;
  }

  try {
    console.log('Attempting to connect to MongoDB...');
    await mongoose.connect(MONGODB_URI);
    console.log('✅ Connected to MongoDB successfully');
  } catch (error) {
    console.error('❌ MongoDB connection failed:', error);
    process.exit(1);
  }
};

export const closeConnection = async (): Promise<void> => {
  try {
    await mongoose.connection.close();
    console.log('✅ MongoDB connection closed');
  } catch (error) {
    console.error('❌ Error closing MongoDB connection:', error);
  }
};

mongoose.connection.on('disconnected', () => {
  console.log('MongoDB disconnected.');
});

// REMOVED: The process.on('SIGINT') block was causing the server to exit 
// before it could clean up child processes.