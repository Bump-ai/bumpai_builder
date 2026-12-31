/** The last browser's absence is recorded atomically, including reconnects between controller polls. */
export const PRESENCE_LEASE_LUA = `
local now = tonumber(ARGV[2])
local last = redis.call('ZREVRANGE', KEYS[1], 0, 0, 'WITHSCORES')
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if ARGV[1] == 'refresh' then
  redis.call('ZADD', KEYS[1], now + tonumber(ARGV[3]), ARGV[4])
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]) * 4)
elseif ARGV[1] == 'release' then
  redis.call('ZREM', KEYS[1], ARGV[4])
end
local count = redis.call('ZCARD', KEYS[1])
local emptySince = 0
if count > 0 then
  redis.call('HDEL', KEYS[2], 'emptySince')
  local latest = redis.call('ZREVRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  redis.call('HSET', KEYS[2], 'lastExpiry', latest[2])
else
  emptySince = tonumber(redis.call('HGET', KEYS[2], 'emptySince'))
  if not emptySince then
    emptySince = now
    local deadline = tonumber(last[2] or redis.call('HGET', KEYS[2], 'lastExpiry'))
    if deadline and deadline <= now then emptySince = deadline end
    redis.call('HSET', KEYS[2], 'emptySince', emptySince)
  end
end
redis.call('PEXPIRE', KEYS[2], 7200000)
return {count, emptySince}
`;
