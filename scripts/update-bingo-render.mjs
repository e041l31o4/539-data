import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const OWNER = "e041l31o4";
const REPO = "539-data";
const BRANCH = "main";
const TOKEN = process.env.GITHUB_TOKEN;
const FILES = ["data/bingo-data.json", "data/bingo-live.json"];
const ROOT = process.cwd();
const originalContents = new Map();

if (!TOKEN) {
  throw new Error("Missing GITHUB_TOKEN. Add a fine-grained GitHub token with Contents: Read and write for e041l31o4/539-data in Render environment variables.");
}

const headers = {
  "Accept": "application/vnd.github+json",
  "Authorization": "Bearer " + TOKEN,
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "539-data-bingo-sync"
};

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
    signal: AbortSignal.timeout(30000)
  });
  const bodyText = await response.text();
  let body;
  try { body = bodyText ? JSON.parse(bodyText) : {}; } catch { body = { message: bodyText.slice(0, 500) }; }
  if (!response.ok) {
    throw new Error("GitHub API HTTP " + response.status + " for " + url + ": " + (body.message || bodyText.slice(0, 300)));
  }
  return body;
}

async function loadStateFiles() {
  fs.mkdirSync(path.join(ROOT, "data"), { recursive: true });
  for (const file of FILES) {
    const url = "https://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/" + BRANCH + "/" + file + "?ts=" + Date.now();
    const response = await fetch(url, {
      headers: { "User-Agent": "539-data-bingo-sync", "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error("Cannot restore " + file + " from GitHub raw: HTTP " + response.status);
    const sourceText = await response.text();
    originalContents.set(file, sourceText);
    fs.writeFileSync(path.join(ROOT, file), sourceText);
  }
}

async function publishChangedFiles() {
  const tree = await request("https://api.github.com/repos/" + OWNER + "/" + REPO + "/git/trees/" + BRANCH + "?recursive=1");
  const blobs = new Map((tree.tree || []).map(item => [item.path, item.sha]));
  for (const file of FILES) {
    const localText = fs.readFileSync(path.join(ROOT, file), "utf8");
    if (localText === originalContents.get(file)) {
      console.log("No change:", file);
      continue;
    }
    const bytes = Buffer.from(localText, "utf8");
    const currentSha = blobs.get(file);
    const payload = {
      message: "bingo: publish official TOP20 live data",
      content: bytes.toString("base64"),
      branch: BRANCH
    };
    if (currentSha) payload.sha = currentSha;
    await request("https://api.github.com/repos/" + OWNER + "/" + REPO + "/contents/" + file, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    console.log("Published", file, bytes.length, "bytes");
  }
}

async function main() {
  await loadStateFiles();
  console.log("Restored previous Bingo archive from GitHub main.");
  execFileSync(process.execPath, ["scripts/update-bingo.mjs"], { cwd: ROOT, stdio: "inherit", timeout: 240000 });
  await publishChangedFiles();
  console.log("Bingo official sync and GitHub publication completed.");
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
