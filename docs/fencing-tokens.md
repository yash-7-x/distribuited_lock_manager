# Fencing tokens

## Why a lock is not enough

A Redis lock with a TTL can expire while the original holder is still running. After expiry, another worker can acquire the same resource. If the first worker later writes, the storage system needs a way to reject that delayed write.

A fencing token is a monotonically increasing number issued on every successful lock acquisition. The protected resource remembers the highest token it has accepted and rejects any lower token.

## How this project issues tokens

Fencing tokens are **not** stored in Redis and are **not** derived from the lock TTL.

On every successful `SET key token NX PX ttl`:

1. The backend generates a cryptographically random ownership token for Redis compare-and-delete / compare-and-renew.
2. PostgreSQL atomically increments `resource_fencing_tokens.current_token` for that resource.
3. The new counter value is returned as the fencing token.

The counter lives in PostgreSQL, so lock expiry in Redis does not reset it.

## How writes are validated

Protected inventory updates run in a single PostgreSQL transaction:

1. `SELECT ... FOR UPDATE` on the fencing row.
2. Reject the operation if `incoming_token < highest_accepted_token`.
3. Update product stock with `WHERE stock >= quantity`.
4. Insert the purchase row.
5. Set `highest_accepted_token = GREATEST(highest_accepted_token, incoming_token)`.
6. Commit.

Equal tokens are accepted so the current holder can perform more than one write. Lower tokens are rejected.

## Assumptions and limitations

- This implementation assumes PostgreSQL remains the durable source of fencing counters.
- If Redis loses lock keys, two clients might briefly believe they can try to write. Fencing tokens still protect PostgreSQL as long as the counter table survives.
- If PostgreSQL loses `resource_fencing_tokens` or is restored from an old backup, counters can move backwards. That is unsafe. Production systems need durable, replicated storage and a recovery procedure that never rewinds fencing tokens.
- Redis failover without persistence or with asynchronous replication can drop a lock before its TTL. Fencing tokens reduce the damage of that class of failure; they do not make a single Redis node a consensus system.
- The ownership token and the fencing token are different values. The ownership token proves who may release or renew the Redis key. The fencing token proves that a write is not older than a write the database already accepted.
