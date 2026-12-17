export const API_ORIGIN = ((import.meta.env.VITE_QBANK_API_ORIGIN as string | undefined) || window.location.origin)
  .replace(/\/+$/, '');

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(message: string, status = 0, code = '', details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST';
  body?: unknown;
  token?: string | null;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

/** One JSON request against qbank-auth. Error messages come from the service. */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {method = 'GET', body, token, headers: extraHeaders, timeoutMs = 30_000} = options;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : {'content-type': 'application/json'}),
        ...(token ? {authorization: `Bearer ${token}`} : {}),
        ...(extraHeaders || {}),
      },
      ...(body === undefined ? {} : {body: JSON.stringify(body)}),
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (error) {
    throw new ApiError(error instanceof DOMException && error.name === 'AbortError'
      ? '云端请求超时，请检查网络后重试'
      : '无法连接题库云端，请检查网络后重试');
  } finally {
    window.clearTimeout(timer);
  }
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError('云端响应格式异常，请稍后重试', response.status);
  }
  if (!response.ok) {
    const error = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as {error?: {code?: unknown; message?: unknown; details?: unknown}}).error
      : undefined;
    throw new ApiError(
      typeof error?.message === 'string' && error.message ? error.message : '云端请求未完成，请稍后重试',
      response.status,
      typeof error?.code === 'string' ? error.code : '',
      error?.details,
    );
  }
  return payload as T;
}
