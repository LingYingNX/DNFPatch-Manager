export const APP_NAME = "DNF 补丁管理器";
export const APP_VERSION = "1.3.4";
export const APP_RELEASE_NOTES = [
  "## 更新日志",
  "",
  "【新增】",
  "- 补丁右键「打开方式」支持 EX、ES、黑猫三种补丁制作工具，可在设置中配置工具路径",
  "- 补丁卡片可拖出到桌面或聊天窗口，也可拖回应用内移动",
  "- 分类右键「导出」可将分类内的补丁复制到指定文件夹，保留子分类层级",
  "",
  "【修复】",
  "- 从「全部」或「未分类」进入补丁组后，返回与解散组会回到原视图",
  "",
  "【优化】",
  "- 常规设置页排版收紧，移除多余的说明文字",
] as const;

export type AppInfo = {
  readonly name: typeof APP_NAME;
  readonly version: typeof APP_VERSION;
};
