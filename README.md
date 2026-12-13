# opencode-logo
# custom-logo 插件结构与实现说明

> opencode 1.x 的 TUI 插件，把首页的 `opencode` 字样替换为自定义方块字主题。
> 支持主题自动发现、从远程仓库同步主题、多选卸载主题、插件自我更新与回滚。
> 兼容 Linux / macOS / Windows，配置目录与 opencode 本体解析规则一致。

---

## 一、目录总览

```
~/.config/opencode/
├── tui.json                       # 把插件注册给 opencode
└── plugins/
    └── custom-logo/
        ├── package.json           # 插件入口声明
        ├── tui.tsx                # 核心：调度器
        ├── common.tsx             # 方块字表 + 渲染工具
        ├── furina.tsx             # 主题
        ├── kipfel.tsx             # 主题
        ├── mahiro.tsx             # 主题
        ├── miku.tsx               # 主题
        ├── mtf.tsx                # 主题
        ├── neko.tsx               # 主题
        ├── .current               # 当前主题名（自动生成）
        ├── *.tsx.disabled         # Windows 卸载时占用无法删除的残留（不会加载）
        └── .plugin-backup/        # 插件更新备份（更新后出现）
            ├── tui.tsx
            ├── common.tsx
            ├── package.json
            └── .version
```

| 文件 | 必需 | 产生方式 | 一句话说明 |
|---|---|---|---|
| `tui.json`（在上层目录） | ✅ | 手写 | 告诉 opencode「plugins/custom-logo 这个目录是个 TUI 插件」 |
| `package.json` | ✅ | 手写 | 声明 `exports["./tui"] = "./tui.tsx"`，这是插件入口 |
| `tui.tsx` | ✅ | 手写 | 插件主体：扫描主题、渲染首页、注册命令、同步与自我更新 |
| `common.tsx` | ✅ | 手写 | 提供 `GLYPHS`（A-Z 0-9 方块字）和 `renderWord()` |
| `*.tsx`（主题） | ✅ ≥1 | 手写/下载 | 每套主题的显示内容 |
| `.current` | ❌ | 自动 | 记录当前使用的主题名 |
| `.plugin-backup/` | ❌ | 自动 | 更新前的旧版本文件，供回滚用 |

---

## 二、各文件详解

### 1. `tui.json`（位于 `~/.config/opencode/`）

```json
{
  "$schema": "https://opencode.ai/tui.json",
  "plugin": ["./plugins/custom-logo"]
}
```

- opencode 启动时读取，`plugin` 数组里每一项是**相对 `~/.config/opencode/` 的插件目录**
- 路径写错 = 插件不加载，首页恢复默认 logo
- 已有其它插件时只追加，不要覆盖原数组

### 2. `package.json`

```json
{
  "name": "custom-logo",
  "version": "1.0.4",
  "type": "module",
  "exports": { "./tui": "./tui.tsx" },
  "peerDependencies": {
    "@opencode-ai/plugin": "*",
    "@opentui/core": "*",
    "@opentui/solid": "*",
    "solid-js": "*"
  }
}
```

| 字段 | 作用 |
|---|---|
| `type: module` | 让 `.tsx` 以 ESM 方式加载 |
| `exports["./tui"]` | **最关键**：opencode 通过 `插件目录 → ./tui` 找到 `tui.tsx` |
| `peerDependencies` | 只是声明依赖来自宿主环境，不需要 `npm install` |

### 3. `common.tsx`

导出两个东西：

```ts
export const GLYPHS: Record<string, string[]>   // 每个字符 5 行 × 5 列
export function renderWord(word: string): string[]  // 单词 → 5 行字符串
```

- `GLYPHS` 收录 `A-Z`、`0-9`、空格
- `renderWord("MIKU")` 返回 5 个字符串，每行是 `█` 与空格拼成的图案
- 宽度公式：**6 × 字母数 − 1**
- 主题通过 `import { renderWord } from "./common"` 使用它

### 4. 主题文件（`furina.tsx` 等）

结构固定，分三段：

```tsx
/** @jsxImportSource @opentui/solid */          // ① 固定首行
import { renderWord } from "./common"           // ② 引入工具

const WORD = "FOCALORS"                         // ③ 参数区
const SUBTITLE = "Furina de Fontaine"
const MAIN = "#8FD4FF"
const SOFT = "#DCEFFF"
const LINE = "#4E7FA8"

function HomeLogo(_p) {                          // ④ 渲染函数
  return (
    <box flexDirection="column" alignItems="center">
      ...
    </box>
  )
}

export default HomeLogo                          // ⑤ 固定尾行
```

| 段 | 作用 |
|---|---|
| ① | 指定 JSX 由 opentui 渲染，缺失会报错 |
| ② | 方格字工具所在（插件目录内） |
| ③ | 新手唯一需要改的部分 |
| ④ | 纯函数组件，返回终端排版树（只有 `<box>` 与 `<text>`） |
| ⑤ | 插件靠这一行识别主题 |

### 5. `.current`

纯文本，一行内容，例如：

```
miku
```

- 切换主题时由 `tui.tsx` 写入
- 启动时读取，决定首次渲染哪套
- 不存在或内容无效时，回退到主题列表的第一个（按文件名排序）

### 6. `.plugin-backup/`

`logo.update`（或 `/logo` 菜单里的「检查插件更新」）覆盖文件前，把旧版复制到这里：

```
.plugin-backup/
├── tui.tsx
├── common.tsx
├── package.json
└── .version        # 记录备份时的版本号，如 1.0.0
```

`logo.rollback`（或 `/logo` 菜单里的「回滚插件版本」）会把这里的文件复制回插件目录。

---

## 三、`tui.tsx` 详解（核心）

### 3.1 文件结构地图

```
tui.tsx
├── ① 常量区
│   ├── PLUGIN_VERSION      当前插件版本（与仓库 manifest 对比）
│   ├── PLUGIN_MANIFEST     manifest 的 raw URL
│   ├── PLUGIN_BASE         由 manifest URL 推导出的文件基地址
│   ├── THEME_REPO          主题仓库 raw 基地址
│   ├── DIR / CURRENT / BACKUP   路径常量（DIR 由 resolveConfigDir 解析）
│   ├── SKIP                扫描时要跳过的文件名
│   └── REPO / UPDATE / ROLLBACK / UNINSTALL / INSTALL_ALL  菜单项内部标识
├── ② 主题加载
│   ├── importTheme(file)   动态 import 单个主题文件
│   └── scan()              扫描目录，返回 { 名字: 组件 }
├── ③ 响应式状态
│   ├── themes / setThemes  已加载主题表
│   ├── busy / status       进度条与提示文字
│   └── current / setCurrent 当前主题
├── ④ 工具函数
│   ├── readCurrent()       读 .current
│   ├── applyPreset(name)   切主题并写盘
│   ├── nextTheme()         顺序切下一套
│   └── bar(done, total)    生成进度条字符串
├── ⑤ HomeLogo              首页渲染组件
└── ⑥ tui(api)              插件主体
    ├── api.slots.register   挂 home_logo 插槽
    ├── flash()              显示临时提示
    ├── showMenu()           弹窗（三级回退）
    ├── downloadMany()/installSingle()  从仓库批量/单个安装
    ├── openUninstallMenu()  多选卸载菜单（勾选多项后确认）
    ├── uninstallMany(set)   批量删除主题
    ├── removeThemeFile()    删除主题文件（Windows 占用时退化为 *.disabled）
    ├── updatePlugin()       插件自我更新
    ├── rollbackPlugin()     回滚
    ├── openMenu()           主菜单
    └── api.keymap.registerLayer  注册命令与快捷键
```

### 3.2 常量区

```ts
const PLUGIN_VERSION = "1.0.4"
const PLUGIN_MANIFEST = "https://raw.githubusercontent.com/ArchoeraC/opencode-logo/main/plugin-manifest.json"
const PLUGIN_BASE = PLUGIN_MANIFEST.replace(/plugin-manifest\.json.*$/, "")
const THEME_REPO = "https://raw.githubusercontent.com/ArchoeraC/opencode-logo-themes/main"

function resolveConfigDir() {        // 与 opencode 本体一致
  if (process.env.OPENCODE_CONFIG_DIR) return process.env.OPENCODE_CONFIG_DIR
  if (process.env.XDG_CONFIG_HOME) return join(process.env.XDG_CONFIG_HOME, "opencode")
  return join(homedir(), ".config", "opencode")
}
const DIR = join(resolveConfigDir(), "plugins", "custom-logo")
const CURRENT = join(DIR, ".current")
const BACKUP = join(DIR, ".plugin-backup")
```

> 配置目录优先级：`OPENCODE_CONFIG_DIR` > `XDG_CONFIG_HOME/opencode` > `~/.config/opencode`，
> 三平台（Linux / macOS / Windows）通用，与 opencode 本体解析规则保持一致。

### 3.3 命令与菜单

| 命令 | 触发方式 | 作用 |
|---|---|---|
| `/logo`（`logo.pick`） | 斜杠 / 命令面板 | 主菜单：选择主题、从仓库安装、卸载主题、更新、回滚 |
| `logo.repo` | 命令面板 | 从仓库安装主题（单个或全部） |
| `logo.uninstall` | 命令面板 | 多选卸载主题 |
| `logo.update` | 命令面板 | 检查并更新插件 |
| `logo.rollback` | 命令面板 | 回滚插件版本 |
| `logo.next`（`ctrl+shift+l`） | 快捷键 | 切到下一套主题 |

卸载主题支持多选：菜单中勾选多项（`☑`/`☐`）后选「确认卸载」；为保证首页有内容，禁止把全部主题卸载，会自动保留至少一套。Windows 上若主题文件正被占用无法删除，会退化为重命名为 `*.tsx.disabled`（不再被加载，等同卸载）。
