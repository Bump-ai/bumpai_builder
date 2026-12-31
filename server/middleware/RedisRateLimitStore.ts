import Redis from "ioredis";
import type { IncrementResponse, Options, Store } from "express-rate-limit";

const INCREMENT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("PTTL", KEYS[1])
if count == 1 or ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

const DECREMENT_SCRIPT = `
local count = redis.call("DECR", KEYS[1])
if count <= 0 then
  redis.call("DEL", KEYS[1])
end
return count
`;

/** Shared fixed-window store used when the application is running on multiple replicas. */
export class RedisRateLimitStore implements Store {
  readonly localKeys = false;
  private readonly redis: Redis;
  private windowMs = 60_000;

  constructor(
    redisUri: string,
    readonly prefix: string,
  ) {
    this.redis = new Redis(redisUri, {
      lazyConnect: true,
      connectTimeout: 2_000,
      maxRetriesPerRequest: 1,
    });
    this.redis.on("error", (error) => {
      console.error("[RateLimit] Redis store error:", error.message);
    });
  }

  init(options: Options) {
    this.windowMs = options.windowMs;
  }

  private key(value: string): string {
    return `${this.prefix}${value}`;
  }

  async increment(key: string): Promise<IncrementResponse> {
    const result = await this.redis.eval(
      INCREMENT_SCRIPT,
      1,
      this.key(key),
      String(this.windowMs),
    );
    if (!Array.isArray(result) || result.length < 2) {
      throw new Error("Redis rate-limit increment returned an invalid response.");
    }
    const totalHits = Number(result[0]);
    const ttlMs = Number(result[1]);
    if (!Number.isInteger(totalHits) || totalHits < 1 || !Number.isFinite(ttlMs)) {
      throw new Error("Redis rate-limit increment returned invalid counter values.");
    }
    return {
      totalHits,
      resetTime: new Date(Date.now() + Math.max(0, ttlMs)),
    };
  }

  async decrement(key: string): Promise<void> {
    await this.redis.eval(DECREMENT_SCRIPT, 1, this.key(key));
  }

  async resetKey(key: string): Promise<void> {
    await this.redis.del(this.key(key));
  }

  async shutdown(): Promise<void> {
    if (this.redis.status !== "end") await this.redis.quit();
  }
}

export function supportTicketRateLimitStore(): Store | undefined {
  const redisUri = process.env.REDIS_URI?.trim();
  return redisUri
    ? new RedisRateLimitStore(redisUri, "rate-limit:support-ticket:")
    : undefined;
}
