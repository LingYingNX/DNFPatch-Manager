export const APP_NAME = "DNF 补丁管理器";
export const APP_VERSION = "1.3.3";
export const APP_RELEASE_NOTES = [
  "## 更新日志",
  "",
  "【新增】",
  "- 外观设置新增「wallpaper」页签：从本机 Wallpaper Engine 读取动态壁纸，视频与网页类壁纸作为软件窗口内的动态背景循环播放，每页 20 个可翻页，并支持独立的微调参数",
  "- 设置中可手动指定 Wallpaper Engine 目录，安装目录、创意工坊目录或单个壁纸项目文件夹均可",
  "",
  "【优化】",
  "- 外观对话框各页签左右留白收紧，内容更贴近分隔线与窗口边缘",
] as const;

export type AppInfo = {
  readonly name: typeof APP_NAME;
  readonly version: typeof APP_VERSION;
};
