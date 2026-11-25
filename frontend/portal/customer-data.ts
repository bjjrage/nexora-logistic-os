import { useEffect, useState } from 'react';
import { api, customerData } from '../api';

export type CustomerPage<T> = { items: T[]; total: number };
export type PortalRead<T> =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: T };

export function usePortalRead<T>(path: string | null, revision: number): PortalRead<T> {
  const [request, setRequest] = useState<{ path: string; revision: number; result: PortalRead<T> }>();

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const save = (result: PortalRead<T>) => {
      if (!controller.signal.aborted) setRequest({ path, revision, result });
    };
    void api<T>(customerData + path, { signal: controller.signal }, { timeoutMs: 15000 })
      .then(data => save({ status: 'ready', data }))
      .catch(error => save({
        status: 'error',
        message: error instanceof Error ? error.message : 'No se pudieron consultar los datos.',
      }));
    return () => controller.abort();
  }, [path, revision]);

  if (!path) return { status: 'idle' };
  return request?.path === path && request.revision === revision ? request.result : { status: 'loading' };
}
