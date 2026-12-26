import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Checks that GitHub sent this body. Only GitHub and Spawnr know the secret, so
 * nobody else can calculate the same signature.
 */
export function isSignedByGitHub(
  body: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!signature) {
    return false;
  }
  const expected = Buffer.from(
    `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
  );
  const received = Buffer.from(signature);
  // A normal comparison stops at the first different character. Its duration
  // would tell an attacker how much of a guessed signature is right.
  return received.length === expected.length && timingSafeEqual(received, expected);
}
