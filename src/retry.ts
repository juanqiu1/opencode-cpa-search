/**
 * CLIProxyAPI reports dropped upstream connections with messages OpenCode does not recognize as transient, which would
 * end the turn instead of retrying it.
 */
const TRANSIENT =
	/closed network connection|stream disconnected before completion: stream closed before response\.completed|invalid SSE data JSON/i;

export const MAX_TRANSIENT_RETRIES = 5;

/** Returns a retry delay for a transient CLIProxyAPI error OpenCode would not retry, or `undefined` to leave it. */
export function transientRetryDelay(error: { message: string }, attempt: number): number | undefined {
	if (attempt > MAX_TRANSIENT_RETRIES || !TRANSIENT.test(error.message)) return undefined;
	return Math.min(1000 * 2 ** Math.max(0, attempt - 1), 30_000);
}
