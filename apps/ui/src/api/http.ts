/**
 * Same-origin fixture API client. Responses are typed by callers; runtime TypeBox validation is deferred (M-04).
 */
export type HttpClient = {
  request<T>(route: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
};

export function createHttpClient(getCsrf: () => string, onUnauthorized: () => void): HttpClient {
  async function request<T>(
    route: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const response = await fetch('/api/v1' + route, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: {
        ...(body === undefined
          ? {}
          : { 'Content-Type': 'application/json', 'X-Studio-CSRF': getCsrf() }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json();
    if (!response.ok) {
      if (response.status === 503 && value.run) return value as T;
      if (response.status === 401) onUnauthorized();
      throw Error(value.error?.code ?? value.blocked ?? 'REQUEST_FAILED');
    }
    return value as T;
  }
  return { request };
}
