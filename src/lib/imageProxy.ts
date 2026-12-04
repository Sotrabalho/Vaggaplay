/**
 * Provider image CDNs reject hotlinked requests (HTTP 439) when the Referer
 * comes from our domain. Routing remote images through our own API avoids the
 * hotlink check and also makes third-party iframes work.
 *
 * Local assets, data URLs and same-origin URLs are returned untouched.
 */
export function proxiedImage(src?: string | null): string | undefined {
  if (!src) return undefined;
  const value = String(src).trim();
  if (!value) return undefined;

  if (
    value.startsWith('data:') ||
    value.startsWith('blob:') ||
    value.startsWith('/') ||
    value.startsWith('./') ||
    value.startsWith('../')
  ) {
    return value;
  }

  if (!/^https?:\/\//i.test(value)) return value;

  try {
    const url = new URL(value);
    if (url.pathname === '/api/image') return value;
    if (typeof window !== 'undefined' && url.origin === window.location.origin) {
      return value;
    }
  } catch {
    return value;
  }

  return `/api/image?u=${encodeURIComponent(value)}`;
}
