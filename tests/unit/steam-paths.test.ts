import { describe, expect, it } from "vitest";
import { decodeConsoleText, parseRegQueryValue } from "../../src/main/steam-paths";

describe("steam registry discovery helpers", () => {
  it("decodes GBK console output so Chinese Steam install paths survive", () => {
    // `reg query` 在中文 Windows 上按 GBK 输出；按 UTF-8 解码会得到替换字符，
    // 导致 `D:\游戏\Steam` 这类安装路径在注册表里查不到。
    const gbk = Buffer.from([
      0x44, 0x3a, 0x5c, 0xd3, 0xce, 0xcf, 0xb7, 0x5c, 0x53, 0x74, 0x65, 0x61, 0x6d,
    ]);
    expect(decodeConsoleText(gbk)).toBe("D:\\游戏\\Steam");
    expect(decodeConsoleText(Buffer.from("D:\\Steam", "utf8"))).toBe("D:\\Steam");
  });

  it("reads REG_SZ and REG_EXPAND_SZ values, including quoted paths", () => {
    const output = [
      "",
      "HKEY_CURRENT_USER\\Software\\Valve\\Steam",
      "    SteamPath    REG_SZ    D:\\游戏\\Steam",
      "",
      "HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Valve\\Steam",
      '    InstallPath    REG_SZ    "C:\\Program Files (x86)\\Steam"',
      "    Other    REG_DWORD    0x1",
      "",
    ].join("\r\n");
    expect(parseRegQueryValue(output, "SteamPath")).toBe("D:\\游戏\\Steam");
    expect(parseRegQueryValue(output, "InstallPath")).toBe("C:\\Program Files (x86)\\Steam");
    expect(parseRegQueryValue(output, "Missing")).toBeNull();
    expect(
      parseRegQueryValue(
        "ERROR: The system was unable to find the specified registry key.",
        "SteamPath",
      ),
    ).toBeNull();
  });
});
