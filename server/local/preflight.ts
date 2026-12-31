import { assertLocalConfiguration } from './config.js';

// Import immediately after dotenv, before modules that create Redis clients or
// other service singletons. ESM evaluates this dependency before later imports.
assertLocalConfiguration();
