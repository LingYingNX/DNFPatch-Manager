"use strict";

async function loadLatestRelease() {
  const repository = "LingYingNX/DNFPatch-Manager";
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
    headers: { Accept: "application/vnd.github.html+json" },
    cache: "no-cache",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`GitHub Release HTTP ${response.status}`);

  const release = await response.json();
  const version = release.tag_name;
  const date = release.published_at?.slice(0, 10);
  const installer = release.assets.find(({ name }) => /^dnf-patch-manager-.+-setup\.exe$/i.test(name));

  for (const label of document.querySelectorAll("[data-release-version]")) {
    label.textContent = version;
    label.hidden = false;
  }
  document.querySelector("[data-release-badge]").textContent = date ? `${version} · ${date}` : version;
  document.querySelector("[data-release-date]").textContent = date ?? "";

  for (const link of document.querySelectorAll("[data-release-download]")) {
    link.href = installer?.browser_download_url ?? release.html_url;
  }

  if (release.body_html?.trim()) {
    // GitHub renders and sanitizes the Release Markdown for this media type.
    document.querySelector("[data-release-notes]").innerHTML = release.body_html;
  }
}

loadLatestRelease().catch((error) => console.warn("无法读取最新 GitHub Release", error));
