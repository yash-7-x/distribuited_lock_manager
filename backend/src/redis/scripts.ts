/**
 * Compare-and-delete: release the lock only when the stored ownership token matches.
 * Returns 1 if released, 0 if the key is missing (expired), -1 if the token does not match.
 */
export const RELEASE_LOCK_LUA = `
local current = redis.call('GET', KEYS[1])
if not current then
  return 0
end
if current ~= ARGV[1] then
  return -1
end
redis.call('DEL', KEYS[1])
redis.call('DEL', KEYS[2])
return 1
`;

/**
 * Compare-and-renew: extend TTL only when the stored ownership token matches.
 * Returns 1 if renewed, 0 if the key is missing (expired), -1 if the token does not match.
 */
export const RENEW_LOCK_LUA = `
local current = redis.call('GET', KEYS[1])
if not current then
  return 0
end
if current ~= ARGV[1] then
  return -1
end
redis.call('PEXPIRE', KEYS[1], ARGV[2])
if redis.call('EXISTS', KEYS[2]) == 1 then
  redis.call('PEXPIRE', KEYS[2], ARGV[2])
end
return 1
`;

export const RELEASE_LEASE_LUA = RELEASE_LOCK_LUA;
export const RENEW_LEASE_LUA = RENEW_LOCK_LUA;
