import type { FastifySchemaCompiler, FastifyTypeProvider } from 'fastify';
import { z } from 'zod';
import { BadRequest } from './errors.ts';

export interface ZodProvider extends FastifyTypeProvider {
  validator: this['schema'] extends z.ZodType ? z.output<this['schema']> : unknown;
}

export const zodValidator: FastifySchemaCompiler<z.ZodType> =
  ({ schema }) =>
  (data) => {
    const parsed = schema.safeParse(data);
    if (parsed.success) return { value: parsed.data };
    const field = parsed.error.issues[0]?.path[0];
    switch (field) {
      case 'mimeType':
        return { error: new BadRequest('Unsupported document MIME type.') };
      case 'sha256':
        return { error: new BadRequest('SHA-256 must have 64 hexadecimal characters.') };
      case 'filename':
        return { error: new BadRequest('Filename must have 1 to 255 characters.') };
      case 'sizeBytes':
        return { error: new BadRequest('File size must be a positive integer.') };
      default:
        return { error: new BadRequest() };
    }
  };
