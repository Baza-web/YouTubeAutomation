import { createHash } from 'node:crypto';
import { prisma } from '../prisma/client.js';

/**
 * Stops password guessing. A try is counted BEFORE the password is looked
 * at, so many tries sent at the same moment cannot slip past the count.
 *
 * Three counts, each over 15 minutes:
 * - one email from one place: the ordinary case, a low limit;
 * - one place, any email: someone trying a list of emails;
 * - one email from anywhere: guessing spread over many places. This limit is
 *   high on purpose, so a stranger cannot easily lock a person out.
 *
 * An email nobody has is counted like any other, so being stopped tells
 * nothing about which emails exist.
 */
export const SIGN_IN_WINDOW_MINUTES = 15;
export const SIGN_IN_LIMITS = { emailAndPlace: 8, place: 40, email: 100 } as const;

const key = (kind: keyof typeof SIGN_IN_LIMITS, value: string) => createHash('sha256').update(`${kind}\n${value}`).digest('hex');

/** One home or office usually holds a whole IPv6 /64, so its addresses count as one place. */
function placeOf(address: string): string {
  const ip = address.trim().toLowerCase();
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':');
}

export interface SignInTry {
  /** Minutes to wait when stopped, or null when the password may be checked. */
  waitMinutes: number | null;
  /** Call once the password was right: this try is taken back off the counts. */
  succeeded: () => Promise<void>;
}

export async function beginSignIn(email: string, address: string): Promise<SignInTry> {
  const who = email.trim().toLowerCase();
  const place = placeOf(address);
  const counts = [
    { key: key('emailAndPlace', `${who}\n${place}`), limit: SIGN_IN_LIMITS.emailAndPlace },
    { key: key('place', place), limit: SIGN_IN_LIMITS.place },
    { key: key('email', who), limit: SIGN_IN_LIMITS.email },
  ];

  let waitMinutes: number | null = null;
  for (const { key: id, limit } of counts) {
    const [row] = await prisma.$queryRaw<{ count: number; left: number }[]>`
      INSERT INTO "SignInAttempt" AS a ("key", "count", "windowStart")
      VALUES (${id}, 1, now() AT TIME ZONE 'utc')
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN a."windowStart" < (now() AT TIME ZONE 'utc') - make_interval(mins => ${SIGN_IN_WINDOW_MINUTES}::int) THEN 1 ELSE a."count" + 1 END,
        "windowStart" = CASE WHEN a."windowStart" < (now() AT TIME ZONE 'utc') - make_interval(mins => ${SIGN_IN_WINDOW_MINUTES}::int) THEN now() AT TIME ZONE 'utc' ELSE a."windowStart" END
      RETURNING "count", (extract(epoch FROM "windowStart" + make_interval(mins => ${SIGN_IN_WINDOW_MINUTES}::int) - (now() AT TIME ZONE 'utc')) / 60)::float8 AS left`;
    if (row && row.count > limit) {
      waitMinutes = Math.max(waitMinutes ?? 1, Math.ceil(row.left));
      // Already stopped by this one: do not also use up the wider counts.
      break;
    }
  }

  return {
    waitMinutes,
    succeeded: async () => {
      await prisma.signInAttempt.deleteMany({ where: { key: counts[0]!.key } });
      await prisma.signInAttempt.updateMany({ where: { key: { in: [counts[1]!.key, counts[2]!.key] }, count: { gt: 0 } }, data: { count: { decrement: 1 } } });
      // A good moment to tidy up: yesterday's counts mean nothing any more.
      await prisma.signInAttempt.deleteMany({ where: { windowStart: { lt: new Date(Date.now() - 86_400_000) } } });
    },
  };
}
