# dsh-ext-skillhub

把本机的**技能**、**技能包**与 **MCP 连接器**收进 dsh 的「拓展」二级页，并在输入框放一个**本对话技能**胶囊。开关、添加、删除都在同一处完成。

## 功能

### 「拓展」里的技能与 MCP

- 「技能 / MCP」两个页签；
- **作用范围**：全局 / 本项目 / 本对话，越靠近当前对话的层级优先；
- 技能按分类分组，MCP 按名称前缀分组，组头总开关 + 单项开关；
- 全部开启、全部关闭、搜索、刷新、错误重试；
- **添加技能**：新建技能（填名称、描述、正文，写入技能目录），或导入已有目录（符号链接，不复制文件）；
- **删除技能**：从磁盘移除技能目录，删除前二次确认；导入的符号链接只移除链接；
- **添加 MCP 连接器**：stdio（命令、参数、环境变量）或 streamable-http（URL、请求头），写入 profile 的 `mcp-manager` 配置；
- **删除 MCP 连接器**：从同一份配置中移除；
- 预设与插件提供的技能同样会列出（只读，不能在这里开关或删除），分类与输入框 `/` 技能列表保持一致；
- **组合**：把多个技能或连接器保存成一组，用组级开关批量切换，组合只存在浏览器 `localStorage`。

### 输入框「技能」胶囊

- 工具栏上的无边框触发器 + 上方菜单，样式与「智能联网」一致；
- 只作用于**当前对话**（session 层）的即时开关；
- 分类展示、搜索、单项开关；
- 弹层用固定定位 + portal，避开 composer 的裁剪。

## 数据位置

- 技能与 MCP 的开关：`~/.dsh/skillhub/`（`global.json`、`projects/`、`sessions/`、`mcp-*.json`）
- MCP 连接器：profile 的 `mcp-manager` 设置
- 组合：`localStorage['dsh-extension.skillhub.collections.v1']`
- 技能文件：`~/.agents/skills` 与 `~/.dsh/skills`

## 安装

```bash
"C:/Program Files/nodejs/node.exe" "C:/Users/<你>/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  plugin --profile web add file:<这个目录的绝对路径>
```

依赖：

- [`dsh-extension`](https://github.com/WoodenDrifter/dsh-extension) >= 3.0（提供 `extensionHub` 与「拓展」入口）
- dsh `0.2.2-rc.5`

## 仓库

<https://github.com/WoodenDrifter/dsh-ext-skillhub>

## 许可

MIT。宿主部分来自 [`@aa2246740/dsh-skillhub`](https://github.com/aa2246740/dsh-skillhub)（MIT），原版权声明保留在 `LICENSE`。
