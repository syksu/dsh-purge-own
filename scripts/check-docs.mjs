// 文档跟着版本走：package.json、package-lock.json、README、CHANGELOG 必须一致。
import fs from "node:fs";

const read = (file) => fs.readFileSync(file, "utf8");
const pkg = JSON.parse(read("package.json"));
const version = pkg.version;
const readme = read("README.md");
const changelog = read("CHANGELOG.md");
const lock = JSON.parse(read("package-lock.json"));
const problems = [];

if (lock.version !== version || lock.packages?.[""]?.version !== version)
  problems.push("package-lock.json 两处根包版本须与 package.json 一致");
if (!readme.includes("DSH 0.4.0-rc.1"))
  problems.push("README.md 缺少 DSH 0.4.0-rc.1 版本范围");
if (!readme.includes("github:syksu/dsh-purge-own#"))
  problems.push("README.md 缺少 github:syksu/dsh-purge-own 安装地址");
if (/github\.com\/(?!syksu\/)[^/\s)]+\/dsh-purge-own/i.test(readme))
  problems.push("README.md 不应指向其它上游仓库");
for (const file of ["AGENTS.md", "CHANGELOG.md", "NOTICE.md", "docs/detail.zh.md", "docs/detail.en.md", "package.json"]) {
  if (!read(file).includes("YuJunZhiXue/dsh-purge 1.1.71"))
    problems.push(`${file} 缺少统一上游说明 YuJunZhiXue/dsh-purge 1.1.71`);
}
if (!changelog.includes(`## ${version} — `))
  problems.push(`CHANGELOG.md 缺少“## ${version} — <日期>”条目`);
if (pkg.repository?.url !== "git+https://github.com/syksu/dsh-purge-own.git")
  problems.push("package.json repository 必须指向 syksu/dsh-purge-own");
if (pkg.dsh?.compatibility?.dshReleases?.["0.4.0-rc.1"] !== "compatible")
  problems.push("package.json 必须声明 DSH 0.4.0-rc.1 compatible");

if (problems.length) {
  console.error("✗ 文档与版本不一致：");
  for (const p of problems) console.error("  - " + p);
  process.exit(1);
}
console.log(`✓ 文档版本一致：${version}`);
