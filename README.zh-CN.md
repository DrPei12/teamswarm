# TeamSwarm

**在本地组织多个 AI 代理，持续协作并交付成果。**

TeamSwarm 面向需要跨成员、会话和多轮修改推进代码与文本项目的 AI builders。通过 Host 讨论目标，让成员在各自独立的 Harness 中执行，并把当前决定、任务与成果保存在同一个工作空间。

[English](README.md) · [安装](#install) · [第一个项目](#first-project) · [Harness 与模型](#harnesses-and-models) · [工作与成果](#work-and-results) · [数据与恢复](#data-and-recovery) · [从源码运行](#run-from-source) · [故障排查](#troubleshooting)

[![观看 TeamSwarm 宣传片 — 36 秒，4K / 120 fps](.github/media/teamswarm-film-cover-zh.jpg)](https://github.com/DrPei12/teamswarm/releases/download/v0.6.0/TeamSwarm-launch-film-4K120-ZH.mp4)

[▶ 观看宣传片](https://github.com/DrPei12/teamswarm/releases/download/v0.6.0/TeamSwarm-launch-film-4K120-ZH.mp4) · 36 秒 · 4K / 120 fps · [English version](README.md)

- **从同一个入口选择 Host 模型。** 在对话输入区或设置中选择已连接的模型。主对话与后台协同使用独立会话，按需交换事实和证据。
- **保持项目决定一致。** 维护带来源的当前项目定义。明确决定采用讨论分支后，将内容融入主线，并在历史中查看文档变化。
- **接续同一项工作。** 在原工作线程修改成果，跨会话保留要求、文件归属与历史版本。
- **组织独立代理。** 使用 Codex、Claude Code、Grok、Pi、DeepSeek Harness、OpenCode 或 Antigravity。成员相互交流，重复责任复用已有工作，等待中的成员在新信息到达后继续。
- **查看实际交付。** 打开和下载保存的文件版本，区分进展与完成成果，查看提交所关联的自检或独立审查。
- **通过两张画布了解项目。** 协作画布显示成员与实际通信；历史画布连接讨论、决定、工作、文档变化及交付。

TeamSwarm 面向本地单用户场景。Harness 使用你配置的账号或 API 连接，模型用量由提供方计费。原生工具以当前操作系统账号和你授予的权限运行。

<a id="install"></a>
## 安装

当前源码版本为 **TeamSwarm 0.7.5**。在 [GitHub Releases](https://github.com/DrPei12/teamswarm/releases) 选择已经发布的桌面安装包。源码标签和可下载的安装包可能属于不同版本，构建指定版本请参阅[从源码运行](#run-from-source)。

桌面包包含 Electron、Node.js、npm 和 Codex，其他 Harness 可按需安装。Windows x64 使用 EXE，Apple Silicon 使用 DMG 或 ZIP。Linux x64 可从源码构建 AppImage 或 DEB。下载后，请对照同一版本中的 `SHA256SUMS.txt` 核验文件。

**Windows：** 安装器未签名，系统会显示未知发布者。详见[代码签名策略](#code-signing-policy)。

```powershell
Get-FileHash .\TeamSwarm-*-Windows-x64.exe -Algorithm SHA256
```

运行安装器，从开始菜单打开 **TeamSwarm**。默认按用户安装。升级时先关闭应用、[备份服务数据](#data-and-recovery)，然后在同一系统账号和安装目录运行新版安装器。更新通过手动安装完成，卸载保留服务数据和项目文件。

**macOS：** 打开 DMG，将 **TeamSwarm.app** 复制到“应用程序”；使用 ZIP 时，解压后将 App 复制到同一目录。按下载格式运行对应的校验命令：

```sh
shasum -a 256 TeamSwarm-*-macOS-arm64.dmg
shasum -a 256 TeamSwarm-*-macOS-arm64.zip
```

本次 macOS 发布版未使用 Developer ID 签名，也未经过 Apple 公证。如果 macOS 阻止首次打开，可参阅 [Apple 针对单个 App 的批准操作说明](https://support.apple.com/zh-cn/102445)。

<a id="first-project"></a>
## 第一个项目

使用合成数据的[任务报告示例](https://github.com/DrPei12/teamswarm/tree/main/examples/task-report)，完成任务、检查输出，再继续同一项工作。

1. 将示例中的 `tasks.json`、`verify.mjs` 和 `verify-followup.mjs` 复制到项目目录。
2. 打开 TeamSwarm，选择“新对话”，再通过输入框上方的“选择项目”选定目录；当前对话会成为该团队的 Host。未绑定目录的对话保持独立。
3. 连接已有的受支持账号，或配置 [API 连接](#harnesses-and-models)。选择 Host 模型，并为下面的示例确认一个可用的 Worker 资源。
4. 向 Host 发送以下任务：

此示例的命令检查需要可用的 Codex 资源。其他 Harness 可以创建和修改文件，由 Codex 成员运行检查。

```text
仅使用 Node.js 标准库创建 report.mjs。
用法：node report.mjs <json-file>。
输入必须是数组，每条记录包含唯一且非空的字符串 id、
非空的字符串 title，以及 open、done、blocked 三者之一的 status。
完整验证每条记录，拒绝非法 JSON、非法记录、重复 ID 和缺少或多余的命令行参数。
成功时仅向 stdout 输出一个 JSON 值，包含 total 和 byStatus，
始终包含三种状态的计数，包括零。空数组返回全部为零的计数。
失败时以非零退出码结束，向 stderr 输出有用的错误，stdout 保持为空。
保持 tasks.json 和两个验证脚本不变。
创建 summary.md，说明用法、所给数据的结果和验证命令。
由 Codex 成员运行 node verify.mjs，处理失败，交付 report.mjs 和 summary.md。
```

打开交付文件和检查结果。所给数据的预期输出为：

```json
{"total":6,"byStatus":{"open":3,"done":2,"blocked":1}}
```

可在项目目录运行 `node verify.mjs`，检查真实进程输出、退出状态和非法输入处理。

在已交付工作上选择“继续修改”，或让 Host 接续该线程：

```text
继续修改同一个 report.mjs，支持：
node report.mjs <json-file> --status open|done|blocked
保留原有不带筛选参数的行为。先完整验证输入，再筛选，
包括不匹配筛选条件的记录。仅统计匹配记录，其他状态的计数保持为零。
未知、缺少或重复参数应以非零退出码失败，stdout 保持为空。
更新 summary.md，保持所给数据和检查脚本不变。
运行 node verify.mjs 和 node verify-followup.mjs。
交付 report.mjs 和 summary.md 的更新版本。
```

打开“成果与想法”，展开文件并选择历史版本和当前版本。关闭并重新打开 TeamSwarm，回到原团队，对该工作提出只读问题。兼容的 Harness 可以恢复原生会话；需要新会话时，从保存的项目事实接续。

“协作”中的“已删除成员”保留成员的历史对话和工作。删除成员后无法再向其发送消息。消息因执行配置冲突而失败时，修正配置后可在原消息上重试；重试保留原消息和工作身份。

## 仅由 Host 处理项目

在新对话中选择项目目录，通过 **Continue with ChatGPT** 或受支持的 API 连接选择直连模型，再点击项目名旁的 **仅 Host**。这个选择随对话保存。Host 在当前项目内直接工作，无需添加 Worker。

- **只读** 适合查找实现、追踪调用和解释错误。点击回复下方的文件名可以在编辑器中打开源码，有行号的引用会定位到相应行。
- **逐项确认** 允许 Host 提出文件改动和检查命令。查看差异或命令参数后决定是否允许本次操作。Windows 上的命令需要兼容的本机 Codex 沙箱，运行时项目只读、临时目录可写、网络关闭。
- **调整任务** 会停止旧回合并撤销待处理的确认。已保存的文件留在项目中，Host 依据补充要求继续。检查失败后可从原消息重试，在工作过程中展开先前的尝试。

## 对话上下文

将鼠标移到已发送消息上，或用键盘聚焦消息，可分支、回退、编辑或复制。编辑后点「发送」，会留在原对话并重新回答；「回退」把选中的消息放回输入框，不自动发送。聊天菜单可查看对话旧版本；项目文件和已完成工作保持不变。

用 `/btw 问题` 或侧边聊天按钮打开右侧栏，点「+」新建标签。隐藏侧栏会在本机保留标签和草稿；关闭单个标签会移除该标签并释放编号。各问题基于当前对话独立回答，问答不进入主历史。侧边聊天需要 API 连接或通过 TeamSwarm 连接的 ChatGPT 模型，不读取文件、执行命令或调用工具。

点击左侧栏底部的「TeamSwarm」，展开设置、语言、团队配置、更新日志和帮助。设置内可用分组导航或搜索找到外观、模型、设备资源和发送快捷键等选项。

「设置 → 常规 → 上下文窗口」提供自动、128K、256K、512K 和 1M。选择从本工作空间 Host 与成员的下一轮生效。运行时按模型和 Harness 允许的容量限制预设，给上下文整理预留空间。圆环显示预留后的可用预算，以及最近一次模型请求的用量。上轮和下轮的窗口不同时，分别标明。

## 设备资源与任务排队

运行时采集可用内存、Windows 提交空间、CPU 负载和进程占用。Host 可以查看内存与进程数据。调度器依据 CPU 采样和正在启动的任务判断何时派发更多原生工作。CPU 容量恢复后，排队任务可以继续执行。队列变化记录在运行事件中，实际执行错误显示在任务状态里。

在「高级设置 → 设备资源」中，可保持自动，也可手动选择轻量、标准或工作站档位。自动档位按物理内存选择；实时 CPU 和内存情况用于任务派发与空闲进程复用。内存紧张时优先回收空闲执行器，必要时将新任务排队；正在执行的任务与托管预览保留各自的运行周期。

Windows 通过 Job Object 管理服务所属的执行器及子进程。macOS 安装包内置进程监督器，可核对已离开原进程组的所属后代；Linux 使用进程组。尚未确认退出的进程保留待核对状态。

<a id="harnesses-and-models"></a>
## Harness 与模型

在对话输入区或高级设置的「Host 模型」中，先选提供商，再选模型。也可直接搜索模型。在全局「模型与连接」中取消勾选「启用」并保存后，该连接的模型会从选择列表移除。受支持的 API 连接与 ChatGPT 直连授权在本地服务进程内运行 Host，无需启动单独的 CLI 进程；需要 CLI 登录的模型沿用对应的官方 Harness。后台协同使用独立会话，向主对话提供相关事实和证据，而不是整段后台记录。可为只读探针选用另一个模型，探针返回结论与文件引用。

Worker 仍分别选择 Harness 和模型。Harness 负责工具与执行循环；执行资源将它与模型连接、权限和受支持的推理设置组合起来。

| Harness | 安装方式 | 原生会话接续 |
|---|---|---|
| Codex | 桌面包内置，也支持已安装 CLI | 配置与上下文兼容时支持 |
| Claude Code | 本机单独安装 | 支持 |
| Grok | 本机单独安装 | 支持 |
| Pi | 本机单独安装 | 支持 |
| DeepSeek Harness | 本机单独安装 | 新原生会话读取保存的 TeamSwarm 工作 |
| OpenCode | 本机单独安装 | 支持 |
| Antigravity | 安装 Google 官方 Antigravity CLI（agy） | ACP 会话接续 |

通过 npm 管理的集成版本固定在 [config/harnesses.json](config/harnesses.json)。Harness 负责自己的工具、权限与会话。Codex、Claude Code、Grok、Pi、DeepSeek Harness 和 OpenCode 可以使用共享的模型连接；跨协议组合由本机服务转换 Responses、Chat Completions 和 Anthropic Messages。

Antigravity 使用 Google 官方 CLI 的本机登录。安装 CLI 后，在团队能力中启用 Antigravity，并添加 Antigravity 订阅连接。模型与推理强度由原生目录提供，首次使用可在账号区域发起 Google 登录。实际调用需要账号及所在地区满足 Google 的服务条件。接入使用官方 ACP 的会话、工具和权限流程。[Antigravity CLI 安装与 ACP](https://antigravity.google/docs/cli/acp/)

在团队能力中分别启用 Harness 和添加模型连接。选择 **ChatGPT → Continue with ChatGPT**，在官方页面授权后加载账号模型目录，再选择提供给 Host 分配的模型。ChatGPT 连接也可用于 Claude Code；Claude Code 自己执行命令、处理工具结果和继续会话。**ChatGPT (Codex)** 使用 Codex 原生账号授权。

ChatGPT 连接采用 [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) 的独立账号授权，使用账号目录中的模型和已授权的套餐额度。Windows 使用系统加密存储可续期凭据；刷新、退出和重新登录按账号串行处理。取消未完成的登录后可重新发起。退出会停止本机使用并请求远端撤销；远端未完成时界面提供处理入口。

配置 API 时：

1. 安装任务需要的 Harness。
2. 填写官方 API 地址和账号可用的模型。
3. 选择提供方支持的协议，例如 Responses、Chat Completions 或 Anthropic Messages。
4. 通过桌面凭据存储保存 Key，或填写环境变量引用。
5. 检查可用状态，并运行包含实际工具调用的小任务。

例如，DeepSeek 连接使用 `https://api.deepseek.com` 和 Chat Completions 协议，可由 Pi 原生使用，也可通过协议转换交给 Claude Code。模型以提供方当前账号目录为准。

协议转换支持文本、嵌入式图片、函数工具、工具结果、流式输出与 JSON Schema 输出。每次执行使用独立路由和临时凭据，结束即撤销；一个服务共用一个回环监听器。按设备档位最多同时处理 20、32 或 64 个模型请求，每条执行路由最多 8 个，超限返回繁忙状态。输入上限 8 MiB、响应上限 16 MiB；原生会话的模型元数据达到 16 MiB 时要求新建会话，保留已有记录。不支持的请求会返回具体错误。

使用环境变量时，在启动服务前设置 `DEEPSEEK_API_KEY` 等变量，资源中只填写变量名。`TEAM_CREDENTIAL_FILES` 接受一个 JSON 映射，将环境变量名关联到包含单行密钥的绝对文件路径。

“执行资源与分配”中的任务资源优先于成员默认。每次执行保存实际配置，编辑影响后续工作。资源导入导出携带配置与密钥引用，目标设备需要单独配置对应凭据。

“文件访问”管理只读或项目读写范围；“执行权限”管理原生工具的批准方式。Codex 与 Claude Code 提供“请求批准”“自动判断”“完全访问”。配置按 Harness 的原生权限结构保存；待批准操作显示在 Host 和对应成员会话中，可允许一次或拒绝。只读任务继续使用其原有边界，已有资源保留原权限，其他 Harness 沿用各自现有的权限策略。

Pi 和 OpenCode 支持“最大输出 token 数”（`maxOutputTokens`，默认 8192）和“上下文 token 数”（`contextWindowTokens`，默认 131072）。采用协议转换的 API 连接也支持输出限制。ChatGPT 套餐连接采用服务自身的输出限制，自定义输出上限会被拒绝；上下文容量覆盖仍限 Pi 和 OpenCode。输入、推理和输出共享上下文容量，输出限制包含推理 tokens。达到长度限制的失败保留供恢复处理。

Pi 的 Chat Completions 支持提供方允许的 `minimal`、`low`、`medium`、`high`、`xhigh` 或 `max` 推理强度。经转换的 Responses 或 Chat Completions 连接按模型支持的取值设置推理强度，独立于 Harness；留空使用提供方默认。Pi 从任务工作区读取适用的项目指令。

<a id="work-and-results"></a>
## 工作与成果

向 Host 说明目标、相关文件和完成条件。成员负责明确的文件或目录范围，范围互不重叠的有界任务可以并行；文件工具写入前核对当前哈希。修改成果时接续原线程，保留要求、文件范围和尚未发布的候选内容。

Host 和成员先获得项目概况、当前分工与可检索的资料索引，再按任务读取定义、决定和原始消息。派工携带相关资料及其依赖，长文档和来源列表按版本分页读取。项目笔记保留原始来源，相关定义、任务或文件变化后提示重新核对。

上下文取材结合模型配置或实际回报的容量、最近一次原生调用用量和任务关联程度，为回复与工具结果留出空间，保留 Harness 的原生压缩能力，并在需要时从保存的项目资料重建会话。未知容量与用量采用明确标记的估算。

团队执行设置的「会话模式」控制符合条件的原生会话保留多久：「标准模式」更久地保留当前会话，「高效模式」更早换代。成员可以继承团队设置或单独覆盖。上下文用量或已核验的压缩达到换代阈值时，TeamSwarm 在安全边界启动新原生会话，带入工作状态、已有的交接备忘和版本仍匹配的文件片段。原工作线程、工作目录和历史消息保留。

向成员提问前选择具体工作线程。只读追问查看已有工作，“继续修改”创建保留原验证要求的后续执行。修改相同文件前，先暂停或停止冲突工作，等待实际状态收束。

小范围可逆修改可以由生产者自检。需要独立接受时，明确另一个审查者及其针对提交版本执行的检查。文件审查可以直接比较提交内容；命令检查需选用兼容的资源。Codex 支持原生检查；在 Windows 上，受支持的 Pi、Claude Code 和 OpenCode 配置也可在隔离候选中执行检查。审查指令变化后，审查者先读取新要求，再重新运行所需命令后验收。

每条验收条件记录所需的语义检查或命令执行证据。执行要求随工作接续和资源切换保留；每条执行条件必须引用当前审查轮次中针对提交版本和当前指令的成功命令事件。未分类条件由 Host 根据原要求确定证据类型后再完成验证，已有验收记录保留为历史。

采用讨论分支时，在该分支向 Host 明确决定和范围。Host 比较来源分支、分支起点与当前主线，更新选定的项目文档。在历史采纳节点中查看决定、来源、想法和文档差异；需要落实到代码时，另行提出实施要求。

进展消息与完成交付分别显示。在「独立验收」中可选择某次提交，查看文件及对应证据。评审要求返修时，可沿原工作继续而不改变验收条件。部分发布与新的本地编辑发生冲突时，先核对记录版本，再选择继续发布或「保留当前文件」。保留当前文件会结束该次中断的发布，不会把旧候选登记为已发布。保存的成果版本可以下载。恢复文件版本会形成新的当前版本，操作前先解决活动写入、未提交本地修改或当前版本已变化等冲突。从历史创建工作区分支需要已保存的文件快照。

右侧文件栏可以浏览项目文件、打开多个标签，预览 Markdown、图片、PDF、Word、Excel 和 PowerPoint，并编辑代码、文本及现代 Office 文件中的文本或单元格。预览支持适应宽度和缩放；未保存内容保留为本机草稿，保存前核对原文件版本。成员正在写入同一工作区时，先完成或停止该工作再保存。

历史中的手动记录点支持右键删除；原始历史和已有分支仍可追溯。成员会话仍可单独选择 Harness、模型和推理强度，新选择用于后续执行。

可在成员卡片的右键菜单或对话窗口顶部删除空闲成员，也可让 Host 使用 `team_remove_member` 工具删除。已有对话、工作和成果保留在历史中；删除前须完成待处理的任务、验收、协作和消息。已删除成员不再接收新任务或消息。

<a id="data-and-recovery"></a>
## 数据与恢复

团队、对话、工作、成果版本和项目历史保存在本机，项目文件留在你选择的目录。

成员等待消息时保存接续位置并结束当前回合，有新消息或依赖结果后恢复执行。空闲的 Codex 执行器会释放进程，下次任务从保存的原生会话继续。TeamSwarm 的 Codex 会话只加载分配的团队工具与原生能力。所属进程回收和任务排队情况可在运行记录中查看。

并发执行同时受团队设置和可用内存约束。内存不足时，新任务排队，活动任务继续执行；资源恢复后自动派发。成员身份、历史和成果保留在本地。

| 平台 | 默认服务数据目录 |
|---|---|
| Windows | `%LOCALAPPDATA%\TeamSwarm\data` |
| macOS | `~/Library/Application Support/TeamSwarm/data` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/TeamSwarm/data` |

`TEAM_DATA_DIR` 可指定其他服务目录。窗口状态和未提交输入保存在 Electron 的 TeamSwarm 用户数据目录，Windows 上为 `%APPDATA%\TeamSwarm`。项目文件与未提交输入需要单独备份。

所选 Harness 会将提示和相关项目内容发送给配置的提供方，也可能保留自身原生会话记录。本地 API 监听 `127.0.0.1`，使用本机控制凭据；`control.json`、数据库和账号会话记录应保密。

Windows 保存的 Key 使用当前账号的 DPAPI。macOS 桌面版使用 Keychain 加密，Linux 桌面版要求受支持且已解锁的系统密钥环，并拒绝明文回退。macOS/Linux 的源码 Web 服务使用环境变量或启动密钥文件引用。更换设备或系统账号后重新连接凭据。

<a id="privacy"></a>
### 隐私与网络连接

TeamSwarm 按上述方式将工作区数据保存在你的设备上，没有项目自建的遥测或广告服务。

登录、刷新账号、检查模型可用性和执行任务时，会连接你选择的账号服务或模型提供方。模型请求可能包含你的提示、相关项目文件和工具结果。原生 Harness 保存各自的账号与会话记录，并按自身设置及你授予的权限发起其他网络请求。相应工具的隐私政策和你与提供方的协议适用，包括使用相关服务时的 [OpenAI](https://openai.com/policies/privacy-policy/)、[Anthropic](https://www.anthropic.com/legal/privacy)、[xAI](https://x.ai/legal/privacy-policy) 和 [DeepSeek Harness](https://www.deepseek.com/harness/privacy/) 政策。

打开 Harness 安装页时，可能向 npm registry 查询版本信息。“提醒 Harness 更新”控制自动版本检查；“检查更新”也会发起 registry 请求。安装所选 Harness 时会下载相应软件包。这些请求适用 [npm 隐私政策](https://docs.npmjs.com/policies/privacy/)。

项目文件保存在你选择的目录。卸载 TeamSwarm 会保留本地服务数据和项目文件。仅向你选择的接收方分享诊断文件和备份；原生 Harness 记录由相应工具管理。

备份或恢复前关闭应用及服务。从源码目录执行：

```sh
node scripts/dev/data-tools.mjs diagnostics --data-dir "/absolute/data-directory" --output "/absolute/diagnostics.json"
node scripts/dev/data-tools.mjs backup --data-dir "/absolute/data-directory" --output "/absolute/new-backup-directory"
node scripts/dev/data-tools.mjs restore --backup "/absolute/backup-directory" --data-dir "/absolute/new-data-directory"
```

将示例路径换成实际路径，有空格时保留引号。安装包在 `resources/product` 提供 Windows 的 `TeamSwarm-Tools.cmd` 和 macOS/Linux 的 `TeamSwarm-Tools.sh`，Mac 应用内路径为 `Contents/Resources/product`，命令参数相同。

诊断包含构建身份、记录数量、工作状态和 SQLite 完整性，省略对话正文、项目路径与凭据值。备份包含服务数据库、附件及服务所属配置和原生会话文件，应保存在私有位置。恢复校验文件哈希且要求新目录；将 `TEAM_DATA_DIR` 指向该目录，核对恢复后的团队再继续。结果不明的原生执行仍需恢复核对。

## 工程目录

- `apps/desktop` 是 Electron 主进程和预加载脚本，`apps/renderer` 是界面，`apps/server` 是本地服务。界面按对话、协作、历史、文件等功能分组，服务端的执行逻辑在 `src/runtime`。
- `packages/contracts` 提供共享契约，`packages/harnesses` 存放扩展包。固定的第三方依赖在 `vendor`，配置在 `config`。
- `scripts` 按启动、构建、桌面打包、发布和验证分组。跨应用测试在 `tests`，应用自己的测试在各自的 `test` 目录。
- `.local` 存放本地运行数据、测试临时文件和证据，`.codex-local` 用于构建，`release` 存放桌面发布产物。

<a id="run-from-source"></a>
## 从源码运行

使用 Node.js 24，在仓库根目录运行：

```sh
npm ci
npm run build
npm start
```

默认在 `http://127.0.0.1:4317` 打开已连接的浏览器工作空间。若需与已安装的桌面版并行运行，启动前将 `TEAM_API_PORT` 设为空闲端口，并将 `TEAM_DATA_DIR` 设为独立的绝对路径。同一数据目录只由一个服务管理。`npm run dev` 在 4318 启动 API，在 4317 启动 Vite。

构建后安装、检查指定 Harness：

```sh
npm run harness:install -- pi opencode
npm run harness:check -- pi opencode
```

本机安装需要可用的 Node/npm，且全局 npm 前缀位于项目和应用目录之外。省略 Harness ID 可检查所有登记工具；所选工具不可用时命令以非零退出码结束。

源码检查命令：

```sh
npm run check
npm run build
npm run test:smoke
```

这些检查使用本地夹具，不调用付费模型。在目标系统和架构运行 `npm run desktop:build` 构建桌面安装包，或用 `npm run desktop:unpacked` 生成未打包应用。Windows 安装器验证还需要 Python 3，源码路径宜较短；Linux 需要 Electron 桌面依赖、`tar` 和标准构建工具；macOS arm64 需要 Apple Silicon Mac。

构建覆盖相应的 `release/win32-x64`、`release/linux-x64` 或 `release/darwin-arm64` 输出目录。发布清单和包内清单记录源码与文件哈希。[config/desktop-runtime.json](https://github.com/DrPei12/teamswarm/blob/main/config/desktop-runtime.json) 固定运行时下载来源，内置 npm 归档的来源与完整性见 [vendor/npm-runtime.json](https://github.com/DrPei12/teamswarm/blob/main/vendor/npm-runtime.json)，用 `python -B scripts/build/rebuild-npm-runtime.py --check` 核对重建结果。

<a id="offline-audit"></a>
## 离线事件审计

可选 CLI 仅使用 Node.js 24 内置模块，无需联网即可分析导出的事件数组：

```sh
node tools/offline-audit/audit.mjs events.json
node tools/offline-audit/audit.mjs events.json --format markdown --team team-id
```

每条事件必须包含 `sequence,id,teamId,runId,workId,attemptId,type,data,createdAt`。sequence 是正整数，ID 和类型为字符串，run/work/attempt ID 允许显式 null；data 为非 null 对象，不能为数组。时间戳需要有效 ISO 日期、含秒时间和时区，额外字段保留。相同事件重放会去重，ID 冲突则失败；先验证并排序整个输入，再按团队筛选。

报告包含事件数、峰值占用工作数、最新终态、交流计数、暂停恢复配对和定义变化。等待与不明恢复状态继续计入占用，交流解决记录成员声明。未知事件类型单独列出。空数组或不存在的团队返回零指标；错误写入 stderr、退出码为 1，stdout 不输出部分结果。文件名以连字符开头时，在前面加 `--`。

<a id="troubleshooting"></a>
## 故障排查与反馈

| 现象 | 处理方式 |
|---|---|
| 未安装 Harness | 安装工具，检查本机 Node/npm 和全局前缀。 |
| 账号或 Key 不可用 | 重新连接账号，或配置资源所引用的确切环境变量。 |
| 模型、协议或提供方限制 | 核对双方支持的组合或账号额度，状态收束后继续。 |
| 需要恢复 | 核对原生执行结果，再重试可能产生文件冲突的工作。 |
| 桌面无法启动 | 查看诊断和端口；Windows 未打包应用可尝试较短路径。 |
| Linux 无法保存 Key | 解锁桌面密钥环，或在源码服务使用环境变量引用。 |
| 桌面提示浏览器服务占用工作空间 | 先停止该服务，再用同一数据目录打开桌面应用。 |

通过 [Issues](https://github.com/DrPei12/teamswarm/issues) 反馈可复现问题，附上版本、系统、Harness/模型、启动方式和脱敏诊断。漏洞使用可用的 **Security → Report a vulnerability** 入口；若未开放，在 issue 中请求私下联系渠道，不公开漏洞细节。反馈中排除凭据、私有对话与个人项目文件。

欢迎提交聚焦的 PR。针对行为变化运行相关检查，保留数据与执行恢复路径，维护两份 README 的一致性；界面变化检查中英文和相关窗口尺寸。请按 MIT 许可证提交贡献，并保留第三方署名。

<a id="code-signing-policy"></a>
## 代码签名策略（Code signing policy）

Windows 安装器目前未签名。macOS 发布版未使用 Developer ID 签名，也未经过 Apple 公证。TeamSwarm 正在向 [SignPath Foundation](https://signpath.org/) 申请通过 [SignPath.io](https://about.signpath.io/) 提供的免费 Windows 代码签名，证书签发给 SignPath Foundation。

项目维护者、贡献审查者及发布批准人为 [DrPei12](https://github.com/DrPei12)。签名访问要求多因素认证，每个签名请求均须由发布批准人手动批准。

签名请求仅覆盖由 [Desktop packages 工作流](https://github.com/DrPei12/teamswarm/actions/workflows/desktop.yml) 从已审查的公开源码构建的 TeamSwarm 应用可执行文件及 Windows 安装器。发布清单和校验文件记录源码提交、构建身份及文件哈希。上游可执行文件和库保留各自的签名与许可证，不纳入 TeamSwarm 的签名请求。详情见[第三方声明](THIRD_PARTY_NOTICES.md)及[隐私政策](#privacy)。

<a id="license"></a>
## 许可

本仓库的 TeamSwarm 自有源码采用 [MIT 许可证](LICENSE)。各发布版本的许可见随附的许可证文件。第三方许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
