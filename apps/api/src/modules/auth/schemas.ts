import { z } from 'zod';

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const workspaceNameSchema = z.string().trim().min(1).max(120);

export const registerSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(10).max(1024),
  name: z.string().trim().min(1).max(120),
  workspaceName: workspaceNameSchema,
});

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(1024),
});
