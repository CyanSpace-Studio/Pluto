# Pluto

Pluto 是一款轻量、零 npm 依赖、本地优先的个人学术研究工作台（Research Studio），面向**自己正在撰写的学术论文**，将双语卡片式精读审阅、所见即所得 Markdown 编辑、文献库核验、原始资料管理、多格式论文排版与 AI 协同修订整合在一个简洁的本地应用中。

## 核心特性

- **双语卡片审阅与全文视图**
  - 按段落拆分为独立审阅卡片，支持鼠标侧边全边缘流体月牙弯翻页与键盘快捷键（`←` / `→`、`⌘K`、`⌘,`）。
  - 双语左右/上下自动适配排布（遇到宽表格或宽公式自动切换上下并列，也支持手动切换），正文内置所见即所得 Markdown 编辑器。
  - 全文模式按章节连续呈现，配备与卡片模式一致的划词标注、多色高亮与可隐藏右侧栏。
- **精细化标注与多标签体系**
  - 支持正文划词 5 色高亮标记（不写评语点击空白处自动暂存，点击文中高亮随时弹出编辑框修改评论或颜色）与图片区域拖拽框选标注。
  - 卡片与全文模式均支持紧凑右侧栏（顶部展示批注，下方以紧凑胶囊展示关联卡片与参考文献简称）；隐藏侧栏时在卡片顶部显示关联与文献计数入口。
  - 多选自定义标签支持全局重命名、删除与筛选，卡片顶部进度条支持多标签平滑渐变着色。
- **内置 Dev Agent（可视化自进化改造）**
  - 点击左下角「Dev」进入 Dev 模式：自动停止内容编辑、保留界面点击交互，方便定位任意状态。
  - 按 `D` 键触发锁屏与框选标注，自动捕获 DOM 选择器、片段与计算样式交给 Dev Agent 直接修改 Pluto 源码。
  - 独立脱离主服务的 Worker 进程执行改码，改前自动备份支持一键回滚，后端变更自动平滑重启且对话与标注状态持久保留在 `~/.pluto/dev`。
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

### 安装与启动（推荐全局命令 + 独立数据目录 Vault）

```bash
git clone https://github.com/CyanSpace-Studio/Pluto.git
cd Pluto
npm link
```

绑定一个独立的论文数据目录（可放进 iCloud Drive、Syncthing 或你的私有 Git 仓库，与 Pluto 程序代码彻底解耦）：

```bash
pluto use ~/PlutoVault --git   # 仅首次执行，将默认数据目录设为 ~/PlutoVault
pluto                          # 以后在任意目录输入 pluto，即自动启动并在浏览器打开
```

常用 CLI 命令：

```bash
pluto                          # 启动默认 Vault 并自动打开浏览器（若已运行则直接拉起浏览器）
pluto ~/AnotherVault           # 临时打开指定数据目录
pluto status                   # 查看当前 Vault 路径、论文数量与服务运行状态
pluto --host 0.0.0.0 --port 4173 --no-open   # 仅启动服务（适合局域网/自托管）
```

也可以直接运行 `npm start` 启动本地服务（浏览器访问 `http://127.0.0.1:4173`）。首次打开空白工作区时，可直接点击「新建空白论文」或「导入论文（`.md` / `.pdf` / `.html`）」开始使用，并前往「设置 -> AI 配置」完成本机 CLI 探测、OAuth 登录或 API Key 配置。

### 多电脑迁移

1. 新电脑安装软件：`git clone https://github.com/CyanSpace-Studio/Pluto.git && cd Pluto && npm link`
2. 同步你的独立 Vault 目录（例如私有 Git 仓库或云盘中的 `~/PlutoVault`），执行 `pluto use ~/PlutoVault`
3. 运行 `pluto`，在设置页重新探测本机 CLI 或完成 OAuth 授权即可（AI 凭证保存在本机 `~/.pluto/ai.config.json`，不会随数据目录外泄）

## 目录结构

```text
Pluto/                  # 纯软件代码仓库
├── bin/pluto.mjs       # 全局 CLI 入口（pluto / pluto use / pluto status）
├── server.mjs          # 零依赖 Node.js 本地服务与 REST API
├── lib/
│   ├── aiEngine.mjs    # AI 三模式引擎（CLI 探测 / OAuth / API Key）
│   ├── devAgent.mjs    # 内置 Dev Agent 控制器、持久化与回滚备份
│   ├── devWorker.mjs   # 脱离主服务的独立改码 Worker（重启不丢失）
│   ├── devRestart.mjs  # 平滑重启辅助脚本
│   └── vault.mjs       # 独立数据目录 (Vault) 与本机配置解析
├── app/                # 原生 ES Modules 前端界面与样式
└── scripts/            # PDF 解析与多格式排版构建脚本

~/PlutoVault/           # 独立论文数据目录（可自由同步或私仓托管）
├── papers/             # 论文卡片、批注、图片、原始资料与版本历史
└── library/            # 参考文献库 (BibTeX + 核验元信息)

~/.pluto/               # 本机私有配置（不进入 Vault）
├── config.json         # 默认 Vault 路径指针
├── ai.config.json      # 本机 AI 引擎与 Dev Agent 配置
└── dev/                # Dev Agent 对话记录、框选标注与回滚快照
```
