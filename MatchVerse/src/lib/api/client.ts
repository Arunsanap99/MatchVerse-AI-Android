import { create, AxiosError, type InternalAxiosRequestConfig } from 'axios';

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
