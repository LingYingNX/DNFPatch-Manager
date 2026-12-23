import { z } from "zod";
import { PATCH_TOOL_IDS } from "./patch-tool-catalog";

export {
  emptyPatchToolPaths,
  PATCH_TOOL_IDS,
  PATCH_TOOLS,
  type PatchToolDefinition,
  type PatchToolId,
  type PatchToolPaths,
} from "./patch-tool-catalog";

export const PatchToolIdSchema = z.enum(PATCH_TOOL_IDS);

export const PatchToolPathsSchema = z.object({
  ex: z.string().max(32767).nullable().default(null),
  es: z.string().max(32767).nullable().default(null),
  heimao: z.string().max(32767).nullable().default(null),
});
