# Canvas Pro 架构导读

基于 `c022fee` 和本次本地的 Excalidraw 入口调整。先跟着一个操作走，再看整个插件。文件名都可以点开。

## 第一课 · 隐藏一个按钮，为什么还要看保存代码？

用户在空白画布上按下以前绑定的快捷键，会发生什么？旧版的底栏按钮和命令都能启动同一个流程。它先找已有绘图，找不到就新建文件。单独隐藏按钮，旧快捷键仍有机会创建文件。

现在把这个流程分成三个决定。

1. **用户决定要不要显示入口。** [设置页](../src/drawing-settings.ts) 提供「显示 Excalidraw 绘图按钮」，[偏好设置](../src/drawing-preference.ts) 在本机按库保存选择，默认关闭。打开后，只在 Excalidraw 可用时显示按钮。点击按钮会优先打开已有绘图，找不到时才新建。
2. **检查命令时只读。** [main.ts](../src/main.ts) 保留原命令 ID `draw-here`，让原有快捷键仍能编辑旧图。[drawing-load.ts](../src/drawing-load.ts) 只取一张可操作的选中卡片。[canvas-drawing.ts](../src/canvas-drawing.ts) 检查外部插件和已有文件，找到目标才提供编辑命令。普通卡片上不弹提示、不写入文件。快捷键设置里仍可能看到这条已注册的编辑命令。
3. **执行时再检查目标。** 打开前核对卡片、锁定状态和文件身份，避免用户切换卡片后写错地方。[drawing-editor.ts](../src/drawing-editor.ts) 管理编辑窗口，[drawing-save.ts](../src/drawing-save.ts) 管理关闭、重试和恢复副本。保存失败时仍可创建必要的恢复副本。

这里的**耦合**是指一处代码改变时，哪些地方也必须跟着改，或者可能一起失效。把「要不要出现」和「执行后怎么保存」分开，以后修改入口就不用改旧图的保存规则。

切换按钮时，[插件入口](../src/main.ts) 只通知打开的画布更新底栏。每张画布分别管理按钮和编辑器的清理工作。因此，用户可以在编辑期间隐藏入口，继续画完再保存。按钮关闭期间无需监听外部插件的启停。这个设计也避开了复习记录的写入流程。

### 本次实测

在本地 Obsidian 1.15.1 独立测试库中使用 Excalidraw 2.29.4。测试用图由旧版环境创建，没有操作个人笔记。

- 打开开关后，在空白处、文字卡、完整 Markdown 笔记卡中各新建了一张图。重复点击含图卡片打开原图。在编辑期间关掉按钮，原编辑器仍能完成保存。
- 三个已打开的画布会随外部插件启停隐藏和恢复按钮。反复切换不会重复添加按钮，重载 Canvas Pro 后保留选择。[偏好测试](../src/drawing-preference.test.ts) 覆盖异常存储值、反复开关和写入失败。
- 空白处和普通文字卡不显示编辑命令。选中独立绘图卡、包含旧图的文字卡、嵌图 Markdown 文件卡时命令可用。
- 在原图上画一笔，点击完成。分别通过文字卡、笔记卡重新打开，用元素 ID 确认该笔仍在，绘图文件数量没有增加。
- 关闭外部插件后，旧图编辑命令不可用，Canvas Pro 自带的画笔工具栏和箭头命令仍可用。重新启用后旧图命令恢复。
- 用 1,000 张文字卡检查 100 次命令可用性。本次新增的命令检查，初版读取选中卡片 200 次，去掉重复读取后为 100 次。其他 999 张卡片读取次数和节点集合遍历次数均为 0。本次只统计该命令检查期间的工作量，未测整套插件的帧率。卡片里有大量嵌入时，还要检查该卡自身的引用。
- [回归测试](../src/drawing-load.test.ts) 用随机组合覆盖锁定、多选、编辑、替换节点和卡片类型。另一个测试放入 5,000 张一旦读取就抛错的无关卡片，防止重新引入全画布读取。

## 第二课 · 从打开插件走到关闭画布

| 时机 | 谁负责 | 读代码时要找什么 |
| --- | --- | --- |
| 启用插件 | [main.ts](../src/main.ts) | 注册命令、编辑器扩展、链接和工作区事件。哪些东西只需注册一次？ |
| 打开画布窗格 | [canvas-session.ts](../src/canvas-session.ts) | 每个视图有自己的会话。同一文件打开两次也有两个会话。哪个状态应该各自保留？ |
| 接入各项功能 | [lifecycle.ts](../src/lifecycle.ts) | `Features.mount` 将暂时不可用和安装出错分开处理。`retryMissing` 只重试暂时缺少条件的功能。 |
| 进行操作 | 各功能的交互、规则和存储模块 | 谁响应输入，谁做计算，谁有权写文件？ |
| 视图被替换或关闭 | [main.ts](../src/main.ts) 的 `syncViews` 和 [Cleanup](../src/lifecycle.ts) | 旧会话先销毁，资源按登记的反序释放。切换画布后，异步操作还能写到旧目标吗？ |

### 按功能找代码

| 功能 | 从哪里开始读 | 需要分清的责任 |
| --- | --- | --- |
| 画笔和文字锚点 | [canvas-ink](../src/canvas-ink.ts) → [ink-layer](../src/ink-layer.ts) / [ink-store](../src/ink-store.ts) | 笔迹采样、显示、跨窗格保存 |
| 箭头和线段 | [canvas-lines](../src/canvas-lines.ts) → [line-edit](../src/line-edit.ts) / [line-scene](../src/line-scene.ts) / [line-store](../src/line-store.ts) | 拖动计算、画到屏幕、提交历史。使用内置绘图库，不调用旧图编辑器 |
| 阅读、缩放和代码渲染 | [native-zoom](../src/native-zoom.ts)、[reading-size](../src/reading-size.ts)、[code-preview](../src/code-preview.ts) | 主画布和卡片内部的编辑文档有各自的生命周期 |
| 高亮、评论和表格 | [text-selection](../src/text-selection.ts)、[margin-panel](../src/margin-panel.ts)、[card-tables](../src/card-tables.ts) | 选择范围、评论草稿、表头状态与撤销记录 |
| 卡片菜单与外观 | [card-menu](../src/card-menu.ts)、[card-actions](../src/card-actions.ts)、[color-menu](../src/color-menu.ts)、[zen](../src/zen.ts) | 命令可用性、数据变更、颜色记忆与临时聚焦 |
| 原生连线 | [direction-menu](../src/direction-menu.ts)、[edge-actions](../src/edge-actions.ts) | 操作 Obsidian 的边，和自由绘制的箭头分开 |
| 子画布 | [nested-canvas](../src/nested-canvas.ts)、[nested-preview](../src/nested-preview.ts)、[child-transfer](../src/child-transfer.ts) | 导航、只读预览、跨文件移动 |
| 卡片链接与嵌入 | [card-links](../src/card-links.ts)、[card-addresses](../src/card-addresses.ts)、[card-embed](../src/card-embed.ts) | 卡片身份、地址、可见时更新预览 |
| 复习 | [recall](../src/recall.ts)、[recall-memory](../src/recall-memory.ts) | 临时遮挡、长期复习进度 |
| Excalidraw 绘图 | [canvas-drawing](../src/canvas-drawing.ts)、[drawing-save](../src/drawing-save.ts) | 外部插件可选，文件和恢复路径独立 |

## 第三课 · 读依赖图，找出改动会波及谁

在仓库根目录运行 `node tools/architecture.mjs canvas-session line-edit reading-size`。传入其他文件名可查看对应关系，使用 `--all` 列出全部模块。工具只在开发时运行，不随插件启动。

- `imports` 是这个文件直接使用的其他内部模块，`importedBy` 是直接使用它的内部模块。
- 从 `main.ts` 出发，esbuild 识别出 92 个内部源码文件，270 对直接导入关系，未发现导入环。按源文件计数，同一对文件只算一次，排除仅类型引用、外部包、测试和 JSON。构建时关闭的分支仍可能在源文件层面保留导入。
- `main` 和 `canvas-session` 分别引入 25 和 22 个内部模块，它们本来就负责组装。51 个模块使用 `lifecycle`，修改公共清理行为要谨慎。数量不能单独判断设计好坏。
- 代码还可以通过回调、改写宿主方法、共同读写画布数据而彼此影响。下面三个风险需要沿运行过程确认。它们是下一步重构候选，尚未认定为用户已经遇到的故障。

### 优先顺序

**P1 · 编辑器生命周期。** [会话](../src/canvas-session.ts) 把文字和表格的挂载函数交给 [CardTypography](../src/reading-size.ts)。后者负责发现卡片编辑器，所以它启动失败时，选区和表格工具可能都接不到编辑器。先做故障注入测试，再提取一个只通知编辑器打开和关闭的模块。让排版、表格、选区分别订阅。验收时故意让排版失败，确认其他工具仍能进入和退出，重复开关不会积累监听器。

**P1 · 画布变更监听。** [canvas-import](../src/canvas-import.ts) 给多个功能共享导入通知，[ink-store](../src/ink-store.ts) 又单独包装部分相同的宿主方法。二者需要的时机不同，笔迹还关心整板替换期间的状态。先记录导入、撤销、删除、清空、插件重载的通知顺序。仅在能保留这些语义后合并重复监听。验收时原生操作只执行一次，关闭一个功能不影响其他订阅者。

**P2 · 子画布跨文件移动。** [nested-canvas](../src/nested-canvas.ts) 同时组织菜单、导航和移动事务。先把保存、校验、失败回滚的顺序写成测试，再让同一段流程负责拖入和提取。保留写入前后的完整性检查。检查的代价要和数据丢失的风险一起评估。

### 三个新功能验收问题

| 问题 | 如何验证 | 需要警惕的结果 |
| --- | --- | --- |
| 不用它的人会被打扰吗？ | 空白画布、普通卡片、外部依赖关闭，各走一次原有流程。记录多出的按钮、弹窗、键盘拦截、文件写入 | 未主动使用就出现提示、抢走输入或写入数据 |
| 已有操作是否更复杂？ | 同一任务比较点击数、必要模式切换和快捷键。单独记录少数用户的成本 | 普通常用路径多一步，或旧用户找不到入口。本次保留了快捷键 ID，也允许用户恢复底栏入口 |
| 功能增多后仍然流畅吗？ | 分开测首次打开、空闲、连续拖动、松手保存、双窗格同步、关闭重开。比较 100、1,000、5,000 张卡片时的节点读取、重绘、写入、帧耗时分布与残留监听器 | 每次移动都全量扫描，关闭后监听器增加，或用单次平均耗时掩盖卡顿 |

**小练习。** 只是把箭头画得更像手写，应该改哪个文件？从 [line-stroke](../src/line-stroke.ts) 开始。如果同时要改写入文件的 [line-store](../src/line-store.ts)，先明确是否真的增加了需要保存的数据。只改画法通常不需要改变存档。这就是判断模块边界是否合适的一种方法。
