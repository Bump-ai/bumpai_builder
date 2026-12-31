import { localEnvironment, compose } from './local-env.mjs';
await compose(['up', '-d', '--wait', 'postgres'], localEnvironment());
console.log('Local Bump AI PostgreSQL is ready.');
