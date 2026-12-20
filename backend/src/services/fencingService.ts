import type { DbClient, DbPool } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { AppError } from '../errors.js';

export class FencingService {
  constructor(private readonly pool: DbPool) {}

  async issueNextToken(resourceId: string): Promise<number> {
    const result = await this.pool.query<{ current_token: string }>(
      `
      INSERT INTO resource_fencing_tokens (resource_id, current_token, highest_accepted_token)
      VALUES ($1, 1, 0)
      ON CONFLICT (resource_id)
      DO UPDATE SET
        current_token = resource_fencing_tokens.current_token + 1,
        updated_at = NOW()
      RETURNING current_token
      `,
      [resourceId],
    );
    const token = Number(result.rows[0]?.current_token);
    if (!Number.isFinite(token) || token < 1) {
      throw new AppError(500, 'FENCING_TOKEN_FAILED', 'Failed to issue a fencing token');
    }
    return token;
  }

  async getTokenState(resourceId: string): Promise<{ currentToken: number; highestAcceptedToken: number }> {
    const result = await this.pool.query<{ current_token: string; highest_accepted_token: string }>(
      'SELECT current_token, highest_accepted_token FROM resource_fencing_tokens WHERE resource_id = $1',
      [resourceId],
    );
    const row = result.rows[0];
    return {
      currentToken: row ? Number(row.current_token) : 0,
      highestAcceptedToken: row ? Number(row.highest_accepted_token) : 0,
    };
  }

  /**
   * Validate the fencing token and apply a protected mutation in one transaction.
   * A token lower than the highest accepted token is rejected. Equal tokens are
   * allowed so the current holder can perform more than one write.
   */
  async withValidatedToken<T>(
    resourceId: string,
    fencingToken: number,
    mutate: (client: DbClient) => Promise<T>,
  ): Promise<T> {
    if (!Number.isInteger(fencingToken) || fencingToken < 1) {
      throw new AppError(400, 'INVALID_FENCING_TOKEN', 'A positive fencing token is required');
    }

    return withTransaction(this.pool, async (client) => {
      await client.query(
        `
        INSERT INTO resource_fencing_tokens (resource_id, current_token, highest_accepted_token)
        VALUES ($1, $2, 0)
        ON CONFLICT (resource_id) DO NOTHING
        `,
        [resourceId, fencingToken],
      );

      const locked = await client.query<{ highest_accepted_token: string; current_token: string }>(
        `
        SELECT highest_accepted_token, current_token
        FROM resource_fencing_tokens
        WHERE resource_id = $1
        FOR UPDATE
        `,
        [resourceId],
      );

      const row = locked.rows[0];
      if (!row) {
        throw new AppError(500, 'FENCING_ROW_MISSING', 'Fencing token row could not be locked');
      }

      const highestAccepted = Number(row.highest_accepted_token);
      if (fencingToken < highestAccepted) {
        throw new AppError(409, 'STALE_FENCING_TOKEN', 'Stale fencing token rejected by PostgreSQL', {
          resourceId,
          fencingToken,
          highestAcceptedToken: highestAccepted,
        });
      }

      const result = await mutate(client);

      await client.query(
        `
        UPDATE resource_fencing_tokens
        SET highest_accepted_token = GREATEST(highest_accepted_token, $2),
            current_token = GREATEST(current_token, $2),
            updated_at = NOW()
        WHERE resource_id = $1
        `,
        [resourceId, fencingToken],
      );

      return result;
    });
  }
}
