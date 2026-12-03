import { betterAuth } from 'better-auth';
import { magicLink } from 'better-auth/plugins';
import { dbQuery, pool } from '../db/client';

const secret = process.env.BETTER_AUTH_SECRET;
const baseURL = process.env.BETTER_AUTH_URL;

// Only enforce in live server runtime (skip during static/CI builds without secrets)
const isBuildPhase = process.env.ASTRO_BUILD === '1' || process.env.CI === 'true';
if (process.env.NODE_ENV === 'production' && !isBuildPhase) {
  if (!secret) {
    throw new Error('BETTER_AUTH_SECRET is required in production — sessions would be forgeable without it');
  }
  if (!baseURL) {
    throw new Error('BETTER_AUTH_URL is required in production — callbacks and cookies would use localhost');
  }
}

const googleClientId = process.env.GOOGLE_CLIENT_ID;
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;

const socialProviders =
  googleClientId && googleClientSecret
    ? {
        google: {
          clientId: googleClientId,
          clientSecret: googleClientSecret,
        },
      }
    : undefined;

interface BetterAuthUser {
  id: string;
  email: string;
  name: string;
  image?: string | null;
}

async function provisionPublicUser(user: BetterAuthUser): Promise<void> {
  const displayName = (user.name.trim() || user.email.split('@')[0]).slice(0, 100);
  const avatarUrl = user.image?.slice(0, 512) ?? null;

  await dbQuery(
    `
      INSERT INTO public.users (
        id, email, display_name, avatar_url, is_founding_collector
      )
      VALUES ($1, $2, $3, $4, true)
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        display_name = COALESCE(EXCLUDED.display_name, public.users.display_name),
        avatar_url = COALESCE(EXCLUDED.avatar_url, public.users.avatar_url),
        updated_at = NOW()
    `,
    [user.id, user.email, displayName, avatarUrl],
  );

  await dbQuery(
    `
      INSERT INTO public.collections (user_id, name, type, is_public)
      SELECT $1, 'My Collection', 'personal', false
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.collections
        WHERE user_id = $1 AND name = 'My Collection'
      )
    `,
    [user.id],
  );
}

export const auth = betterAuth({
  appName: 'TCGMaster',
  baseURL: baseURL || 'http://localhost:3000',
  secret: secret || 'dev-only-insecure-secret-do-not-use-in-prod',
  database: pool,
  advanced: {
    database: {
      generateId: 'uuid',
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    autoSignIn: true,
  },
  socialProviders,
  databaseHooks: {
    user: {
      create: {
        after: async (user: BetterAuthUser) => {
          await provisionPublicUser(user);
        },
      },
      update: {
        after: async (user: BetterAuthUser) => {
          await provisionPublicUser(user);
        },
      },
    },
  },
  plugins: [
    magicLink({
      sendMagicLink: async ({ email, url }) => {
        console.info(`[auth] Magic link for ${email}: ${url}`);
      },
    }),
  ],
});

export type AuthSession = typeof auth.$Infer.Session;

/**
 * Fast cookie-presence check before touching Postgres.
 * Eliminates the live DB query previously executed on every anonymous page view.
 */
export function hasSessionCookie(cookieHeader: string | null | undefined): boolean {
  if (!cookieHeader) return false;
  return /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/.test(cookieHeader);
}

export async function getSessionFromRequest(request: Request): Promise<AuthSession | null> {
  if (!hasSessionCookie(request.headers.get('cookie'))) {
    return null;
  }
  try {
    return await auth.api.getSession({ headers: request.headers });
  } catch {
    return null;
  }
}

export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const adminEmails = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return adminEmails.includes(email.trim().toLowerCase());
}
