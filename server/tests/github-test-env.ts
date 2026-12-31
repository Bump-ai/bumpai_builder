// Imported first by the GitHub unit tests, before service modules load dotenv.
process.env.REDIS_URI = '';
Object.assign(process.env, { NODE_ENV: 'test' });
