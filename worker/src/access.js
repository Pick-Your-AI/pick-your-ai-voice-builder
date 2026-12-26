// Zero-dependency Cloudflare Access JWT verification using Web Crypto (RS256 + JWKS).
// Validates Cf-Access-Jwt-Assertion against https://<team>.cloudflareaccess.com/cdn-cgi/access/certs
// checking signature, issuer (iss), audience (aud), expiration (exp), and not-before (nbf).

const CLOCK_SKEW_SECS = 60;
const JWKS_CACHE_TTL_SECS = 600;

function base64UrlToBytes(input) {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJsonSegment(segment) {
  const text = new TextDecoder().decode(base64UrlToBytes(segment));
  return JSON.parse(text);
}

export function normalizeTeamDomain(domain) {
  if (typeof domain !== 'string') return '';
  const trimmed = domain.trim().replace(/\/+$/, '');
  if (!trimmed || /[\s\\?#@]/.test(trimmed)) return '';
  const hasScheme = trimmed.includes('://') || /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  if (hasScheme && !/^https:\/\//i.test(trimmed)) return '';
  const authority = hasScheme ? trimmed.slice('https://'.length) : trimmed;
  if (!authority || authority.includes('/')) return '';
  let parsed;
  try {
    parsed = new URL(`https://${authority}`);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:') return '';
  if (!parsed.hostname || parsed.username || parsed.password) return '';
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) return '';
  return parsed.origin;
}

async function fetchJwks(
  certsUrl,
  { fetchImpl = fetch, cache = globalThis.caches?.default, bypassCache = false } = {},
) {
  const cacheReq = new Request(certsUrl, { method: 'GET' });
  if (cache && !bypassCache) {
    const cached = await cache.match(cacheReq).catch(() => null);
    if (cached) {
      const data = await cached.json().catch(() => null);
      if (Array.isArray(data?.keys) && data.keys.length > 0) {
        return { keys: data.keys, fromCache: true };
      }
    }
  }
  const res = await fetchImpl(certsUrl, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`Access certs fetch failed (${res.status})`);
  const data = await res.json();
  if (!Array.isArray(data?.keys)) throw new Error('Access certs payload missing keys');
  if (cache && data.keys.length > 0) {
    const toStore = new Response(JSON.stringify({ keys: data.keys }), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': `public, max-age=${JWKS_CACHE_TTL_SECS}`,
      },
    });
    await cache.put(cacheReq, toStore).catch(() => {});
  }
  return { keys: data.keys, fromCache: false };
}

async function verifyRs256(jwk, signingInput, signatureBytes) {
  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    signatureBytes,
    new TextEncoder().encode(signingInput),
  );
}

/**
 * Verify a Cloudflare Access request.
 * - When `requireAccess` is false: allows the request (public demo, and local dev).
 * - When `requireAccess` is true: fails closed unless `teamDomain` and `aud` are configured and
 *   `Cf-Access-Jwt-Assertion` passes full RS256 JWKS signature and claims verification.
 */
export async function verifyAccessRequest(
  request,
  {
    requireAccess = true,
    teamDomain = '',
    aud = '',
    nowSecs = () => Math.floor(Date.now() / 1000),
    fetchImpl = fetch,
    cache = globalThis.caches?.default,
  } = {},
) {
  if (!requireAccess) return { ok: true, mode: 'disabled', email: null };

  const normalizedIssuer = normalizeTeamDomain(teamDomain);
  const expectedAud = String(aud || '').trim();
  if (!normalizedIssuer || !expectedAud) {
    return {
      ok: false,
      status: 503,
      error:
        'Cloudflare Access verification is not configured (ACCESS_TEAM_DOMAIN / ACCESS_AUD missing or invalid)',
    };
  }

  const token = request.headers.get('cf-access-jwt-assertion')?.trim() || '';
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Cloudflare Access authentication required',
    };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, status: 403, error: 'Malformed Cloudflare Access JWT' };
  }

  let header;
  let payload;
  let signature;
  try {
    header = decodeJsonSegment(parts[0]);
    payload = decodeJsonSegment(parts[1]);
    signature = base64UrlToBytes(parts[2]);
  } catch {
    return { ok: false, status: 403, error: 'Unreadable Cloudflare Access JWT' };
  }

  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string' || !header.kid) {
    return { ok: false, status: 403, error: 'Unsupported Cloudflare Access JWT algorithm' };
  }

  const now = nowSecs();
  if (typeof payload?.exp !== 'number' || now >= payload.exp + CLOCK_SKEW_SECS) {
    return { ok: false, status: 401, error: 'Cloudflare Access session expired' };
  }
  if (typeof payload?.nbf === 'number' && now + CLOCK_SKEW_SECS < payload.nbf) {
    return { ok: false, status: 403, error: 'Cloudflare Access JWT not yet valid' };
  }
  if (normalizeTeamDomain(payload?.iss) !== normalizedIssuer) {
    return { ok: false, status: 403, error: 'Cloudflare Access JWT issuer mismatch' };
  }
  const audList = Array.isArray(payload?.aud) ? payload.aud : [payload?.aud];
  if (!audList.includes(expectedAud)) {
    return { ok: false, status: 403, error: 'Cloudflare Access JWT audience mismatch' };
  }

  const certsUrl = `${normalizedIssuer}/cdn-cgi/access/certs`;
  const signingInput = `${parts[0]}.${parts[1]}`;
  let jwks;
  try {
    jwks = await fetchJwks(certsUrl, { fetchImpl, cache });
  } catch (error) {
    return {
      ok: false,
      status: 503,
      error: error instanceof Error ? error.message : 'Unable to fetch Access certs',
    };
  }

  let matching = jwks.keys.find((k) => k?.kid === header.kid);
  if (!matching && jwks.fromCache) {
    // Key rotation: retry once bypassing cache read and refreshing the cached JWKS.
    try {
      jwks = await fetchJwks(certsUrl, { fetchImpl, cache, bypassCache: true });
      matching = jwks.keys.find((k) => k?.kid === header.kid);
    } catch {
      return { ok: false, status: 503, error: 'Unable to refresh Access certs' };
    }
  }
  if (!matching) {
    return { ok: false, status: 403, error: 'Unknown Cloudflare Access signing key' };
  }

  const valid = await verifyRs256(matching, signingInput, signature).catch(() => false);
  if (!valid) {
    return { ok: false, status: 403, error: 'Invalid Cloudflare Access JWT signature' };
  }

  return {
    ok: true,
    mode: 'verified-jwt',
    email: payload.email ?? payload.common_name ?? null,
  };
}
