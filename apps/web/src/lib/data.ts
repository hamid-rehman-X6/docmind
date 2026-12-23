'use client';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { z } from 'zod';
import { toast } from 'sonner';
import { api } from './api';
import { documents, me, workspace } from '@docmind/shared/ui';
export const keys = { endpoint: (path: string) => ['api', ...path.split('/').filter(Boolean)] };
export function useRead<T>(
  path: string,
  schema: z.ZodType<T>,
  poll?: (data: T | undefined) => boolean,
  enabled = true,
) {
  return useQuery({
    enabled,
    queryKey: keys.endpoint(path),
    queryFn: () => api(path, schema),
    refetchInterval: (q) => (poll?.(q.state.data) ? 3000 : false),
  });
}
export function useMe() {
  return useRead('/auth/me', me);
}
export const base = (id: string) => '/workspaces/' + encodeURIComponent(id);
export function useWorkspace(id: string) {
  return useRead(base(id), workspace);
}
export const active = (s: string) => !['indexed', 'failed'].includes(s);
export function useDocs(id: string, page = 1, status = '') {
  return useRead(
    base(id) + '/documents?page=' + page + '&limit=20' + (status ? '&status=' + status : ''),
    documents,
    (d) => !!d?.documents.some((v) => active(v.status)),
  );
}
export function useAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => qc.invalidateQueries(),
    onError: (e) => toast.error(e.message),
  });
}
