/**
 * 卡片缩略图 URL：协议层看到 `thumb=1` 时返回缩小后的缓存图，
 * 原图 URL 保持不变，大图/其他用途仍可走原地址。
 */
export function previewThumbUrl(url: string | null): string | null {
  if (url === null) return null;
  if (!url.startsWith("dnf-library://") && !url.startsWith("dnf-asset://")) return url;
  if (url.includes("thumb=1")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}thumb=1`;
}
