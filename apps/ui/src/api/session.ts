import type { HttpClient } from './http.js';

export async function bootstrapFromHash(
  client: HttpClient,
  hash: string,
): Promise<{ csrf: string }> {
  const token = new URLSearchParams(hash).get('bootstrap');
  if (!token) throw Error('BOOTSTRAP_MISSING');
  return client.request<{ csrf: string }>('/session/bootstrap', {
    schemaVersion: 1,
    bootstrapToken: token,
  });
}

export async function loadSession(client: HttpClient): Promise<{ csrf: string }> {
  return client.request<{ csrf: string }>('/session');
}

export async function logout(client: HttpClient): Promise<void> {
  await client.request('/session/logout', { schemaVersion: 1 });
}
