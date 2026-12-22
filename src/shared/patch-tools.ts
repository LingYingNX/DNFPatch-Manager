import { z } from "zod";

/**
 * 右键菜单「打开方式」里可用的外部补丁工具。
 * 路径由用户在「设置 → 常规设置」里逐个指定，未配置的工具在菜单里保持禁用。
 */
export const PATCH_TOOL_IDS = ["ex", "es", "heimao"] as const;

export type PatchToolId = (typeof PATCH_TOOL_IDS)[number];

export const PatchToolIdSchema = z.enum(PATCH_TOOL_IDS);

export type PatchToolDefinition = {
  readonly id: PatchToolId;
  /** 设置页与菜单里的简称。 */
  readonly label: string;
  /** 菜单项文案。 */
  readonly openLabel: string;
};

export const PATCH_TOOLS: readonly PatchToolDefinition[] = [
  { id: "ex", label: "EX", openLabel: "EX打开" },
  { id: "es", label: "ES", openLabel: "ES打开" },
  { id: "heimao", label: "黑猫", openLabel: "黑猫打开" },
];

export const PatchToolPathsSchema = z.object({
  ex: z.string().max(32767).nullable().default(null),
  es: z.string().max(32767).nullable().default(null),
  heimao: z.string().max(32767).nullable().default(null),
});

export type PatchToolPaths = z.infer<typeof PatchToolPathsSchema>;

export function emptyPatchToolPaths(): PatchToolPaths {
  return { ex: null, es: null, heimao: null };
}
