// URL allowlists for user/imported content rendered into src/href.
// React escapes text children, so descriptions/names are safe as text; the
// remaining XSS surface is URL-bearing attributes. Only inert raster image
// data URLs (no SVG, which can carry script), blob: object URLs created by
// the app, and plain https: URLs are allowed.
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i;

export function safeImageSrc(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (SAFE_IMAGE_DATA_URL.test(raw)) return raw;
  if (raw.startsWith("blob:")) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password) return raw;
  } catch { /* fall through */ }
  return null;
}

// PDF previews are always app-generated blob: object URLs; never frame
// anything else (imported/backup strings must not become iframe sources).
export function safePdfFrameSrc(value) {
  const raw = String(value || "").trim();
  return raw.startsWith("blob:") ? raw : null;
}
