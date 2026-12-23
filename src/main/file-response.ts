import { open, readFile } from "node:fs/promises";
import { parseByteRange } from "../core/library/library-preview";

/**
 * 把本地文件作为 HTTP 响应返回，支持单段 `Range`（<video> 拖动/循环依赖 206）。
 * 读取失败统一回 404，与既有 dnf-library 协议行为保持一致。
 */
export async function createFileRangeResponse(
  absolutePath: string,
  size: number,
  contentType: string,
  rangeHeader: string | null,
  cacheControl?: string,
): Promise<Response> {
  const range = parseByteRange(rangeHeader, size);
  if (range !== null && !range.ok) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${size}` },
    });
  }

  try {
    if (range === null) {
      const data = await readFile(absolutePath);
      return new Response(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), {
        headers: responseHeaders(
          {
            "Content-Type": contentType,
            "Content-Length": String(size),
            "Accept-Ranges": "bytes",
          },
          cacheControl,
        ),
      });
    }

    const { start, end } = range.value;
    const length = end - start + 1;
    const handle = await open(absolutePath, "r");
    try {
      const buffer = Buffer.allocUnsafe(length);
      await handle.read(buffer, 0, length, start);
      return new Response(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), {
        status: 206,
        headers: responseHeaders(
          {
            "Content-Type": contentType,
            "Content-Length": String(length),
            "Content-Range": `bytes ${start}-${end}/${size}`,
            "Accept-Ranges": "bytes",
          },
          cacheControl,
        ),
      });
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof Error) return new Response(null, { status: 404 });
    throw error;
  }
}

function responseHeaders(
  base: Record<string, string>,
  cacheControl: string | undefined,
): Record<string, string> {
  return cacheControl === undefined ? base : { ...base, "Cache-Control": cacheControl };
}
