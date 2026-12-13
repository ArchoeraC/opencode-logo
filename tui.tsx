/** @jsxImportSource @opentui/solid */
import { createSignal } from "solid-js"
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
  copyFileSync,
  existsSync,
  renameSync,
  unlinkSync,
} from "node:fs"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { TuiPlugin, TuiThemeCurrent } from "@opencode-ai/plugin/tui"

// ================== 版本与仓库 ==================
const PLUGIN_VERSION = "1.0.4"

const PLUGIN_MANIFEST =
  "https://raw.githubusercontent.com/ArchoeraC/opencode-logo/main/plugin-manifest.json"
const PLUGIN_BASE = PLUGIN_MANIFEST.replace(/plugin-manifest\.json.*$/, "")

const THEME_REPO =
  "https://raw.githubusercontent.com/ArchoeraC/opencode-logo-themes/main"

// ================== 路径 ==================
// 与 opencode 本体解析配置目录的规则保持一致，兼容各平台与环境变量覆盖：
//   1) OPENCODE_CONFIG_DIR（直接指定 opencode 配置目录）
//   2) XDG_CONFIG_HOME/opencode
//   3) ~/.config/opencode
function resolveConfigDir(): string {
  if (process.env.OPENCODE_CONFIG_DIR) return process.env.OPENCODE_CONFIG_DIR
  if (process.env.XDG_CONFIG_HOME) return join(process.env.XDG_CONFIG_HOME, "opencode")
  return join(homedir(), ".config", "opencode")
}

const DIR = join(resolveConfigDir(), "plugins", "custom-logo")
const CURRENT = join(DIR, ".current")
const BACKUP = join(DIR, ".plugin-backup")
const SKIP = new Set(["tui.tsx", "common.tsx"])

const REPO = "__repo__"
const UPDATE = "__update__"
const ROLLBACK = "__rollback__"
const INSTALL_ALL = "__all__"
const UNINSTALL = "__uninstall__"
const RECOVER = "__recover__"

type Theme = (p: { theme: TuiThemeCurrent }) => any

// ================== 主题加载 ==================
async function importTheme(file: string): Promise<Theme | null> {
  const url = pathToFileURL(join(DIR, file)).href
  for (const u of [`${url}?t=${Date.now()}`, url]) {
    try {
      const mod = await import(u)
      if (typeof mod.default === "function") return mod.default as Theme
    } catch (e) {
      console.error(`[custom-logo] 加载 ${file} 失败:`, e)
    }
  }
  return null
}

async function scan(): Promise<Record<string, Theme>> {
  const out: Record<string, Theme> = {}
  let files: string[] = []
  try {
    files = readdirSync(DIR).filter((f) => f.endsWith(".tsx") && !SKIP.has(f))
  } catch (e) {
    console.error("[custom-logo] 读取目录失败:", DIR, e)
    return out
  }
  for (const f of files.sort()) {
    const t = await importTheme(f)
    if (t) out[f.replace(/\.tsx$/, "")] = t
  }
  return out
}

const [themes, setThemes] = createSignal<Record<string, Theme>>(await scan())
const [busy, setBusy] = createSignal(false)
const [status, setStatus] = createSignal("")

const names = () => Object.keys(themes()).sort()

function readCurrent(): string {
  try {
    const v = readFileSync(CURRENT, "utf8").trim()
    if (v in themes()) return v
  } catch {}
  return names()[0] ?? "furina"
}

const [current, setCurrent] = createSignal<string>(readCurrent())

function applyPreset(next: string) {
  if (!(next in themes())) return
  setCurrent(next)
  try {
    writeFileSync(CURRENT, next)
  } catch {}
}

function nextTheme() {
  const list = names()
  if (!list.length) return
  applyPreset(list[(list.indexOf(current()) + 1) % list.length])
}

function bar(done: number, total: number, width = 18) {
  if (total <= 0) return ""
  const filled = Math.round((done / total) * width)
  return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled))
}

// ================== 首页渲染 ==================
function HomeLogo(props: { theme: TuiThemeCurrent }) {
  return (
    <box flexDirection="column" alignItems="center">
      {() => {
        const C = themes()[current()] ?? themes()[names()[0]]
        return C ? C(props) : null
      }}
      {busy() || status() ? <text> </text> : null}
      {busy() ? <text fg="#8FD4FF">{status()}</text> : null}
      {!busy() && status() ? <text fg="#7FD6A0">{status()}</text> : null}
    </box>
  )
}

// ================== 插件主体 ==================
const tui: TuiPlugin = async (api: any) => {
  api.slots.register({
    mode: "replace",
    slots: { home_logo: (ctx: any) => <HomeLogo theme={ctx.theme.current} /> },
  })

  const ui = api.ui

  function flash(text: string, ms = 10000) {
    setStatus(text)
    setTimeout(() => {
      if (!busy()) setStatus("")
    }, ms)
  }

  function showMenu(
    title: string,
    options: { title: string; value: string; description?: string }[],
    onPick: (v: string) => void,
  ): boolean {
    if (ui?.dialog?.select) {
      ;(async () => {
        try {
          const r = await ui.dialog.select({ title, current: current(), options })
          const v = typeof r === "string" ? r : r?.value
          if (v) onPick(v)
        } catch (e) {
          console.error("[custom-logo] dialog.select 失败:", e)
        }
      })()
      return true
    }
    if (ui?.dialog?.replace && ui.DialogSelect) {
      try {
        ui.dialog.replace(() =>
          ui.DialogSelect({
            title,
            options,
            onSelect: (o: any) => {
              const v = typeof o === "string" ? o : o?.value
              ui.dialog.clear?.()
              if (v) onPick(v)
            },
          }),
        )
        return true
      } catch (e) {
        console.error("[custom-logo] DialogSelect 失败:", e)
      }
    }
    return false
  }

  // ---------------- 主题仓库 ----------------
  async function fetchIndex(): Promise<any[]> {
    const res = await fetch(`${THEME_REPO}/index.json?t=${Date.now()}`)
    if (!res.ok) throw new Error(`index.json 返回 ${res.status}`)
    const index: any = await res.json()
    const remote: any[] = index.themes ?? []
    if (!remote.length) throw new Error("仓库里没有主题")
    return remote
  }

  async function downloadOne(item: any, label?: string): Promise<string> {
    const fr = await fetch(`${THEME_REPO}/${item.file}?t=${Date.now()}`)
    if (!fr.ok) throw new Error(`HTTP ${fr.status}`)
    const text = await fr.text()
    if (item.sha256) {
      const got = createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")
      if (got !== item.sha256) throw new Error("sha256 不匹配")
    }
    writeFileSync(join(DIR, `${item.name}.tsx`), text)
    const t = await importTheme(`${item.name}.tsx`)
    if (!t) throw new Error("无法加载")
    setThemes({ ...themes(), [item.name]: t })
    if (label) setStatus(label)
    return item.name
  }

  async function downloadMany(remote: any[]) {
    if (busy()) return
    setBusy(true)
    setStatus("连接主题仓库…")
    try {
      const local = new Set(names())
      const added: string[] = []
      const failed: string[] = []
      const total = remote.length

      for (let i = 0; i < total; i++) {
        const item = remote[i]
        setStatus(`同步主题 ${i + 1}/${total}  ${item.name}  ${bar(i, total)}`)
        if (local.has(item.name)) continue
        try {
          await downloadOne(item)
          added.push(item.name)
        } catch (e: any) {
          console.error(`[custom-logo] 下载 ${item.name} 失败:`, e)
          failed.push(item.name)
        }
      }

      setBusy(false)
      if (!added.length && !failed.length) flash(`✅ 已是最新，共 ${names().length} 套`)
      else if (!failed.length) flash(`✅ 新装 ${added.join(", ")}`)
      else flash(`⚠ 成功 ${added.length} 套，失败: ${failed.join(", ")}`)
    } catch (e: any) {
      setBusy(false)
      console.error("[custom-logo] 同步失败:", e)
      flash(`❌ 同步失败: ${e?.message ?? e}`)
    }
  }

  async function installSingle(remote: any[], name: string) {
    const item = remote.find((t) => t.name === name)
    if (!item) return
    setBusy(true)
    setStatus(`下载 ${name}…`)
    try {
      await downloadOne(item)
      setBusy(false)
      applyPreset(name)
      flash(`✅ 已安装并切换到 ${name}`)
    } catch (e: any) {
      setBusy(false)
      console.error(`[custom-logo] 安装 ${name} 失败:`, e)
      flash(`❌ 安装 ${name} 失败: ${e?.message ?? e}`)
    }
  }

  /** 打开「选择要安装的主题」二级菜单 */
  async function openRepoMenu() {
    if (busy()) return
    setStatus("读取主题仓库…")
    let remote: any[] = []
    try {
      remote = await fetchIndex()
    } catch (e: any) {
      setStatus("")
      flash(`❌ 读取仓库失败: ${e?.message ?? e}`)
      return
    }
    setStatus("")

    const local = new Set(names())
    const missing = remote.filter((t) => !local.has(t.name))

    const options: { title: string; value: string; description?: string }[] = [
      {
        title: `⬇ 全部安装${missing.length ? `（${missing.length} 个未安装）` : "（已全部安装）"}`,
        value: INSTALL_ALL,
      },
      ...remote.map((t) => ({
        title: local.has(t.name) ? `${t.name}（已安装，覆盖更新）` : t.name,
        value: t.name,
        description: [t.title, t.subtitle].filter(Boolean).join(" · "),
      })),
    ]

    const ok = showMenu("从仓库安装主题", options, (v) => {
      if (v === INSTALL_ALL) downloadMany(remote)
      else installSingle(remote, v)
    })

    // 弹窗不可用时的兜底：直接全部安装
    if (!ok) {
      console.error("[custom-logo] 无弹窗 API，回退为全部安装")
      downloadMany(remote)
    }
  }

  // ---------------- 卸载主题（支持多选） ----------------
  /**
   * 删除主题文件。
   * Windows 上正被加载的文件无法 unlink（EBUSY/EPERM），
   * 此时退化为重命名为 *.tsx.disabled —— 后缀不再是 .tsx，scan() 会忽略它。
   */
  function removeThemeFile(name: string) {
    const file = join(DIR, `${name}.tsx`)
    if (!existsSync(file)) return
    try {
      unlinkSync(file)
      return
    } catch (e: any) {
      if (process.platform !== "win32") throw e
      const disabled = `${file}.disabled`
      if (existsSync(disabled)) unlinkSync(disabled)
      renameSync(file, disabled)
    }
  }

  function uninstallMany(selected: Set<string>) {
    if (!selected.size) return
    // 至少保留一套
    const remain = names().filter((n) => !selected.has(n))
    if (!remain.length) {
      flash("⚠ 至少要保留一套主题，无法全部卸载")
      return
    }
    try {
      const removed: string[] = []
      const failed: string[] = []
      for (const name of selected) {
        try {
          removeThemeFile(name)
          removed.push(name)
        } catch (e: any) {
          console.error(`[custom-logo] 卸载 ${name} 失败:`, e)
          failed.push(name)
        }
      }
      const rest = { ...themes() }
      for (const n of removed) delete rest[n]
      setThemes(rest)
      if (removed.includes(current()) && remain.length) applyPreset(remain[0])
      if (failed.length) flash(`🗑 已卸载 ${removed.length} 套，失败: ${failed.join(", ")}`)
      else flash(`🗑 已卸载 ${removed.length} 套：${removed.join(", ")}`)
    } catch (e: any) {
      console.error("[custom-logo] 批量卸载失败:", e)
      flash(`❌ 卸载失败: ${e?.message ?? e}`)
    }
  }

  /** 打开「选择要卸载的主题」多选菜单：勾选多项后确认 */
  function openUninstallMenu() {
    setStatus("")
    const selected = new Set<string>()

    const confirm = "__confirm__"
    const reopen = () => {
      const list = names()
      if (list.length <= 1) {
        flash("⚠ 至少要保留一套主题，无法卸载")
        return
      }
      // 过滤掉已被卸载的名字
      for (const n of [...selected]) if (!list.includes(n)) selected.delete(n)

      const leaving = list.length - selected.size
      const options: { title: string; value: string; description?: string }[] = [
        {
          title: `✅ 确认卸载（已选 ${selected.size} 项）`,
          value: confirm,
          description: leaving <= 0 ? "至少保留一套，请先取消部分选择" : undefined,
        },
        ...list.map((n) => ({
          title: `${selected.has(n) ? "☑" : "☐"} ${n}${n === current() ? "（当前）" : ""}`,
          value: n,
          description: n === current() ? "卸载后将自动切到其它主题" : undefined,
        })),
      ]

      const ok = showMenu("选择要卸载的主题（可多选）", options, (v) => {
        if (v === confirm) {
          if (!selected.size) {
            flash("⚠ 还没有选择任何主题")
            reopen()
            return
          }
          uninstallMany(selected)
          return
        }
        if (selected.has(v)) selected.delete(v)
        else selected.add(v)
        reopen()
      })

      if (!ok) {
        console.error("[custom-logo] 无弹窗 API，无法卸载主题")
        flash("❌ 当前版本没有可用的弹窗 API")
      }
    }

    reopen()
  }

  // ---------------- 插件更新 ----------------
  async function updatePlugin() {
    if (busy()) return
    setBusy(true)
    setStatus("检查插件更新…")
    try {
      const res = await fetch(`${PLUGIN_MANIFEST}?t=${Date.now()}`)
      if (!res.ok) throw new Error(`manifest 返回 ${res.status}`)
      const mf: any = await res.json()

      const remoteVer = String(mf.version ?? "").trim()
      if (!remoteVer) throw new Error("manifest 缺少 version 字段")

      if (remoteVer === PLUGIN_VERSION) {
        setBusy(false)
        flash(`✅ 插件已是最新 v${PLUGIN_VERSION}`)
        return
      }

      const base = String(mf.base ?? PLUGIN_BASE).replace(/\/*$/, "/")
      const files: string[] = Array.isArray(mf.files)
        ? mf.files
        : ["tui.tsx", "common.tsx", "package.json"]
      if (!files.includes("tui.tsx")) throw new Error("manifest 必须包含 tui.tsx")

      const payload: { name: string; text: string }[] = []
      for (let i = 0; i < files.length; i++) {
        const name = files[i]
        setStatus(`下载插件 ${i + 1}/${files.length}  ${name}  ${bar(i, files.length)}`)
        const fr = await fetch(`${base}${name}?t=${Date.now()}`)
        if (!fr.ok) throw new Error(`${name} 返回 ${fr.status}`)
        const text = await fr.text()
        if (!text.trim()) throw new Error(`${name} 内容为空`)
        if (name === "tui.tsx" && !text.includes("export default")) {
          throw new Error("tui.tsx 内容异常（缺少 export default）")
        }
        payload.push({ name, text })
      }

      if (!existsSync(BACKUP)) mkdirSync(BACKUP, { recursive: true })
      for (const { name } of payload) {
        const src = join(DIR, name)
        if (existsSync(src)) copyFileSync(src, join(BACKUP, name))
      }
      writeFileSync(join(BACKUP, ".version"), PLUGIN_VERSION)

      for (const { name, text } of payload) {
        const dst = join(DIR, name)
        const tmp = `${dst}.new`
        writeFileSync(tmp, text)
        renameSync(tmp, dst)
      }

      setBusy(false)
      flash(`✅ 插件已更新 v${PLUGIN_VERSION} → v${remoteVer}，请重启 opencode`, 15000)
    } catch (e: any) {
      setBusy(false)
      console.error("[custom-logo] 插件更新失败:", e)
      flash(`❌ 更新失败: ${e?.message ?? e}`)
    }
  }

  // ---------------- 回滚 ----------------
  async function rollbackPlugin() {
    if (busy()) return
    try {
      if (!existsSync(BACKUP)) throw new Error("没有备份")
      const ver = existsSync(join(BACKUP, ".version"))
        ? readFileSync(join(BACKUP, ".version"), "utf8").trim()
        : "unknown"
      const files = ["tui.tsx", "common.tsx", "package.json"].filter((n) =>
        existsSync(join(BACKUP, n)),
      )
      if (!files.length) throw new Error("备份目录为空")
      for (const n of files) copyFileSync(join(BACKUP, n), join(DIR, n))
      flash(`↩ 已回滚到 v${ver}，请重启 opencode`, 15000)
    } catch (e: any) {
      console.error("[custom-logo] 回滚失败:", e)
      flash(`❌ 回滚失败: ${e?.message ?? e}`)
    }
  }

  // ---------------- 主菜单 ----------------
  function openMenu() {
    setStatus("")
    const options: { title: string; value: string; description?: string }[] = [
      ...names().map((n) => ({
        title: n === current() ? `${n}（当前）` : n,
        value: n,
      })),
      { title: "⟳ 从仓库安装主题…", value: REPO },
      { title: "🗑 卸载主题（可多选）…", value: UNINSTALL },
      { title: "⤴ 检查插件更新", value: UPDATE, description: `当前 v${PLUGIN_VERSION}` },
      { title: "↩ 回滚插件版本", value: ROLLBACK },
    ]

    const ok = showMenu("选择主题", options, (v) => {
      if (v === REPO) openRepoMenu()
      else if (v === UNINSTALL) openUninstallMenu()
      else if (v === UPDATE) updatePlugin()
      else if (v === ROLLBACK) rollbackPlugin()
      else applyPreset(v)
    })

    if (!ok) {
      console.error("[custom-logo] 当前版本没有可用的弹窗 API")
    }
  }

  const km = api.keymap
  if (km?.registerLayer) {
    try {
      km.registerLayer({
        commands: [
          {
            name: "logo.pick",
            title: "Logo → 选择主题",
            category: "Plugin",
            namespace: "palette",
            slashName: "logo",
            run: openMenu,
          },
          { name: "logo.repo", title: "Logo → 从仓库安装", category: "Plugin", namespace: "palette", run: openRepoMenu },
          { name: "logo.uninstall", title: "Logo → 卸载主题", category: "Plugin", namespace: "palette", run: openUninstallMenu },
          { name: "logo.update", title: "Logo → 更新插件", category: "Plugin", namespace: "palette", run: updatePlugin },
          { name: "logo.rollback", title: "Logo → 回滚插件", category: "Plugin", namespace: "palette", run: rollbackPlugin },
          { name: "logo.next", title: "Logo → 下一套", category: "Plugin", namespace: "palette", run: nextTheme },
        ],
        bindings: [{ key: "ctrl+shift+l", cmd: "logo.next", desc: "Next home logo" }],
      })
    } catch (e) {
      console.error("[custom-logo] keymap 注册失败:", e)
    }
  }
}

export default { id: "custom-logo", tui }
