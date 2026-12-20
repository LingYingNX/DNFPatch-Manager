import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REGISTRY_QUERIES: readonly { readonly key: string; readonly value: string }[] = [
  { key: "HKCU\\Software\\Valve\\Steam", value: "SteamPath" },
  { key: "HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam", value: "InstallPath" },
  { key: "HKLM\\SOFTWARE\\Valve\\Steam", value: "InstallPath" },
];

/**
 * 控制台程序（reg.exe）按系统代码页输出，中文 Windows 是 GBK。
 * 直接按 UTF-8 解码会把 `D:\游戏\Steam` 变成替换字符，导致 Steam 路径找不到。
 * 先按 UTF-8 严格解码，失败再按 GBK 解码；两者都失败时保留原始字节。
 */
export function decodeConsoleText(buffer: Buffer): string {
  for (const encoding of ["utf-8", "gbk"]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(buffer);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
    }
  }
  return buffer.toString("latin1");
}

/** 从 `reg query <key> /v <value>` 的输出里取出值；值类型支持 REG_SZ / REG_EXPAND_SZ。 */
export function parseRegQueryValue(stdout: string, value: string): string | null {
  const pattern = new RegExp(`^\\s*${value}\\s+REG_(?:SZ|EXPAND_SZ)\\s+(.+?)\\s*$`, "imu");
  const found = pattern.exec(stdout)?.[1]?.trim();
  if (found === undefined || found === "") return null;
  // 注册表里可能写成 `"D:\Steam"`（带引号），去掉外层引号。
  return found.replace(/^"(.*)"$/u, "$1");
}

/**
 * 用 PowerShell 读取注册表并强制 UTF-8 输出。
 * 不依赖系统代码页，能正确处理英文系统上的中文安装路径；PowerShell 不可用时由 reg 兜底。
 * 注意必须用 PowerShell 的 provider 路径（`HKCU:\...`），`Get-ItemProperty` 不认 `reg query` 的 `HKCU\...` 写法。
 */
async function queryRegistryViaPowerShell(): Promise<readonly string[]> {
  const lines = REGISTRY_QUERIES.map(
    (query) =>
      `foreach($n in @('${query.value}')){ $v=(Get-ItemProperty -Path '${toPowerShellProviderPath(query.key)}' -Name $n -ErrorAction SilentlyContinue).$n; if($v){ Write-Output $v } }`,
  );
  const script = [
    "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)",
    "$ErrorActionPreference='SilentlyContinue'",
    ...lines,
  ].join("\n");
  try {
    const { stdout } = await execFileAsync(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", timeout: 8000, windowsHide: true },
    );
    return stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch (error) {
    if (error instanceof Error) return [];
    throw error;
  }
}

/** `HKLM\SOFTWARE\...` → `HKLM:\SOFTWARE\...`；PowerShell provider 路径需要盘符式冒号。 */
export function toPowerShellProviderPath(key: string): string {
  const match = /^(HKCU|HKLM|HKCR|HKU|HKCC)\\(.+)$/iu.exec(key);
  return match === null ? key : `${match[1]}:/${match[2]}`;
}

async function queryRegistryValue(key: string, value: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("reg", ["query", key, "/v", value], {
      encoding: "buffer",
      timeout: 5000,
      windowsHide: true,
    });
    return parseRegQueryValue(decodeConsoleText(stdout), value);
  } catch (error) {
    if (error instanceof Error) return null;
    throw error;
  }
}

/** 读取本机 Steam 安装根目录：注册表优先，常见默认路径兜底。 */
export async function readSteamInstallPaths(): Promise<readonly string[]> {
  const found: string[] = [...(await queryRegistryViaPowerShell())];
  if (found.length === 0) {
    for (const query of REGISTRY_QUERIES) {
      const value = await queryRegistryValue(query.key, query.value);
      if (value !== null) found.push(value);
    }
  }
  const programFilesX86 = process.env["ProgramFiles(x86)"];
  const programFiles = process.env["ProgramFiles"];
  if (programFilesX86 !== undefined) found.push(win32.join(programFilesX86, "Steam"));
  if (programFiles !== undefined) found.push(win32.join(programFiles, "Steam"));
  return found;
}
