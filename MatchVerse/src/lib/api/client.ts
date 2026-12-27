import { create, AxiosError, type AxiosRequestConfig, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

import { getAccessToken } from '@/lib/supabase';

const DEFAULT_API_BASE_URL = __DEV__?'http://10.0.2.2:5000':'';

export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_BASE_URL || DEFAULT_API_BASE_URL
).replace(/\/+$/, '');

export const apiClient = create({
  baseURL: API_BASE_URL,
  timeout: 30_000,
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
});

const inflightGets = new Map<string, Promise<AxiosResponse>>();

export function clearApiClientCache(): void {
  inflightGets.clear();
}

const rawGet = apiClient.get.bind(apiClient);
apiClient.get = (<T = unknown, R = AxiosResponse<T>, D = unknown>(
  url: string,
  config?: AxiosRequestConfig<D>,
): Promise<R> => {
  if (config?.signal) return rawGet(url, config) as Promise<R>;
  const key = `${url}?${JSON.stringify(config?.params ?? {})}`;
  const existing = inflightGets.get(key);
  if (existing) return existing as Promise<R>;
  const req = rawGet<T, R, D>(url, config).finally(() => {
    inflightGets.delete(key);
  }) as Promise<AxiosResponse>;
  inflightGets.set(key, req);
  return req as Promise<R>;
}) as typeof apiClient.get;

apiClient.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
  if(!API_BASE_URL||(!__DEV__&&!API_BASE_URL.startsWith('https://')))throw Error('Secure API endpoint unavailable');if(!config.url?.startsWith('/api/')||config.baseURL!==API_BASE_URL)throw Error('Unexpected API destination');
  const token = await getAccessToken();
  if (token) {
    config.headers.set('Authorization', `Bearer ${token}`);
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error: AxiosError<{ message?: string; error?: string }>) => {
    const message =
      error.response?.data?.message ||
      error.response?.data?.error ||
      error.message ||
      'Request failed';
    return Promise.reject(new Error(message));
  }
);
