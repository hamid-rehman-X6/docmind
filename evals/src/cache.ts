import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function cacheKey(provider: string, model: string, input: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(['docmind-eval-v1', provider, model, input]))
    .digest('hex');
}
export class DiskCache {
  #root: string;
  #enabled: boolean;
  #pending = new Map<string, Promise<unknown>>();
  hits = 0;
  misses = 0;
  constructor(root: string, enabled: boolean) {
    this.#root = root;
    this.#enabled = enabled;
  }
  async get<T>(key: string, generate: () => Promise<T>): Promise<T> {
    if (!this.#enabled) {
      this.misses++;
      return generate();
    }
    const found = this.#pending.get(key);
    if (found) {
      this.hits++;
      return found as Promise<T>;
    }
    const task = this.#load(key, generate);
    this.#pending.set(key, task);
    try {
      return await task;
    } finally {
      this.#pending.delete(key);
    }
  }
  async #load<T>(key: string, generate: () => Promise<T>): Promise<T> {
    const target = join(this.#root, key + '.json');
    try {
      const value = JSON.parse(await readFile(target, 'utf8')) as T;
      this.hits++;
      return value;
    } catch {
      this.misses++;
    }
    const value = await generate();
    await mkdir(this.#root, { recursive: true });
    const temp = target + '.' + randomUUID() + '.tmp';
    await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
    await rename(temp, target);
    return value;
  }
}
