import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REGISTRY_QUERIES: readonly { readonly key: string; readonly value: string }[] = [
  { key: "HKCU\\Software\\Valve\\Steam", value: "SteamPath" },
  { key: "HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam", value: "InstallPath" },
  { key: "HKLM\\SOFTWARE\\Valve\\Steam", value: "InstallPath" },
];

async function queryRegistryValue(key: string, value: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("reg", ["query", key, "/v", value], {
      encoding: "utf8",
      windowsHide: true,
    });
    const match = new RegExp(`^\\s*${value}\\s+REG_(?:SZ|EXPAND_SZ)\\s+(.+?)\\s*$`, "imu").exec(
      stdout,
    );
    const found = match?.[1]?.trim();
    return found === undefined || found === "" ? null : found;
  } catch (error) {
    if (error instanceof Error) return null;
    throw error;
  }
}

/** 读取本机 Steam 安装根目录：注册表优先，常见默认路径兜底。 */
export async function readSteamInstallPaths(): Promise<readonly string[]> {
  const found: string[] = [];
  for (const query of REGISTRY_QUERIES) {
    const value = await queryRegistryValue(query.key, query.value);
    if (value !== null) found.push(value);
  }
  const programFilesX86 = process.env["ProgramFiles(x86)"];
  const programFiles = process.env["ProgramFiles"];
  if (programFilesX86 !== undefined) found.push(win32.join(programFilesX86, "Steam"));
  if (programFiles !== undefined) found.push(win32.join(programFiles, "Steam"));
  return found;
}
