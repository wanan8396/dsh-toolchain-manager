# DSH Toolchain Manager

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that adds a
**编译链依赖 / Toolchain** page to Settings, between **模型 (Models)** and **内置插件 (Plugins)**.

It answers the three questions that come up while building anything inside DSH:

1. where do downloaded tools, sources, build output and caches actually live,
2. which toolchains are installed and at what version,
3. which npm / pip packages are installed, and how do I add or remove one.

## How it works

Two lists and one grid:

- **已安装 / Installed** — every npm global package (both the DSH prefix and the OS default one,
  so tools installed before DSH are still listed) or pip package (user install or any venv), one
  per row, each with a **删除 / Delete** button. Nothing to type, nothing to expand.
- **一键安装 / One-tap install** — a grid of the common dependencies. Tap one and it installs;
  installed entries show **已装** instead of **＋**. The catalogs are
  `pnpm, typescript, tsx, eslint, prettier, nodemon, serve, vite, sass, cross-env` for npm and
  `requests, httpx, numpy, pandas, beautifulsoup4, lxml, pillow, rich, tqdm, python-dotenv`
  for pip. A collapsed **自定义…** field is there only for anything outside the grid.
- **依赖目录 / Dependency folders** — managed folders and their sizes, including `sdk`, `gradle-home`,
  and `android-arm64-bin` when present. Only `cache`, `downloads`, `build`, and `tmp` can be emptied;
  the other folders are protected.
- **工具链 / Toolchains** — JVM, Android, and general-purpose tools grouped by ecosystem. See
  Kotlin (`kotlinc`), Gradle, Maven, Java and `javac`, installed JDKs, Android platforms and Build Tools,
  NDK, `sdkmanager`, `adb`, `fastboot`, `aapt`, `aapt2`, `apksigner`, and `zipalign`.
  - The new inventory checks `PATH`, environment roots (e.g. `JAVA_HOME`, `KOTLIN_HOME`, `GRADLE_HOME`,
    and `ANDROID_HOME`), and common install locations including the app's dependency directories.
    It reports tools found off `PATH`, warns if the `java` and `javac` on `PATH` have different major
    versions, and compares the CPU header of ELF binaries to the host. Versions are shown when
    available from local metadata. This is inventory, not a build or runtime test.
  - **安装 / Install** on supported legacy rows runs `apt-get install -y --no-install-recommends` inside the
    DSH root (or `npm install -g` for pnpm): `make`, `gcc`, `git`, `cargo`, `rustc`, `golang-go`,
    `default-jdk-headless`, `python3`, `python3-pip`, `pnpm`.
  - **删除 / Delete** (two taps) uninstalls a toolchain this plugin installed: the install is
    recorded in `$DSH_HOME/toolchain-manager/installed.json` and removal runs the matching
    `apt-get remove -y <package>` (or `npm uninstall -g`). Toolchains that already lived in an npm
    global prefix or inside the dependency root are removable the same way.
  - OS-provided binaries are marked **系统自带 / System**; deleting them would break the running
    Harness, and `node`/`npm` themselves are never offered for install or removal.
- **最近一次操作** — the exact command, exit code, duration and truncated output.

## Install

```bash
git clone https://github.com/wanan8396/dsh-toolchain-manager.git
```

Then **Plugins → Add plugin → local directory** (or `plugin_manager` `install_bundle` with the
absolute path), and open **Settings → 编译链依赖**.

The plugin needs no build step, no dependencies, and no configuration.

## Host API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/plugins/toolchain-manager/overview` | root usage, toolchains, venvs, environment |
| `GET` | `/plugins/toolchain-manager/packages?kind=npm` | npm global packages |
| `GET` | `/plugins/toolchain-manager/packages?kind=pip[&venv=NAME]` | pip packages |
| `POST` | `/plugins/toolchain-manager/run` | allowlisted maintenance action |

`run` accepts only these actions:

`npm-install`, `npm-uninstall`, `npm-cache-clean`, `pip-install`, `pip-uninstall`,
`pip-cache-purge`, `venv-create`, `venv-remove`, `go-clean`, `ccache-clear`, `tmp-clean`,
`dir-clean` (only `cache`, `downloads`, `build`, `tmp` — emptied and recreated), `tool-install`
(apt or npm, by tool id), `tool-remove` (the npm-global or dependency-root toolchain by `id`).

Execution properties:

- Maintenance actions use `execFile` with allowlisted argv; command discovery uses a fixed
  `sh -c 'command -v ...'` probe with in-code tool names, not request input. The new inventory
  reads metadata and ELF headers without executing files found by scanning.
- Package names, versions and venv names are validated before they reach argv.
- The working directory is the dependency root. Routine maintenance times out after 180 s;
  tool installation allows 600 s, and read-only/version probes use shorter limits.
- Cross-site POSTs are rejected; output is truncated before it reaches the page.

## Compatibility

The 1.1 inventory was originally checked on DSH `0.2.2-rc.5` (Linux ARM64 in the Android app).
Version `1.1.0` also supports the DSH `0.3.0-rc.1` and `0.3.0-rc.2` plugin contracts:

- Host: `webServer.register({ kind: 'prefix', path, handler })`, disposed through `ctx.effect`.
- Browser: `window.__ModuleLoader__`, `slots` and `locale`, with deferred registrations for
  `settings.section` and `settings.section.icon` (matching id `toolchains`). The package requests
  `@deepseek-ai/dsh-client-ui-settings` through `dsh.client.inject`.
- Checked against pristine official RC1 and RC2 service bundles using a fixture React renderer
  and mocked processes/HTTP: section/icon registration, declaration disposal and re-declaration,
  read-only overview, and ledger ownership/tooltips. The relevant webserver, slots, renderer,
  settings-client and locale-client implementation files are byte-identical between those releases.
  No RC2-specific runtime patch was needed.

The remote `c244339c` fix remains intact: plugin-installed tools keep their
`$DSH_HOME/toolchain-manager/installed.json` ownership, matching removal metadata, and UI tooltip.
The added JVM/Android rows are inventory-only and do not replace that legacy management flow.

Run `node --test inventory.test.js` from the source checkout for the four inventory/overview
checks. Compatibility verification did not perform real installs, removals, cache cleanup,
full project builds, or a live-browser visual test.

## Limitations

- npm and pip package management requires them on `PATH`. Missing inventory-only tools are
  reported; the explicitly supported legacy rows still offer their existing install action.
- Package listings come from the tools' own JSON output; an untouched global prefix shows an empty
  list instead of an error.
- The one-tap grid is a fixed catalog: anything else goes through the collapsed custom field.
- Emptying `downloads` or `cache` cannot be undone; both need a second tap.

## License

[MIT](LICENSE)

---

## 中文说明

设置页里新增一页 **编译链依赖**（在「模型」和「内置插件」之间）：

- **已安装**：npm / pip 依赖逐行列出，每行末尾一个「删除」，点一下就卸载
- **一键安装**：常用依赖的按钮墙，点一下直接装，不用输入名字；已装的标「已装」
- **缓存与目录**：cache / downloads / build / tmp 各一行，带占用大小和「清空」（二次确认）
- **工具链**：按 JVM、Android、通用分组。Kotlin、Gradle、JDK、SDK / NDK 等会检查 `PATH` 和常见安装目录；查到版本时也会显示。点开有详情的工具可看实际路径或多个版本。
- **状态**：区分未检测到、在 `PATH`、未加入 `PATH`、架构不匹配等。新版增加的工具仅检测，不向系统安装工具或修改环境；不替代实际构建测试。
- **最近一次操作**：命令、退出码、耗时与输出

维护操作走 `execFile` 与参数白名单，依赖根目录为工作目录；普通操作 180 秒超时，工具安装最多 600 秒。
命令定位使用固定工具名的 `command -v` 探测；新增库存只读元数据与 ELF 头，不执行扫描到的文件。
已按 DSH `0.3.0-rc.1` / `0.3.0-rc.2` 原始服务实现通过只读/mock 兼容回归，保留远端工具链安装记账修复；未执行真实维护或完整构建、实机浏览器视觉验收。
安装：把仓库克隆到本机，在 **插件 → 添加插件** 选该目录，然后打开 **设置 → 编译链依赖**。
