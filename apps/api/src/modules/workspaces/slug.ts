import { randomUUID } from 'node:crypto';

export function workspaceSlug(name: string) {
  const prefix = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return `${prefix || 'workspace'}-${randomUUID()}`;
}
