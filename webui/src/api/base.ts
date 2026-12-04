// Copyright (c) ModelScope Contributors. All rights reserved.

/** fetch base URL for the api layer. '' in the browser (relative, same-origin); in node (headless runner in the vite middleware reusing the agent layer) it is loopback + port, so tool execution self-calls over HTTP on the exact same surface as the browser. The port is injected at startup by vite.config.ts into globalThis.__TRAINBENCH_PORT__, falling back to 5180 before injection. */
/** Header carrying the session token. Browsers refuse a header value with characters outside Latin-1 (fetch throws before the request leaves), so such a token is not sent at all: the server then answers 'no credential' instead. */
export function sessionKeyHeader(token?: string | null): Record<string, string> {
  const value = (token ?? '').trim();
  return value && /^[\x21-\x7e]+$/.test(value) ? { 'x-swift-api-key': value } : {};
}

export function apiBase(): string {
  if (typeof window !== 'undefined') return '';
  const port = (globalThis as { __TRAINBENCH_PORT__?: number }).__TRAINBENCH_PORT__ ?? 5180;
  return `http://127.0.0.1:${port}`;
}
