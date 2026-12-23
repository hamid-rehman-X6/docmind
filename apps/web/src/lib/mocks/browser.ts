import { setupWorker } from 'msw/browser';
import { handlers } from './handlers';
const worker = setupWorker(...handlers);
let starting: Promise<unknown> | undefined;
export function start() {
  return (starting ??= worker.start({ onUnhandledRequest: 'bypass', quiet: true }));
}
