# dsh-ext-skillhub

把本机**技能、技能包与 MCP 连接器**统一收进 dsh 的「拓展」二级页，并在输入框放一个**本对话技能**胶囊。

`1.1.0` 起本包**自带宿主**（从 `@aa2246740/dsh-skillhub` 1.0.9 的 MIT 宿主代码并入），不再需要单独安装原 skillhub：

- 技能 provider、技能目录解析、可见性文档、MCP 动态隐藏；
- `/skillhub/*` HTTP 接口；
- `/` 技能补全刷新（从原客户端并入）。

原始 `@aa2246740/dsh-skillhub` 已从 profile 移除。

## 页面

### 「拓展」里的技能与 MCP
- 「技能 / MCP」两个页签；
- **作用范围**：全局 / 本项目 / 本对话；
- **分类**：只保留「写作」与「系统提示词」两类；
- 技能组头总开关，单技能开关；
- MCP 按名称前缀分组，组头总开关；
- **组合**：勾选多个技能或连接器保存成一组，组级总开关批量切换；组合只存浏览器 `localStorage`；
- 全部开启 / 全部关闭、搜索、刷新、错误重试；
- 二级页自身是滚动容器，长列表不再被裁切。

### 输入框「技能」胶囊
- 样式与「智能联网」一致：无边框的工具栏触发器 + 上方菜单，不再是一个高亮圆角框；
- 只针对**当前对话**（session 层）即时开关；
- 分类展示、搜索、单项开关；
- 弹层用固定定位 + portal，避开 composer 的裁剪；
- 只影响当前对话，全局值仍在「拓展」里管理。

## 数据位置

- 技能/MCP 开关：`~/.dsh/skillhub/`（`global.json`、`projects/`、`sessions/`）
- 组合：`localStorage['dsh-extension.skillhub.collections.v1']`
- 不修改 `~/.agents/skills`、`~/.dsh/skills` 里的原始技能文件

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

## 来源与许可

宿主部分来自 [`@aa2246740/dsh-skillhub`](https://github.com/aa2246740/dsh-skillhub) 1.0.9（MIT），为去掉其旧 UI、并入本包而复制修改；原版权声明保留在 `LICENSE`。
