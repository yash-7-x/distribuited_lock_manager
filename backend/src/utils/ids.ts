import { randomBytes } from 'node:crypto';

export function createOwnershipToken(): string {
  return randomBytes(32).toString('hex');
}

export function createEventId(): string {
  return randomBytes(16).toString('hex');
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function normalizeWorkerId(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (value === 'a' || value === 'worker-a' || value === 'worker_a') {
    return 'worker-a';
  }
  if (value === 'b' || value === 'worker-b' || value === 'worker_b') {
    return 'worker-b';
  }
  if (value === 'c' || value === 'worker-c' || value === 'worker_c') {
    return 'worker-c';
  }
  return value;
}
