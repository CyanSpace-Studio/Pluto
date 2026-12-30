# Pluto

Pluto 是一款轻量、零 npm 依赖、本地优先的个人学术研究工作台（Research Studio），面向**自己正在撰写的学术论文**，将双语卡片式精读审阅、所见即所得 Markdown 编辑、文献库核验、原始资料管理、多格式论文排版与 AI 协同修订整合在一个简洁的本地应用中。

## 核心特性

- **双语卡片审阅与全文视图**
  - 按段落拆分为独立审阅卡片，支持鼠标侧边全边缘流体月牙弯翻页与键盘快捷键（`←` / `→`、`⌘K`、`⌘,`）。
  - 双语左右/上下自动适配排布（遇到宽表格或宽公式自动切换上下并列，也支持手动切换），正文内置所见即所得 Markdown 编辑器。
  - 全文模式按章节连续呈现，与卡片模式复用一致的编辑与批注体验。
- **精细化标注与多标签体系**
  - 支持正文划词高亮标记（可不写评语仅标记，也可附带修改意见）与图片区域拖拽框选标注。
  - 多选自定义标签支持全局重命名、删除与筛选，卡片顶部进度条支持多标签平滑渐变着色。
- **Pluto AI 与动态 Worktree 修订**
  - 支持 **三种 AI 接入模式**：
    1. **探测模式**：自动发现本机已安装的 `agy`、`codex`、`claude` (`claudecode`)、`kimi` 等 CLI 工具并实测真实连通性，通过即可直接使用。
    2. **OAuth 模式**：按 AI 运营商（OpenAI / Anthropic / Google / Moonshot / OpenRouter / 自定义 OAuth 2.0 PKCE）独立配置并跳转官网授权登录。
    3. **API Key 模式**：支持 OpenAI 兼容接口（OpenAI / DeepSeek / 通义 / Ollama 等）与 Google Gemini API。
  - 批注弹窗内置「修改」按钮，支持单条批注专项修复与综合多条批注的整体修订；AI 在用户设定的 Worktree 上限内按学术语境自主决定方案数量与修改方向，短内容多方案自动并列对照，双语模式下自动同步修订中英文正文。
- **独立文献库与行内引用**
  - 支持 BibTeX 导入导出、APA / IEEE / GB/T 7714 等引用格式切换、分类筛选与人工核验状态流转。
  - 正文输入 `@` 或 `/cite` 自动联想匹配文献，已引用条目蓝色高亮并支持点击预览。
- **原始资料与论文排版工作台**
  - 原始资料库统一管理实验数据、图表、PDF 与笔记，支持一键插入正文卡片。
  - 论文排版模块支持 Markdown、Word（所见即所得单栏/双栏/双页）以及 HTML、LaTeX 源码实时渲染与导出。
- **细粒度版本管理与本地优先存储**
  - 卡片、章节、文献、原始资料与排版稿均内置 `v1 | 〇` 分裂式版本控制，支持随时提交说明与一键切换历史版本。
  - 所有论文数据（`papers/`）、文献库（`library/`）和配置（`pluto.config.json`）均以纯文件形式保存在本地目录中，不上传云端。

## 快速开始

### 环境要求

- **必需**：Node.js >= 20（零第三方 npm 依赖，无需 `npm install`）
- **推荐**：Git（用于仓库快照与隔离 Worktree 修订）
- **可选**：
  - Python 3（Word `.docx` 解析与导出）
  - PyMuPDF（`pip install pymupdf`，用于 PDF 论文导入与 LaTeX PDF 预览）
  - TeX Live（`xelatex` / `bibtex`，用于 LaTeX 编译 PDF）

### 启动方式

```bash
git clone https://github.com/CyanSpace-Studio/Pluto.git
cd Pluto
npm start
```

启动后在浏览器访问 `http://127.0.0.1:4173`。首次打开空白工作区时，可直接点击「新建空白论文」或「导入论文（`.md` / `.pdf` / `.html`）」开始使用，并前往「设置 -> AI 配置」完成本机 CLI 探测、OAuth 登录或 API Key 配置。

自定义监听地址与端口：

```bash
HOST=0.0.0.0 PORT=4173 node server.mjs
```

## 目录结构

```text
Pluto/
├── server.mjs          # 零依赖 Node.js 本地服务与 REST API
├── lib/
│   └── aiEngine.mjs    # AI 三模式引擎（CLI 探测 / OAuth / API Key）
├── app/                # 原生 ES Modules 前端界面与样式
├── scripts/            # PDF 解析与多格式排版构建脚本
├── papers/             # 本地论文工作区数据（已 gitignore）
├── library/            # 本地参考文献库（已 gitignore）
└── pluto.config.json   # 本地 AI 与 Worktree 配置（已 gitignore）
```
