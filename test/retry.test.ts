import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_TRANSIENT_RETRIES, transientRetryDelay } from "../src/retry.ts";

test("retries CLIProxyAPI's dropped-connection errors with backoff", () => {
	const dropped = { message: "read tcp 10.0.0.1: use of closed network connection" };
	assert.equal(transientRetryDelay(dropped, 1), 1000);
	assert.equal(transientRetryDelay(dropped, 3), 4000);
	assert.equal(transientRetryDelay({ message: "stream disconnected before completion: stream closed before response.completed" }, 1), 1000);
	assert.equal(transientRetryDelay({ message: "Invalid SSE data JSON" }, 2), 2000);
	assert.equal(transientRetryDelay(dropped, MAX_TRANSIENT_RETRIES + 1), undefined);
	assert.equal(transientRetryDelay({ message: "invalid api key" }, 1), undefined);
});
