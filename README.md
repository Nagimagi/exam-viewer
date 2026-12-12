# ExamViewer

把 ExamTopics 风格的题库变成一个**可练习、可搜索、中英双语**的静态站点。
纯 HTML/CSS/JS，无运行时依赖，直接把仓库推到 GitHub Pages 就能分享。

> 目标题库示例：[AI-103: Developing AI Apps and Agents on Azure](https://www.examtopics.com/exams/microsoft/ai-103/view/)（187 题，19 页）。
> 本仓库只内置一份**自编示例题**；抓取脚本在本地运行时才会生成真实题库数据，原因见[版权与分享](#版权与分享)。

## 为什么需要它

常见的题库镜像（例如参考站点）只渲染「题目 + 选项 + 答案」，把 **case study（案例研究）整段题干丢掉了**，
导致同一案例下的题目无法作答。ExamViewer 做了三件事：

1. **还原案例研究**：解析时把每个问题里重复的案例文本抽出来，变成可折叠的独立面板；同一案例的所有题目共享它。
2. **中英双语**：每个文本块是 `{ en, zh }`。顶栏是默认语言，题目右上角还能单独切换「EN / 中 / 双语」，双语模式上下对照。
3. **持续刷新**：`scrape` → `translate` → `build-index` 三步流水线，官方加题后重跑即可，翻译结果有缓存，不会重复付费。

## 功能

- 练习模式：单选 / 多选 / hotspot 参考答案，提交后标记对错，记录你的选择
- 题目网格 + 筛选（全部 / 未答 / 错题 / 标记）+ 关键词搜索
- 标记、笔记、进度全部存在浏览器 `localStorage`，不上传任何数据
- 明暗两套主题（Linear 风格：单一紫色 accent、hairline 边框、8/12px 圆角、密集排版）
- 键盘操作：`1–9` 选项、`Enter` 提交/下一题、`J/K` 翻页、`F` 标记、`L` 切换语言、`C` 折叠案例、`T` 主题、`?` 帮助
- 导入题库：拖入 JSON 文件或填 URL，即可在任意设备上加载自己的题库
- 图片自动保留（hotspot / drag & drop 的截图仍然可见）

## 目录结构

```
examviewer/
├─ index.html               # 单页应用外壳
├─ assets/
│  ├─ styles.css            # 设计 token + 组件样式（明/暗）
│  └─ app.js                # 路由、渲染、练习状态、导入
├─ data/
│  ├─ index.json            # 题库清单（网站启动时读取）
│  └─ exams/
│     └─ sample-ai-103.json # 自编示例题库
├─ tools/
│  ├─ scrape.mjs            # ExamTopics → JSON（支持分页 / cookie / 缓存）
│  ├─ import-pdf.mjs        # PDF → JSON（题目/案例/解析/截图）
│  ├─ import-mirror.mjs     # 参考站点中文题库 → JSON
│  ├─ merge-zh.mjs          # 把参考题库的中文合并进 PDF 题库
│  ├─ extract-hotarea.mjs   # 识别截图题：OCR 选项 + 高亮答案
│  ├─ translate.mjs         # 填充 zh 字段（Google / OpenAI 兼容 / MyMemory）
│  ├─ build-index.mjs       # 重建 data/index.json
│  ├─ serve.mjs             # 本地静态服务器
│  └─ lib/                  # HTML/文本/PDF/PNG/OCR 解析（零依赖）
└─ .github/workflows/pages.yml
```

## 快速开始

```powershell
cd examviewer
node tools/serve.mjs          # http://127.0.0.1:5173
```

要求 Node.js ≥ 20。**不要直接双击 `index.html`**：`file://` 下浏览器不允许 `fetch` 本地 JSON。

```powershell
npm test        # 解析器单元测试（node:test，无依赖）
```

## 从 PDF 导入全部题目（推荐）

仓库不附带题库文件。如果你有打印版的题库 PDF（例如 `AI-103 187题.pdf`），把它放到 `data/exams/` 下：

```powershell
npm install                                   # 安装 pdfjs-dist
node tools/import-pdf.mjs "data/exams/AI-103 187题.pdf"
node tools/build-index.mjs
```

脚本会：

- 解析 5 个 section、5 个 testlet 案例研究、187 道题，保留 `Explanation/Reference` 解析；
- 把 hotspot / drag & drop 的答案区域截图抽成 PNG（`data/exams/ai-103-assets/`）：未作答的那张放进题干，选中答案的那张放进答案；
- 没有字母答案的题，用解析里的 `Box N:` / `Step N:` 还原参考答案。

`--no-images` 跳过截图提取，`--text <file>` 复用已提取的文本（`tools/extract-pdf.mjs` 可单独导出文本）。

## 识别截图题里的选项（Hot area）

hotspot / drag & drop 的选项只存在于截图里，`extract-hotarea.mjs` 会把它们读成可点选的选项：

```powershell
node tools/extract-hotarea.mjs --dry-run --report   # 先看识别结果
node tools/extract-hotarea.mjs                      # 写入 data/exams/ai-103.json
node tools/build-index.mjs
```

流程（Windows 自带 OCR，无需 key、无需联网）：

1. 用 `Windows.Media.Ocr` 把「Answer Area」截图按 3 倍放大后识别，得到文字行与坐标；
2. 用像素分析找边框，把同一列、上下相邻的行归成一个下拉框（`Box 1`、`Box 2`…），左侧的标签文字作为字段名；
3. 用像素分析找浅绿色高亮行（`RGB ≈ 196,227,196`），高亮所在行 = 正确答案；PDF 文本里的 `Box N: ...` 是权威值，两者互相校验；
4. 对「For each statement, select Yes / No」表格，按行切出陈述句，选项固定为 Yes / No；
5. drag & drop 题把左侧「Options」栏的方块文字当作选项池，再用 `Step N:` 答案做前缀匹配。

识别结果写进 JSON 的 `hotAreas`：

```json
"hotAreas": {
  "kind": "hotspot",              // hotspot | dragdrop | statements | text
  "areas": [
    { "label": "Deployment type", "options": ["Standard", "Global Standard", "Global Provisioned"], "answer": "Standard", "source": "pdf" }
  ]
}
```

`source` 说明答案来自哪里：`pdf`（PDF 文本命中选项）、`highlight`（绿色高亮）、`pdf-unverified`（PDF 有答案但没在选项里找到，已追加为选项）。查看器会把每个 area 渲染成下拉框，提交后按 area 逐个判分。

OCR 结果缓存在 `tools/.cache/ocr/`，重跑只处理新图；`--scale` 控制放大倍数。识别不准的词会用题库自身的词表纠正（`Toot`→`Tool`、`A1`→`AI`、`Contnbutor`→`Contributor`）。

## 抓取新题

```powershell
# 只抓第 1 页（任何网络都能跑，用来验证链路）
node tools/scrape.mjs --exam microsoft/ai-103 --pages 1

# 抓全部 19 页（需要登录 Cookie，见下）
node tools/scrape.mjs --exam microsoft/ai-103 --pages all

# 指定输出文件 / 抓取间隔 / 忽略缓存
node tools/scrape.mjs --exam microsoft/ai-103 --pages 1-5 --delay 2000 --fresh
```

ExamTopics 现在只对未登录用户开放第 1 页，第 2 页起会返回登录墙。脚本检测到登录墙会直接提示，而不是静默写入空数据。

获取 Cookie：

1. 浏览器登录 <https://www.examtopics.com>；
2. 打开开发者工具 → Network → 刷新任意 `/exam.../view/2/` 请求 → 复制请求头里的 `Cookie` 整行；
3. 传给脚本：

```powershell
$env:EXAMTOPICS_COOKIE = "examtopics_session=...; cf_clearance=..."
node tools/scrape.mjs --exam microsoft/ai-103 --pages all
# 或
node tools/scrape.mjs --exam microsoft/ai-103 --pages all --cookie-file .\cookie.txt
```

脚本行为：

- 顺序抓取，默认 1.5s 间隔 + 随机抖动，失败自动重试 3 次
- 原始 HTML 缓存在 `tools/.cache/pages/`，中断后重跑不会重复下载
- 按 `data-id` 去重、按题号排序
- **案例研究抽取**：连续的、共享长公共前缀的 `Case Study` 题目会被分组，公共前缀变成 `caseStudies[]`，题目只保留自己的提问部分（前缀按最后一个句号截断，避免截断单词）

生成的 `data/exams/<id>.json` 结构见下。抓完记得跑一次清单重建：

```powershell
node tools/build-index.mjs
```

## 中文参考题库（离线备用）

参考站点 `exam.cybervoidstar.com` 公开了一份 161 题的中文题库（含答案，但**不含案例研究正文**）。除了单独导入，还可以把它的中文按题合并进 PDF 题库：

```powershell
node tools/import-mirror.mjs   # 下载 161 题中文题库 → data/exams/ai-103-zh-reference.json
node tools/merge-zh.mjs        # 按模块对齐，把中文题干/选项/答案写进 data/exams/ai-103.json
node tools/build-index.mjs
```

合并规则：两份题库同属一套题、按模块同序排列，所以先按「选项集合完全一致」找锚点（用最长递增子序列去掉乱序噪声），再把锚点之间等长的间隙按顺序配对；长度不等的间隙用英文片段 + `Agent1`/`Search1` 这类标识符打分，阈值不够就留空。最后再补一轮跨模块的全局精确匹配与图形题配对。

被参考题库收录的题会拿到中文（当前 187 题中 138 题），其余保持英文，页面会自动回退。

```powershell
node tools/merge-zh.mjs --dry-run --report   # 只统计匹配结果，不写文件
```

| 文件 | 内容 | 案例研究 | 语言 |
| --- | --- | --- | --- |
| `ai-103.json` | 187 题（PDF 解析），含案例与截图 | ✅ 完整 | 参考题库可覆盖的部分为中文，其余英文 |
| `ai-103-zh-reference.json` | 参考站点，161 题 | ❌ 源数据没有 | 中文题干 + 英文选项 |

两个文件默认都不进公开仓库（见 `.gitignore`）。

## 翻译成中文

`translate.mjs` 只翻译缺失的 `zh`，结果按文本哈希缓存在 `tools/.cache/translations.json`，可以随时中断重跑。

```powershell
# 只统计还缺多少
node tools/translate.mjs data/exams/ai-103.json --dry-run

# 使用 OpenAI 兼容接口（推荐：术语一致、可保留 HTML 标签）
$env:OPENAI_API_KEY  = "sk-..."
$env:OPENAI_BASE_URL = "https://api.openai.com/v1"     # DeepSeek: https://api.deepseek.com/v1；Ollama: http://localhost:11434/v1
$env:TRANSLATE_MODEL = "gpt-4o-mini"
node tools/translate.mjs data/exams/ai-103.json --engine openai

# 使用 Google 公共接口（无需 key，但部分网络不可达；脚本会先做连通性探测）
node tools/translate.mjs data/exams/ai-103.json --engine google

# 使用 MyMemory 免费接口（无需 key；单次 ≤480 字符，按天限流量）
node tools/translate.mjs data/exams/ai-103.json --engine mymemory --budget 5000

# 强制重译前 20 题（例如换了术语表）
node tools/translate.mjs data/exams/ai-103.json --force --limit 20
```

`--engine mymemory` 会把长文本按句子切成 ≤480 字符的请求，按行保留段落结构；配额用完时会停下来并提示，已完成的片段都在缓存里，第二天用同样的命令继续即可。`--budget` 用来限制本次最多发送多少字符。

翻译规则：保留 `Microsoft Foundry`、`Microsoft Entra ID`、`Agent1`、`SC_Agent1_Dev` 等产品名/标识符，
保留 `<br>`、`<img>` 等标签与列表编号。译文缺失时页面自动回退英文，不会出现空白。

## 一键刷新（官方出新题后）

```powershell
npm run refresh     # = scrape --pages all && translate && build-index
```

如果 PowerShell 禁止运行 `npm.ps1`，直接用 `npm.cmd run refresh`，或者逐步执行：

```powershell
node tools/scrape.mjs --exam microsoft/ai-103 --pages all
node tools/translate.mjs data/exams/ai-103.json --engine openai
node tools/extract-hotarea.mjs
node tools/build-index.mjs
```

题目数量会随官方变化（当前站点显示 19 页）；脚本不写死页数，总是读取页面上的 “Viewing page X out of N pages”。
只有新增/改动过的题会重新翻译。

## 数据格式（schema v1）

```jsonc
{
  "schemaVersion": 1,
  "id": "ai-103",
  "code": "AI-103",
  "provider": "Microsoft",
  "title": { "en": "...", "zh": "..." },
  "sourceUrl": "https://www.examtopics.com/exams/microsoft/ai-103/",
  "scrapedAt": "2026-12-12T00:00:00.000Z",
  "caseStudies": [
    {
      "id": "cs1",
      "title": { "en": "...", "zh": "..." },
      "body": { "en": "...", "zh": "..." },
      "questionNumbers": [1, 2]
    }
  ],
  "questions": [
    {
      "id": "1000630",
      "number": 2,
      "topic": "1",
      "type": "single",           // single | multiple | hotspot | dragdrop
      "multi": false,
      "caseStudyId": "cs1",       // 空字符串表示独立题
      "stem": { "en": "...", "zh": "..." },
      "explanation": { "en": "...", "zh": "..." },
      "choices": [
        { "key": "A", "text": { "en": "...", "zh": "..." } }
      ],
      "answer": {
        "letters": ["B"],         // 无 letter 时用 text
        "text": { "en": "", "zh": "" },
        "images": ["data/exams/ai-103-assets/fig-002.png"]
      },
      "votes": [ { "answer": "B", "percent": 50, "votes": 16 } ]
    }
  ]
}
```

所有可翻译文本都是 `{ en, zh }`；也接受纯字符串（等价于 `{ en }`）。
渲染前会做 HTML 白名单过滤（`br/p/img/table/...`，仅 `http(s)` 图片与链接），导入别人给的 JSON 也安全。

## 发布到 GitHub Pages

1. 新建仓库，把 `examviewer/` 目录的内容作为仓库根目录提交：
   ```powershell
   cd examviewer
   git init
   git add .
   git commit -m "feat: exam viewer with bilingual case studies"
   git branch -M main
   git remote add origin https://github.com/<you>/<repo>.git
   git push -u origin main
   ```
2. 仓库 **Settings → Pages → Build and deployment → Source: GitHub Actions**。
3. 推送到 `main` 会自动跑 `.github/workflows/pages.yml`（会先用 `build-index.mjs` 重建清单，再发布整个站点）。

站点是纯静态的，页面、进度、导入都用相对路径，放在 `/<repo>/` 子路径下也能正常工作。

## 版权与分享

- 题目内容归 Microsoft / ExamTopics 等权利人所有。抓取结果仅适合**本地个人复习**。
- 因此 `.gitignore` 默认排除 `data/exams/*.json`（仅保留 `sample-*.json`），避免把抓取内容误推到公开仓库。
- 想分享给朋友时，推荐两种方式：
  1. 只公开 App（本仓库），每个人自己跑 `scrape` + `translate` 生成本地题库；
  2. 把题库 JSON 放在你有权发布的位置，让使用者通过「导入题库 → URL」加载。
- 本项目不托管、不代发任何第三方题库；请自行确认所在地区法律与网站条款。

## 常见问题

**页面提示「题库清单加载失败」**
用 `node tools/serve.mjs` 启动本地服务器，或部署到 Pages；不要用 `file://`。

**抓第 2 页开始是空的**
登录墙。按上面步骤提供 `--cookie` / `EXAMTOPICS_COOKIE`。

**示例题库里为什么只有 6 题？**
示例题是本项目自编的，用于演示案例研究面板、双语切换与练习流程，不是真题。真实题库运行 `scrape` 生成。

**图片不显示**
题目图片指向 `img.examtopics.com`，需要能访问该域名；站点不做图片代理。

**翻译很慢或失败**
Google 公开接口在部分网络不可达，脚本会提前探测并给出提示；建议使用 OpenAI 兼容接口（支持 OpenAI / Azure OpenAI / DeepSeek / Ollama 等）。

## 设计说明

UI 遵循 [VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md) 中 Linear 的分析：
`#010102` 画布、surface 阶梯、1px hairline、唯一点缀色、8/12px 圆角、13px 正文、等宽数字。
所有颜色都来自 `assets/styles.css` 顶部的语义 token，明暗主题共用一套组件；不引入外部字体与图片资源。
