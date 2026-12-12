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
- **组合展开**：点击名称或箭头展开成员；已有组合无需重建。成员可直接开关、移出分组，或通过单独的「删除技能」操作删除文件。
- **未分组**：未匹配默认分类或手动移出的技能单独显示；已加入组合的技能及同名副本不在默认分类重复出现。删除组合只移除分组，成员文件保留并进入未分组。
- **组合编辑**：修改名称、搜索并添加成员、逐项移出（包括缺失成员），只修改组合引用，不删除技能文件。保存失败会保留草稿并提示。
- **组合去重**：保存时自动去重，也可点「剔出重复」；技能按名称去重（同名不同路径只保留先选项），MCP 按连接器名称去重。旧组合仍使用原 localStorage 键，不会自动删除旧记录。
- **系统提示词**：只收录当前安装 DSH 官方来源核验通过的 `dsh-doc` 和 `diagnose-windows-sandbox-acl`。其他技能留在相应分类或「未分组」，不禁用、不删除。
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

## 安装与验证

在 DSH 的插件管理中添加本地目录，选择此包目录。已有版本升级后，以安装结果为准：从 1.1.2 升级涉及 Host 新增接口，不能只替换客户端。若重新安装报告 `application: applied`，先刷新页面验证；若报告需要重启，或页面仍使用旧版，则重启 DSH 后再刷新。页脚应显示 `SkillHub 1.3.1`。

开发验证：`npm run check`、`npm test`。代码已经是浏览器模块格式，不需要另行编译；无已认证浏览器连接时，测试不等于实际页面验收。

原命令行安装方式：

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
