import { readdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";

const root = process.env["DNF_PROJECT_ROOT"] ?? process.cwd();
const output = join(root, "out", "main", "main.js");
const sourceExtensions = new Set([".ts", ".tsx", ".css", ".html", ".json", ".png", ".svg"]);

async function newestSourceMtime(directory) {
  let newest = 0;
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, await newestSourceMtime(path));
    } else if (entry.isFile() && sourceExtensions.has(extname(entry.name))) {
      newest = Math.max(newest, (await stat(path)).mtimeMs);
    }
  }
  return newest;
}

try {
  const outputMtime = (await stat(output)).mtimeMs;
  let sourceMtime = await newestSourceMtime(join(root, "src"));
  for (const extra of ["package.json", "electron.vite.config.ts"]) {
    try {
      sourceMtime = Math.max(sourceMtime, (await stat(join(root, extra))).mtimeMs);
    } catch {
      // 文件不存在时与原 PowerShell 检查一样忽略。
    }
  }
  process.exit(sourceMtime > outputMtime ? 1 : 0);
} catch {
  process.exit(2);
}
