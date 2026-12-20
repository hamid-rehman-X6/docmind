import { expect, test } from 'vitest';
import { greeting, greetingSchema } from './index.js';

test('the sample greeting passes its schema', () => {
  expect(greetingSchema.parse(greeting)).toEqual({ message: 'Hello from DocMind shared' });
});
