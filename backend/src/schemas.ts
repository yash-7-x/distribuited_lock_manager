import { z } from 'zod';

export const resourceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9:_-]+$/, 'resourceId may contain letters, numbers, colon, underscore, and hyphen');

export const ownerIdSchema = z.string().trim().min(1).max(64);

export const ttlSchema = z.number().int().min(100).max(120_000);

export const ownerTokenSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{64}$/, 'ownerToken must be a 64-character hex ownership token');

export const acquireLockSchema = z.object({
  resourceId: resourceIdSchema,
  ownerId: ownerIdSchema,
  ttlMs: ttlSchema.optional(),
});

export const releaseLockSchema = z.object({
  resourceId: resourceIdSchema,
  ownerToken: ownerTokenSchema,
});

export const renewLockSchema = z.object({
  resourceId: resourceIdSchema,
  ownerToken: ownerTokenSchema,
  ttlMs: ttlSchema.optional(),
});

export const workerActionSchema = z.object({
  resourceId: resourceIdSchema.optional(),
  ttlMs: ttlSchema.optional(),
  durationMs: z.number().int().min(50).max(30_000).optional(),
  writeInventory: z.boolean().optional(),
  productId: z.string().uuid().optional(),
});

export const createProductSchema = z.object({
  sku: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{2,32}$/),
  name: z.string().trim().min(1).max(120),
  stock: z.number().int().min(0).max(1_000_000),
});

export const simulatePurchasesSchema = z.object({
  productId: z.string().uuid(),
  mode: z.enum(['unsafe', 'protected']),
  concurrency: z.number().int().min(1).max(50).default(12),
  quantity: z.number().int().min(1).max(20).default(1),
  delayMs: z.number().int().min(0).max(250).optional(),
  resetStock: z.number().int().min(0).max(10_000).optional(),
});

export const leaseAcquireSchema = z.object({
  nodeId: z.enum(['node-alpha', 'node-beta', 'node-gamma']),
  ttlMs: ttlSchema.optional(),
});

export const leaseRenewSchema = z.object({
  nodeId: z.enum(['node-alpha', 'node-beta', 'node-gamma']),
  leaseToken: ownerTokenSchema,
  ttlMs: ttlSchema.optional(),
});

export const leaseReleaseSchema = z.object({
  nodeId: z.enum(['node-alpha', 'node-beta', 'node-gamma']),
  leaseToken: ownerTokenSchema,
});

export const expiryExperimentSchema = z.object({
  productId: z.string().uuid().optional(),
  lockTtlMs: z.number().int().min(200).max(5000).default(700),
  slowTaskMs: z.number().int().min(400).max(8000).default(1600),
});
