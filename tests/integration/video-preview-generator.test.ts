import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LibraryRoot } from "../../src/main/app-paths";
import { resolveAppPaths } from "../../src/main/app-paths";
import {
  binkConverterArgs,
  type ConverterInvocation,
  generateVideoPreview,
  parseEncoderProfile,
  readBink2Header,
  resolveVideoPreviewTools,
} from "../../src/main/library/video-preview-generator";

/** 构造最小 KB2 头部：魔数 + 帧数(u32LE@8) + 宽/高/帧率分子/分母(u32LE@20/24/28/32)。 */
function buildBk2Bytes(options: {
  readonly frameCount: number;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly frameRateDivisor?: number;
}): Buffer {
  const buffer = Buffer.alloc(64);
  buffer.write("KB2n", 0, "latin1");
  buffer.writeUInt32LE(options.frameCount, 8);
  buffer.writeUInt32LE(options.width, 20);
  buffer.writeUInt32LE(options.height, 24);
  const divisor = options.frameRateDivisor ?? 1;
  buffer.writeUInt32LE(Math.round(options.frameRate * divisor), 28);
  buffer.writeUInt32LE(divisor, 32);
  return buffer;
}

const temporaryDirectories: string[] = [];

/**
 * 假执行器：把产物写到该次调用请求的输出文件。
 * 输出总是最后一个 `.jpg` / `.mp4` / `.avi` 参数（前面的可能是输入文件），因此从尾部找。
 */
function writeRequestedArtifact(
  invocations: ConverterInvocation[],
): (invocation: ConverterInvocation) => Promise<string | null> {
  return async (invocation) => {
    invocations.push(invocation);
    let target: string | undefined;
    for (let index = invocation.args.length - 1; index >= 0; index -= 1) {
      const arg = invocation.args[index];
      if (arg !== undefined && /\.(?:jpg|mp4|avi)$/iu.test(arg)) {
        target = arg;
        break;
      }
    }
    if (target === undefined) return null;
    await writeFile(target, "artifact");
    return target;
  };
}

/** 判断一个 Windows 路径是否只含可打印 ASCII（0x20–0x7E）。 */
function isAsciiPath(value: string): boolean {
  return /^[\x20-\x7e]*$/u.test(value);
}

async function createLibrary(): Promise<{
  readonly libraryRoot: LibraryRoot;
  readonly category: string;
}> {
  const projectRoot = await mkdtemp(join(tmpdir(), "dnf-video-preview-"));
  temporaryDirectories.push(projectRoot);
  const { libraryRoot } = resolveAppPaths({ mode: "development", projectRoot });
  const category = win32.join(libraryRoot, "88");
  await mkdir(category, { recursive: true });
  return { libraryRoot, category };
}

function restoreEnvironment(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("resolveVideoPreviewTools", () => {
  it("honours the environment overrides", async () => {
    const { libraryRoot } = await createLibrary();
    const nvenc = join(libraryRoot, "fake-bink2nvenc.exe");
    const radVideo = join(libraryRoot, "fake-radvideo64.exe");
    const ffmpeg = join(libraryRoot, "fake-ffmpeg.exe");
    await Promise.all([
      writeFile(nvenc, "stub"),
      writeFile(radVideo, "stub"),
      writeFile(ffmpeg, "stub"),
    ]);

    const previous = {
      nvenc: process.env["DNF_BINK2NVENC"],
      radVideo: process.env["DNF_RADVIDEO"],
      ffmpeg: process.env["DNF_FFMPEG"],
    };
    process.env["DNF_BINK2NVENC"] = nvenc;
    process.env["DNF_RADVIDEO"] = radVideo;
    process.env["DNF_FFMPEG"] = ffmpeg;
    try {
      const tools = await resolveVideoPreviewTools();
      expect(tools).toEqual({ nvenc, radVideo, ffmpeg });
    } finally {
      restoreEnvironment("DNF_BINK2NVENC", previous.nvenc);
      restoreEnvironment("DNF_RADVIDEO", previous.radVideo);
      restoreEnvironment("DNF_FFMPEG", previous.ffmpeg);
    }
  });

  it("finds a bundled tool directory below the given search root", async () => {
    const { libraryRoot } = await createLibrary();
    const appRoot = await mkdtemp(join(tmpdir(), "dnf-video-tools-"));
    temporaryDirectories.push(appRoot);
    const toolsDirectory = join(appRoot, "tools", "bink2nvenc");
    await mkdir(toolsDirectory, { recursive: true });
    await Promise.all([
      writeFile(join(toolsDirectory, "bink2nvenc.exe"), "stub"),
      writeFile(join(toolsDirectory, "radvideo64.exe"), "stub"),
    ]);

    const previous = {
      nvenc: process.env["DNF_BINK2NVENC"],
      radVideo: process.env["DNF_RADVIDEO"],
      ffmpeg: process.env["DNF_FFMPEG"],
    };
    delete process.env["DNF_BINK2NVENC"];
    delete process.env["DNF_RADVIDEO"];
    delete process.env["DNF_FFMPEG"];
    try {
      const tools = await resolveVideoPreviewTools([appRoot]);
      expect(tools.nvenc).toBe(join(toolsDirectory, "bink2nvenc.exe"));
      // radvideo64.exe 与 nvenc 同目录，应当被顺带找到。
      expect(tools.radVideo).toBe(join(toolsDirectory, "radvideo64.exe"));
    } finally {
      restoreEnvironment("DNF_BINK2NVENC", previous.nvenc);
      restoreEnvironment("DNF_RADVIDEO", previous.radVideo);
      restoreEnvironment("DNF_FFMPEG", previous.ffmpeg);
    }
    expect(libraryRoot).toBeDefined();
  });

  it("finds a bundled tool directory under a resources directory search root", async () => {
    // 安装版布局：extraResources 落在 <安装目录>\resources，register-ipc 会把
    // process.resourcesPath 一并作为搜索根传入。
    const resourcesRoot = await mkdtemp(join(tmpdir(), "dnf-video-resources-"));
    temporaryDirectories.push(resourcesRoot);
    const toolsDirectory = join(resourcesRoot, "tools", "bink2nvenc");
    await mkdir(toolsDirectory, { recursive: true });
    await Promise.all([
      writeFile(join(toolsDirectory, "bink2nvenc.exe"), "stub"),
      writeFile(join(toolsDirectory, "ffmpeg.exe"), "stub"),
    ]);

    const previous = {
      nvenc: process.env["DNF_BINK2NVENC"],
      radVideo: process.env["DNF_RADVIDEO"],
      ffmpeg: process.env["DNF_FFMPEG"],
    };
    delete process.env["DNF_BINK2NVENC"];
    delete process.env["DNF_RADVIDEO"];
    delete process.env["DNF_FFMPEG"];
    try {
      const tools = await resolveVideoPreviewTools([resourcesRoot]);
      expect(tools.nvenc).toBe(join(toolsDirectory, "bink2nvenc.exe"));
      expect(tools.ffmpeg).toBe(join(toolsDirectory, "ffmpeg.exe"));
    } finally {
      restoreEnvironment("DNF_BINK2NVENC", previous.nvenc);
      restoreEnvironment("DNF_RADVIDEO", previous.radVideo);
      restoreEnvironment("DNF_FFMPEG", previous.ffmpeg);
    }
  });

  it("ignores an environment override that does not point at a file", async () => {
    const previousNvenc = process.env["DNF_BINK2NVENC"];
    process.env["DNF_BINK2NVENC"] = join(tmpdir(), "definitely-missing-bink2nvenc.exe");
    try {
      const tools = await resolveVideoPreviewTools();
      expect(tools.nvenc).not.toBe(process.env["DNF_BINK2NVENC"]);
    } finally {
      restoreEnvironment("DNF_BINK2NVENC", previousNvenc);
    }
  });
});

describe("readBink2Header", () => {
  it("reads frame count, size and frame rate from the KB2n header", async () => {
    const { libraryRoot } = await createLibrary();
    const sample = join(libraryRoot, "sample.bk2");
    await writeFile(
      sample,
      buildBk2Bytes({ frameCount: 63, width: 970, height: 668, frameRate: 60 }),
    );

    await expect(readBink2Header(sample)).resolves.toEqual({
      frameCount: 63,
      width: 970,
      height: 668,
      frameRate: 60,
    });
  });

  it("reads frame counts above 255 and fractional frame rates", async () => {
    const { libraryRoot } = await createLibrary();
    const sample = join(libraryRoot, "long.bk2");
    await writeFile(
      sample,
      buildBk2Bytes({
        frameCount: 16_015,
        width: 970,
        height: 668,
        frameRate: 29.97,
        frameRateDivisor: 100,
      }),
    );

    await expect(readBink2Header(sample)).resolves.toEqual({
      frameCount: 16_015,
      width: 970,
      height: 668,
      frameRate: 29.97,
    });
  });

  it("returns null for a file that is not a KB2n container", async () => {
    const { libraryRoot } = await createLibrary();
    const sample = join(libraryRoot, "not-bk2.bk2");
    await writeFile(sample, Buffer.alloc(64, 0x41));

    await expect(readBink2Header(sample)).resolves.toBeNull();
  });
});

describe("binkConverterArgs", () => {
  it("prepends the BinkConv subcommand for the official dispatcher", () => {
    expect(binkConverterArgs("C:\\RAD Gametools\\radvideo64.exe", ["in.bk2"])).toEqual([
      "BinkConv",
      "in.bk2",
    ]);
  });

  it("passes arguments through for a standalone binkconv.exe", () => {
    expect(binkConverterArgs("C:\\tools\\binkconv.exe", ["in.bk2"])).toEqual(["in.bk2"]);
  });
});

describe("generateVideoPreview", () => {
  it("encodes the playback MP4 at full resolution with the highest quality preset", async () => {
    const { libraryRoot, category } = await createLibrary();
    await writeFile(
      win32.join(category, "0A 冰雪女剑buff.bk2"),
      buildBk2Bytes({ frameCount: 63, width: 970, height: 668, frameRate: 60 }),
    );

    const invocations: ConverterInvocation[] = [];
    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\0A 冰雪女剑buff.bk2",
      tools: { nvenc: "C:\\tools\\bink2nvenc.exe", radVideo: null, ffmpeg: null },
      runner: writeRequestedArtifact(invocations),
    });

    expect(result).toEqual({
      coverRelativePath: null,
      playbackRelativePath: "88\\0A 冰雪女剑buff.mp4",
    });
    const encode = invocations[0];
    expect(encode?.executable).toBe("C:\\tools\\bink2nvenc.exe");
    // 最高的预设与最低的量化值，且绝不能带 --width/--height（那会把画面缩小）。
    expect(encode?.args).toContain("p7");
    expect(encode?.args).toContain("--cq");
    expect(encode?.args).toContain("1");
    expect(encode?.args).not.toContain("--width");
    expect(encode?.args).not.toContain("--height");
    // 补丁库路径含中文时 bink2nvenc 打不开，必须走 ASCII 工作目录里的副本。
    const input = encode?.args[0];
    expect(input).toBeDefined();
    expect(input).not.toContain("冰雪");
    expect(isAsciiPath(input ?? "")).toBe(true);
    expect(win32.basename(input ?? "")).toBe("input.bk2");
    expect(win32.basename(win32.dirname(encode?.args[1] ?? ""))).toBe("encode");
    // bink2nvenc 的输出路径同样必须是纯 ASCII，产物名沿用英文固定名。
    const encodeOutput = encode?.args[1] ?? "";
    expect(isAsciiPath(encodeOutput)).toBe(true);
    expect(win32.basename(encodeOutput)).toBe("playback.mp4");
  });

  it("extracts the middle frame as a same-name JPG via the official BinkConv dispatcher", async () => {
    const { libraryRoot, category } = await createLibrary();
    await writeFile(
      win32.join(category, "0A 冰雪女剑buff.bk2"),
      buildBk2Bytes({ frameCount: 63, width: 970, height: 668, frameRate: 60 }),
    );

    const invocations: ConverterInvocation[] = [];
    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\0A 冰雪女剑buff.bk2",
      tools: { nvenc: null, radVideo: "C:\\RAD Gametools\\radvideo64.exe", ffmpeg: null },
      runner: writeRequestedArtifact(invocations),
    });

    expect(result).toEqual({
      coverRelativePath: "88\\0A 冰雪女剑buff.jpg",
      playbackRelativePath: null,
    });
    const cover = invocations[0];
    expect(cover?.args[0]).toBe("BinkConv");
    // 63 帧的中间帧是第 32 帧（1 基）。
    expect(cover?.args).toContain("/S32");
    expect(cover?.args).toContain("/E32");
    // 封面保持源分辨率，不带缩放开关。
    expect(cover?.args.some((arg) => arg.startsWith("/("))).toBe(false);
    // 封面同样要预乘导出，否则透明区会留成解码器的 127 灰。
    expect(cover?.args).toContain("/Z12000");
    await expect(readFile(win32.join(category, "0A 冰雪女剑buff.jpg"), "utf8")).resolves.toBe(
      "artifact",
    );
  });

  it("keeps an existing cover and only fills the missing playback file", async () => {
    const { libraryRoot, category } = await createLibrary();
    await Promise.all([
      writeFile(
        win32.join(category, "clip.bk2"),
        buildBk2Bytes({ frameCount: 10, width: 320, height: 240, frameRate: 30 }),
      ),
      writeFile(win32.join(category, "clip.jpg"), "custom-cover"),
    ]);

    const invocations: ConverterInvocation[] = [];
    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\clip.bk2",
      tools: { nvenc: "C:\\tools\\bink2nvenc.exe", radVideo: null, ffmpeg: null },
      runner: writeRequestedArtifact(invocations),
    });

    expect(result).toEqual({ coverRelativePath: null, playbackRelativePath: "88\\clip.mp4" });
    expect(invocations.map((invocation) => win32.basename(invocation.executable))).toEqual([
      "bink2nvenc.exe",
    ]);
    await expect(readFile(win32.join(category, "clip.jpg"), "utf8")).resolves.toBe("custom-cover");
  });

  it("keeps an existing playback file and only fills the missing cover", async () => {
    const { libraryRoot, category } = await createLibrary();
    await Promise.all([
      writeFile(
        win32.join(category, "clip.bk2"),
        buildBk2Bytes({ frameCount: 10, width: 320, height: 240, frameRate: 30 }),
      ),
      writeFile(win32.join(category, "clip.mp4"), "custom-playback"),
    ]);

    const invocations: ConverterInvocation[] = [];
    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\clip.bk2",
      tools: { nvenc: null, radVideo: "C:\\RAD Gametools\\radvideo64.exe", ffmpeg: null },
      runner: writeRequestedArtifact(invocations),
    });

    expect(result).toEqual({ coverRelativePath: "88\\clip.jpg", playbackRelativePath: null });
    expect(invocations.map((invocation) => win32.basename(invocation.executable))).toEqual([
      "radvideo64.exe",
    ]);
    await expect(readFile(win32.join(category, "clip.mp4"), "utf8")).resolves.toBe(
      "custom-playback",
    );
  });

  it("produces both artifacts when every tool is available", async () => {
    const { libraryRoot, category } = await createLibrary();
    await writeFile(
      win32.join(category, "clip.bk2"),
      buildBk2Bytes({ frameCount: 10, width: 320, height: 240, frameRate: 30 }),
    );

    const invocations: ConverterInvocation[] = [];
    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\clip.bk2",
      tools: {
        nvenc: "C:\\tools\\bink2nvenc.exe",
        radVideo: "C:\\RAD Gametools\\radvideo64.exe",
        ffmpeg: "C:\\ffmpeg.exe",
      },
      runner: writeRequestedArtifact(invocations),
    });

    expect(result).toEqual({
      coverRelativePath: "88\\clip.jpg",
      playbackRelativePath: "88\\clip.mp4",
    });
    // 播放素材走 BinkConv /Z2000 导出预乘 AVI 再让 ffmpeg 压成 MP4（这样透明区才是纯黑），
    // 封面走 radvideo64 抽帧，nvenc 全程用不上。
    expect(invocations.map((invocation) => win32.basename(invocation.executable))).toEqual([
      "radvideo64.exe",
      "ffmpeg.exe",
      "radvideo64.exe",
    ]);
  });

  it("flattens the transparent area to black via /Z12000 instead of leaving decoder grey", async () => {
    const { libraryRoot, category } = await createLibrary();
    await writeFile(
      win32.join(category, "clip.bk2"),
      buildBk2Bytes({ frameCount: 10, width: 320, height: 240, frameRate: 30 }),
    );

    const invocations: ConverterInvocation[] = [];
    await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\clip.bk2",
      tools: {
        nvenc: "C:\\tools\\bink2nvenc.exe",
        radVideo: "C:\\RAD Gametools\\radvideo64.exe",
        ffmpeg: "C:\\ffmpeg.exe",
      },
      runner: writeRequestedArtifact(invocations),
    });

    // /Z12000 = 处理 alpha（1000）+ 预乘（2000）+ 抑制不支持 alpha 的警告（10000），
    // 透明像素的 RGB 被清成 0，丢掉 alpha 后即纯黑。
    const exportCall = invocations[0];
    expect(exportCall?.args).toContain("BinkConv");
    expect(exportCall?.args).toContain("/Z12000");
    // binkConverterArgs 会把 `BinkConv` 前置，因此 args[1] 是输入、args[2] 才是输出。
    const exportTarget = exportCall?.args[2] ?? "";
    expect(win32.extname(exportTarget)).toBe(".avi");
    // 中间 AVI 必须独占一个目录，否则 spawnConverter 会取错首个产物。
    expect(win32.basename(win32.dirname(exportTarget))).toBe("playback-avi");

    const transcode = invocations[1];
    expect(win32.basename(transcode?.executable ?? "")).toBe("ffmpeg.exe");
    expect(transcode?.args).toContain("-pix_fmt");
    expect(transcode?.args).toContain("yuv420p");
    expect(transcode?.args[transcode.args.indexOf("-i") + 1]).toBe(exportTarget);
    expect(win32.basename(transcode?.args.at(-1) ?? "")).toBe("playback.mp4");
    // 编码器按 `-encoders` 实测选择（捆绑 ffmpeg 无 libx264，见
    // resolveH264EncoderProfile）；此测试里 ffmpeg 是假文件，探测失败回落 libx264 档。
    expect(transcode?.args).toContain("libx264");
  });

  it("prefers h264_nvenc when the ffmpeg build lists it instead of libx264", () => {
    // 模拟捆绑的 bink2 补丁版 ffmpeg `-encoders` 输出：只有 h264_nvenc、没有 libx264。
    const listing = [
      " V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)",
      " V....D hevc_nvenc           NVIDIA NVENC hevc encoder (codec hevc)",
      "",
    ].join("\n");
    const profile = parseEncoderProfile(listing);
    expect(profile.encoder).toBe("h264_nvenc");
    expect(profile.qualityArgs).toContain("p7");
  });

  it("falls back to the libx264 profile when the encoder probe fails", () => {
    expect(parseEncoderProfile("").encoder).toBe("libx264");
    expect(parseEncoderProfile(" V....D h264_mf  Media Foundation H.264").encoder).toBe("libx264");
  });

  it("skips the AVI round trip when the uncompressed intermediate would be too large", async () => {
    const { libraryRoot, category } = await createLibrary();
    await writeFile(
      win32.join(category, "clip.bk2"),
      // 16000×16000×4×255 超过 1.5 GB 的中间 AVI 上限。
      buildBk2Bytes({ frameCount: 255, width: 16000, height: 16000, frameRate: 30 }),
    );

    const invocations: ConverterInvocation[] = [];
    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\clip.bk2",
      tools: {
        nvenc: "C:\\tools\\bink2nvenc.exe",
        radVideo: "C:\\RAD Gametools\\radvideo64.exe",
        ffmpeg: "C:\\ffmpeg.exe",
      },
      runner: writeRequestedArtifact(invocations),
    });

    expect(result.playbackRelativePath).toBe("88\\clip.mp4");
    expect(invocations.map((invocation) => win32.basename(invocation.executable))).toEqual([
      "bink2nvenc.exe",
      "radvideo64.exe",
    ]);
  });

  it("falls back to ffmpeg frame extraction when radvideo64 is missing", async () => {
    const { libraryRoot, category } = await createLibrary();
    await writeFile(
      win32.join(category, "clip.bk2"),
      buildBk2Bytes({ frameCount: 10, width: 320, height: 240, frameRate: 30 }),
    );

    const invocations: ConverterInvocation[] = [];
    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\clip.bk2",
      tools: { nvenc: "C:\\tools\\bink2nvenc.exe", radVideo: null, ffmpeg: "C:\\ffmpeg.exe" },
      runner: writeRequestedArtifact(invocations),
    });

    expect(result).toEqual({
      coverRelativePath: "88\\clip.jpg",
      playbackRelativePath: "88\\clip.mp4",
    });
    const ffmpegCall = invocations.find(
      (invocation) => win32.basename(invocation.executable) === "ffmpeg.exe",
    );
    expect(ffmpegCall?.args).toContain("-frames:v");
  });

  it("produces nothing when no converter can be found", async () => {
    const { libraryRoot, category } = await createLibrary();
    await writeFile(
      win32.join(category, "clip.bk2"),
      buildBk2Bytes({ frameCount: 5, width: 320, height: 240, frameRate: 30 }),
    );

    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\clip.bk2",
      tools: { nvenc: null, radVideo: null, ffmpeg: "C:\\ffmpeg.exe" },
      runner: async () => {
        throw new Error("the runner must not be reached without a converter");
      },
    });

    expect(result).toEqual({ coverRelativePath: null, playbackRelativePath: null });
  });

  it("stays silent when the converter yields no artifact", async () => {
    const { libraryRoot, category } = await createLibrary();
    await writeFile(
      win32.join(category, "clip.bk2"),
      buildBk2Bytes({ frameCount: 5, width: 320, height: 240, frameRate: 30 }),
    );

    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "88\\clip.bk2",
      tools: {
        nvenc: "C:\\tools\\bink2nvenc.exe",
        radVideo: "C:\\RAD Gametools\\radvideo64.exe",
        ffmpeg: "C:\\ffmpeg.exe",
      },
      runner: async () => null,
    });

    expect(result).toEqual({ coverRelativePath: null, playbackRelativePath: null });
  });

  it("reports nothing for a path that escapes the library root", async () => {
    const { libraryRoot } = await createLibrary();

    const result = await generateVideoPreview({
      libraryRoot,
      relativePath: "..\\outside.bk2",
      tools: {
        nvenc: "C:\\tools\\bink2nvenc.exe",
        radVideo: "C:\\RAD Gametools\\radvideo64.exe",
        ffmpeg: "C:\\ffmpeg.exe",
      },
      runner: async () => {
        throw new Error("the runner must not be reached for a rejected path");
      },
    });

    expect(result).toEqual({ coverRelativePath: null, playbackRelativePath: null });
  });
});
