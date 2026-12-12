// dsh-ext-skillhub：浏览器侧。
//
// 这个包不自己开侧栏，只向「拓展」注册一张卡，卡的二级页调用本包宿主的接口：
//   GET  /skillhub/catalog?layer=&folder=&sessionId=（含 external：其他 provider 的技能）
//   POST /skillhub/toggle | /skillhub/inherit
//   POST /skillhub/skill/create | /skillhub/skill/delete | /skillhub/install
//   GET  /skillhub/mcp/catalog（含 configured：可删除的配置项）
//   POST /skillhub/mcp/toggle | /skillhub/mcp/inherit | /skillhub/mcp/add | /skillhub/mcp/delete
//
// 控件全部自绘，只使用当前主题真实存在的 --dsw-alias-* token，并带兜底。
// 这样不再依赖会漂移的 client-ui-primitives / useAnchoredPosition。
window.__ModuleLoader__.load({
  // id 必须与 package.json 的 name 完全一致
  id: 'dsh-ext-skillhub',
  factory: (require) => {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { createElement: h, useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'dsh-ext-skillhub'
    const BASE = '/skillhub'
    const COLLECTION_KEY = 'dsh-extension.skillhub.collections.v1'

    // 只用当前主题真实存在的 token，并带兜底；浅色/深色都能跟随。
    const C = {
      text: 'var(--dsw-alias-label-primary, #e6e6e8)',
      text2: 'var(--dsw-alias-label-secondary, #b0b3b8)',
      line: 'var(--dsw-alias-border-l1, rgba(128,128,128,.28))',
      line2: 'var(--dsw-alias-border-l2, rgba(128,128,128,.18))',
      card: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.10))',
      panel: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,.06))',
      ok: 'var(--dsw-alias-state-success-primary, #2ec866)',
      warn: 'var(--dsw-alias-state-warn-primary, #f0931b)',
      err: 'var(--dsw-alias-state-error-primary, #ff5c5c)',
      primary: 'var(--dsw-alias-brand-primary, #4176e6)',
      solid: 'var(--dsw-alias-button-primary-fill, #f9fafb)',
      solidFg: 'var(--dsw-alias-label-primary-foreground, #0f1115)',
      thumb: '#fff',
      mono: 'ui-monospace, SFMono-Regular, Consolas, monospace',
    }

    const LAYERS = [
      { id: 'global', label: '全局' },
      { id: 'project', label: '本项目' },
      { id: 'session', label: '本对话' },
    ]

    // ---------------- HTTP ----------------
    async function readJson(res) {
      const text = await res.text()
      const trimmed = text.trimStart().toLowerCase()
      if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
        throw new Error('SkillHub 宿主接口不可用：请确认 dsh-ext-skillhub 已启用，并重启 dsh web')
      }
      let data = null
      if (text) {
        try {
          data = JSON.parse(text)
        } catch {
          throw new Error(`SkillHub 返回了非 JSON 响应（HTTP ${res.status}）`)
        }
      }
      if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`)
      return data
    }

    async function getJson(path) {
      return readJson(await fetch(`${BASE}${path}`, { credentials: 'same-origin' }))
    }

    async function postJson(path, body) {
      return readJson(
        await fetch(`${BASE}${path}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      )
    }

    function normalizeSkillCatalog(data) {
      if (data && Array.isArray(data.tree)) return data
      if (data && data.catalog && Array.isArray(data.catalog.tree)) return data.catalog
      throw new Error('SkillHub 返回了异常的技能目录')
    }

    function normalizeMcpCatalog(data) {
      if (data && Array.isArray(data.servers)) return data
      if (data && data.catalog && Array.isArray(data.catalog.servers)) return data.catalog
      throw new Error('SkillHub 返回了异常的 MCP 目录')
    }

    function notifyChanged(layer) {
      try {
        window.dispatchEvent(new CustomEvent('dsh-skillhub:changed', { detail: layer }))
      } catch {}
    }

    // 宿主已经并入本包，原来由 skillhub 客户端负责的 / 技能补全刷新也搬到这里。
    const SKILL_CLIENT = '@deepseek-ai/dsh-client-ui-skill'
    let slashRefresher = null

    function createSlashRefresh(loader) {
      let disposed = false
      let dirty = false
      let running
      const refresh = () => {
        if (disposed) return Promise.reject(new Error('Skill autocomplete refresher is disposed'))
        dirty = true
        if (running) return running
        running = Promise.resolve()
          .then(async () => {
            while (dirty && !disposed) {
              dirty = false
              const targets = [...loader.entries()].filter((entry) => entry.options.name === SKILL_CLIENT)
              if (targets.length !== 1 || targets[0].disabled || !targets[0].fiber) {
                throw new Error('The official skill autocomplete plugin is not active')
              }
              const entry = targets[0]
              const fiber = entry.fiber
              await fiber.await()
              if (disposed) return
              if (![...loader.entries()].includes(entry) || entry.fiber !== fiber || entry.disabled) {
                dirty = true
                continue
              }
              if (fiber.state !== 2) throw new Error('The official skill autocomplete plugin is not active')
              await fiber.restart()
            }
          })
          .finally(() => {
            running = undefined
          })
        return running
      }
      return {
        refresh,
        dispose() {
          disposed = true
          dirty = false
        },
      }
    }

    function refreshAutocomplete() {
      if (slashRefresher) {
        slashRefresher.refresh().catch(() => {})
        return
      }
      // 兜底：如果还有旧 skillhub 客户端在监听，也通知它一次。
      try {
        const pending = []
        window.dispatchEvent(
          new CustomEvent('dsh-skillhub:refresh-autocomplete', {
            detail: { waitUntil: (p) => pending.push(p) },
          })
        )
        if (pending.length) Promise.all(pending).catch(() => {})
      } catch {}
    }

    // ---------------- 目录工具 ----------------
    function collectSkills(nodes) {
      const out = []
      const walk = (list) => {
        for (const node of list || []) {
          if (!node || node.kind === 'broken') continue
          if (node.kind === 'root-skill') {
            out.push(node)
            continue
          }
          if (node.skill) out.push(node.skill)
          walk(node.children)
        }
      }
      walk(nodes)
      return out
    }

    function countSkills(nodes) {
      return collectSkills(nodes).length
    }

    // 未匹配分类且未加入手动组合的技能显示在「未分组」。
    function skillNameOf(skill) {
      return `${skill.name || ''} ${skill.provider || ''}`
    }

    const CATEGORY_RULES = [
      { id: 'browser', label: '浏览器控制', test: (s) => /browser|bsk|浏览器/i.test(skillNameOf(s)) },
      { id: 'office', label: '办公文档', test: (s) => /office|docx|pptx|xlsx|powerpoint|文档/i.test(skillNameOf(s)) },
      { id: 'writing', label: '写作', test: (s) => /humanizer|prose|rewrite|natural|润色|去\s*AI|文风/i.test(`${skillNameOf(s)} ${s.description || ''}`) },
      { id: 'quality', label: '代码质量', test: (s) => /code-quality|code quality|review|audit|refactor|lint|重构|审查/i.test(skillNameOf(s)) },
      // Verified against the official packages shipped with DSH 0.2.2-rc.5.
      // Keyword matches such as "prompt" do not prove an official origin.
      { id: 'system', label: '系统提示词', test: (s) => s.officialSystem === true },
    ]

    const CATEGORY_OTHER = { id: 'other', label: '未分组' }

    function categoryOf(skill) {
      if (skill.forceUngrouped && !skill.officialSystem) return CATEGORY_OTHER
      for (const rule of CATEGORY_RULES) {
        if (rule.test(skill)) return { id: rule.id, label: rule.label }
      }
      return CATEGORY_OTHER
    }

    function groupByCategory(skills) {
      const map = new Map()
      for (const skill of skills) {
        const category = categoryOf(skill)
        if (!map.has(category.id)) map.set(category.id, { category, skills: [] })
        map.get(category.id).skills.push(skill)
      }
      const order = CATEGORY_RULES.map((r) => r.id).concat('other')
      return Array.from(map.values())
        .sort((a, b) => order.indexOf(a.category.id) - order.indexOf(b.category.id))
        .map((group) => ({
          category: group.category,
          skills: group.skills.slice().sort((a, b) => String(a.name).localeCompare(String(b.name))),
        }))
    }

    // 其他 provider（预设、插件）提供的技能不在技能目录里，但会出现在 / 列表。
    function externalRows(external, managed) {
      const taken = new Set((managed || []).map((skill) => skill.name))
      return (external || [])
        .filter((skill) => skill && typeof skill.name === 'string' && !taken.has(skill.name))
        .map((skill) => ({
          id: `ext:${skill.name}`,
          name: skill.name,
          description: skill.description || '',
          provider: skill.provider || '',
          source: skill.source || '',
          officialSystem: skill.officialSystem === true,
          external: true,
          gate: 'on',
        }))
    }

    function gateOfSkills(nodes) {
      const skills = collectSkills(nodes)
      const on = skills.filter((s) => s.gate === 'on').length
      if (on === 0) return 'off'
      return on === skills.length ? 'on' : 'mixed'
    }

    function gateOfGates(gates) {
      const list = (gates || []).filter(Boolean)
      if (list.length === 0) return 'off'
      const on = list.filter((g) => g === 'on').length
      if (on === 0) return 'off'
      return on === list.length ? 'on' : 'mixed'
    }

    function matchesSkill(skill, q) {
      if (!q) return true
      return (
        String(skill.name || '').toLowerCase().indexOf(q) >= 0 ||
        String(skill.description || '').toLowerCase().indexOf(q) >= 0 ||
        String(skill.provider || '').toLowerCase().indexOf(q) >= 0
      )
    }

    function filterTree(nodes, q) {
      if (!q) return nodes
      const out = []
      for (const node of nodes || []) {
        if (!node) continue
        if (node.kind === 'broken') {
          if (String(node.name || '').toLowerCase().indexOf(q) >= 0) out.push(node)
          continue
        }
        if (node.kind === 'root-skill') {
          if (matchesSkill(node, q)) out.push(node)
          continue
        }
        const children = filterTree(node.children, q)
        const own = node.skill && matchesSkill(node.skill, q)
        if (own || children.length) {
          out.push(Object.assign({}, node, { children }))
        }
      }
      return out
    }

    function soleSkill(node) {
      if (!node || node.kind === 'broken' || node.kind === 'root-skill') return null
      return node.skill && collectSkills(node.children).length === 0 ? node.skill : null
    }

    function nodeSkillIds(node) {
      return collectSkills([node]).map((s) => s.id)
    }

    function serverPrefix(name) {
      const m = /^([^-_]+)/.exec(String(name || ''))
      return m ? m[1] : String(name || '')
    }

    function groupServers(servers) {
      const map = new Map()
      for (const server of servers || []) {
        const key = serverPrefix(server.name) || '其他'
        if (!map.has(key)) map.set(key, [])
        map.get(key).push(server)
      }
      return Array.from(map.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([prefix, items]) => ({ prefix, servers: items }))
    }

    // ---------------- 组合（本地） ----------------
    function uniqueMembers(members, kind, skills = []) {
      const names = new Map(skills.map((skill) => [skill.id, skill.name]))
      const seen = new Set()
      return (Array.isArray(members) ? members : []).filter((id) => {
        if (typeof id !== 'string' || !id.trim()) return false
        const key = kind === 'skills' && names.has(id) ? `name:${names.get(id)}` : `id:${id}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
    }

    function selectMember(members, id, kind, skills) {
      const name = kind === 'skills' ? skills.find((skill) => skill.id === id)?.name : undefined
      const kept = members.filter((member) => member !== id && (!name || skills.find((skill) => skill.id === member)?.name !== name))
      return uniqueMembers([...kept, id], kind, skills)
    }

    function categorySkills(skills, collections) {
      const assigned = new Set((collections.skills || []).flatMap((group) => group.members || []))
      const names = new Set(skills.filter((skill) => assigned.has(skill.id)).map((skill) => skill.name))
      const ungrouped = new Set(collections.ungrouped || [])
      return skills.filter((skill) => !assigned.has(skill.id) && !names.has(skill.name))
        .map((skill) => ungrouped.has(skill.id) ? { ...skill, forceUngrouped: true } : skill)
    }

    function withoutMember(collections, kind, groupId, member) {
      const next = { ...collections, [kind]: (collections[kind] || []).map((group) => group.id === groupId
        ? { ...group, members: group.members.filter((id) => id !== member) } : group) }
      if (kind === 'skills') next.ungrouped = [...new Set([...(collections.ungrouped || []), member])]
      return next
    }

    function normalizeCollections(value) {
      const result = { skills: [], mcp: [], ungrouped: uniqueMembers(value?.ungrouped, 'skills') }
      for (const kind of ['skills', 'mcp']) {
        const rows = value && Array.isArray(value[kind]) ? value[kind] : []
        result[kind] = rows.filter((row) => row && typeof row.id === 'string').map((row) => ({
          ...row,
          name: typeof row.name === 'string' ? row.name : '',
          members: (Array.isArray(row.members) ? row.members : []).filter((id) => typeof id === 'string' && id.trim()),
        }))
      }
      return result
    }

    function loadCollections() {
      try {
        return normalizeCollections(JSON.parse(localStorage.getItem(COLLECTION_KEY) || '{}'))
      } catch {
        return { skills: [], mcp: [] }
      }
    }

    function saveCollections(next) {
      // Let the caller report quota/privacy failures before changing visible state.
      localStorage.setItem(COLLECTION_KEY, JSON.stringify(next))
    }

    // ---------------- 添加 / 删除 ----------------
    function parseEnvText(text) {
      const out = {}
      for (const line of String(text || '').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed === '' || trimmed.startsWith('#')) continue
        const at = trimmed.indexOf('=')
        if (at <= 0) continue
        out[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim()
      }
      return out
    }

    function parseArgsText(text) {
      const trimmed = String(text || '').trim()
      if (!trimmed) return []
      if (trimmed.startsWith('[')) {
        let args
        try { args = JSON.parse(trimmed) } catch { throw new Error('参数 JSON 格式错误，请填写字符串数组') }
        if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) throw new Error('参数必须是 JSON 字符串数组')
        return args
      }
      const args = []
      let value = ''
      let quote = ''
      let started = false
      for (const char of trimmed) {
        if (quote) {
          if (char === quote) quote = ''
          else value += char
          started = true
        } else if (char === '"' || char === "'") {
          quote = char
          started = true
        } else if (/\s/.test(char)) {
          if (started) { args.push(value); value = ''; started = false }
        } else {
          value += char
          started = true
        }
      }
      if (quote) throw new Error('参数中的引号未闭合')
      if (started) args.push(value)
      return args
    }

    function parseHeadersText(text) {
      const out = {}
      for (const line of String(text || '').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed === '' || trimmed.startsWith('#')) continue
        const atEq = trimmed.indexOf('=')
        const atColon = trimmed.indexOf(':')
        const at = atEq < 0 ? atColon : atColon < 0 ? atEq : Math.min(atEq, atColon)
        if (at <= 0) continue
        out[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim()
      }
      return out
    }

    const BLANK_SKILL_FORM = { mode: 'create', name: '', description: '', content: '', path: '', home: 'dsh' }
    const BLANK_MCP_FORM = { transport: 'stdio', name: '', command: '', args: '', env: '', url: '', headers: '' }

    // ---------------- 当前会话 ----------------
    const NO_SESSION = { sessionId: '', folder: '' }
    // 输入框胶囊拿到的当前会话；打开「拓展」时 composer 会卸载，这里留一个最近值兜底。
    const SESSION_HINT = { sessionId: '', folder: '' }

    function readSession(ctx) {
      let sessions
      try {
        sessions = ctx && ctx.get ? ctx.get('sessions') : null
      } catch {
        return NO_SESSION
      }
      if (!sessions || !sessions.list || typeof sessions.retainInfo !== 'function') return NO_SESSION
      let snap
      try {
        snap = sessions.list.getSnapshot()
      } catch {
        return NO_SESSION
      }
      if (!snap || !Array.isArray(snap.ids)) return NO_SESSION

      let best = null
      for (const id of snap.ids) {
        let info
        try {
          const source = sessions.retainInfo(id)
          info = source && source.getSnapshot ? source.getSnapshot() : null
        } catch {
          info = null
        }
        if (!info || !info.referenceCount) continue
        const sources = info.retainedBy || {}
        const keys = Object.keys(sources)
        const named = keys.some((k) => /conversation|chat|main/i.test(k))
        const score = (named ? 10 : 0) + (sources.conversation ? 5 : 0) + info.referenceCount
        if (!best || score > best.score) best = { id, score }
      }
      if (!best) return SESSION_HINT.sessionId ? Object.assign({}, SESSION_HINT) : NO_SESSION
      const row = snap.byId && snap.byId[best.id]
      return { sessionId: best.id, folder: (row && row.cwd) || '' }
    }

    function useSessionContext(ctx) {
      const [state, setState] = useState(NO_SESSION)
      useEffect(() => {
        let alive = true
        const read = () => {
          const next = readSession(ctx)
          if (!alive) return
          setState((prev) => (prev.sessionId === next.sessionId && prev.folder === next.folder ? prev : next))
        }
        read()
        const t = setInterval(read, 2500)
        return () => {
          alive = false
          clearInterval(t)
        }
      }, [ctx])
      return state
    }

    // ---------------- 基础控件 ----------------
    function Dot({ color }) {
      return h('span', {
        style: {
          display: 'inline-block',
          width: 7,
          height: 7,
          borderRadius: 999,
          background: color,
          boxShadow: `0 0 6px ${color}`,
          flex: 'none',
        },
      })
    }

    function Pill({ children, tone }) {
      const color = tone === 'ok' ? C.ok : tone === 'warn' ? C.warn : tone === 'err' ? C.err : C.text2
      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11,
            lineHeight: '16px',
            padding: '1px 8px',
            borderRadius: 999,
            color,
            border: `1px solid ${color}44`,
            background: `${color}14`,
            whiteSpace: 'nowrap',
            flex: 'none',
          },
        },
        h(Dot, { color }),
        children
      )
    }

    function Switch({ state, disabled, busy, onChange, label }) {
      const mixed = state === 'mixed'
      const on = state === 'on'
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': mixed ? 'mixed' : on,
          'aria-label': label,
          title: label,
          disabled: disabled || busy,
          onClick: (e) => {
            e.stopPropagation()
            if (!disabled && !busy && onChange) onChange(!on)
          },
          style: {
            width: 34,
            height: 19,
            flex: 'none',
            border: 'none',
            padding: 0,
            borderRadius: 999,
            position: 'relative',
            background: on
              ? C.solid
              : mixed
                ? `color-mix(in srgb, ${C.solid} 45%, rgba(128,128,128,.45))`
                : 'rgba(128,128,128,.38)',
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.45 : busy ? 0.6 : 1,
            transition: 'background .15s, opacity .15s',
          },
        },
        h('span', {
          style: {
            position: 'absolute',
            top: 2.5,
            left: on ? 17.5 : mixed ? 9 : 2.5,
            width: 14,
            height: 14,
            borderRadius: 999,
            background: on || mixed ? C.solidFg : C.thumb,
            boxShadow: '0 1px 2px rgba(0,0,0,.35)',
            transition: 'left .15s',
          },
        })
      )
    }

    function Btn({ children, onClick, disabled, primary, small }) {
      const [hover, setHover] = useState(false)
      return h(
        'button',
        {
          type: 'button',
          disabled,
          onClick,
          onMouseEnter: () => setHover(true),
          onMouseLeave: () => setHover(false),
          style: {
            height: small ? 26 : 30,
            padding: small ? '0 9px' : '0 12px',
            fontSize: small ? 12 : 12.5,
            borderRadius: 7,
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.45 : 1,
            color: primary ? C.solidFg : C.text,
            background: primary ? (hover ? `color-mix(in srgb, ${C.solid} 86%, transparent)` : C.solid) : hover ? C.panel : 'transparent',
            border: primary ? '1px solid transparent' : `1px solid ${C.line}`,
            transition: 'background .12s',
            fontWeight: primary ? 500 : 400,
            whiteSpace: 'nowrap',
          },
        },
        children
      )
    }

    function TextInput({ value, onChange, placeholder, mono, ...props }) {
      return h('input', {
        ...props,
        type: 'text',
        value: value || '',
        placeholder,
        spellCheck: false,
        onChange: (e) => onChange(e.target.value),
        style: {
          width: '100%',
          height: 30,
          boxSizing: 'border-box',
          padding: '0 9px',
          borderRadius: 7,
          border: `1px solid ${C.line}`,
          background: C.panel,
          color: C.text,
          fontSize: 12.5,
          outline: 'none',
          fontFamily: mono ? C.mono : 'inherit',
        },
      })
    }

    function TextArea({ value, onChange, placeholder, rows, ...props }) {
      return h('textarea', {
        ...props,
        value: value || '',
        placeholder,
        rows: rows || 4,
        spellCheck: false,
        onChange: (e) => onChange(e.target.value),
        style: {
          width: '100%',
          boxSizing: 'border-box',
          padding: '7px 9px',
          borderRadius: 7,
          border: `1px solid ${C.line}`,
          background: C.panel,
          color: C.text,
          fontSize: 12.5,
          lineHeight: 1.6,
          outline: 'none',
          resize: 'vertical',
          fontFamily: C.mono,
        },
      })
    }

    function SelectBox({ value, onChange, options, ...props }) {
      return h(
        'select',
        {
          ...props,
          value,
          onChange: (e) => onChange(e.target.value),
          style: {
            height: 30,
            width: '100%',
            boxSizing: 'border-box',
            padding: '0 7px',
            borderRadius: 7,
            border: `1px solid ${C.line}`,
            background: C.panel,
            color: C.text,
            fontSize: 12.5,
            outline: 'none',
          },
        },
        options.map((opt) => h('option', { key: opt.value, value: opt.value }, opt.label))
      )
    }

    function Field({ label, hint, children }) {
      const id = React.useId()
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('label', { htmlFor: id, style: { fontSize: 11.5, color: C.text2 } }, label),
        React.cloneElement(children, { id, 'aria-describedby': hint ? `${id}-hint` : undefined }),
        hint ? h('span', { id: `${id}-hint`, style: { fontSize: 11, color: C.text2, opacity: 0.8 } }, hint) : null
      )
    }

    function Segmented({ value, options, onChange, disabled }) {
      return h(
        'div',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: 2,
            borderRadius: 10,
            background: C.panel,
            border: `1px solid ${C.line2}`,
          },
        },
        options.map((opt) =>
          h(
            'button',
            {
              key: opt.id,
              type: 'button',
              disabled: disabled || opt.disabled,
              title: opt.title,
              'aria-pressed': value === opt.id,
              onClick: () => !opt.disabled && onChange(opt.id),
              style: {
                height: 24,
                padding: '0 10px',
                border: 'none',
                borderRadius: 7,
                cursor: opt.disabled ? 'not-allowed' : 'pointer',
                opacity: opt.disabled ? 0.4 : 1,
                background: value === opt.id ? C.card : 'transparent',
                color: value === opt.id ? C.text : C.text2,
                fontSize: 12,
                fontWeight: value === opt.id ? 500 : 400,
              },
            },
            opt.label
          )
        )
      )
    }

    function Tab({ active, onClick, children }) {
      return h(
        'button',
        {
          type: 'button',
          role: 'tab',
          'aria-selected': active,
          onClick,
          style: {
            height: 30,
            padding: '0 12px',
            border: `1px solid ${active ? C.primary : C.line2}`,
            borderRadius: 999,
            background: active ? `color-mix(in srgb, ${C.primary} 16%, transparent)` : 'transparent',
            color: active ? C.primary : C.text2,
            fontSize: 12.5,
            fontWeight: 500,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          },
        },
        children
      )
    }

    function Empty({ title, desc }) {
      return h(
        'div',
        {
          style: {
            border: `1px dashed ${C.line}`,
            borderRadius: 10,
            padding: '24px 16px',
            textAlign: 'center',
            color: C.text2,
            background: C.panel,
          },
        },
        h('div', { style: { fontSize: 13, fontWeight: 600, color: C.text, marginBottom: 4 } }, title),
        h('div', { style: { fontSize: 11.5, lineHeight: 1.7 } }, desc)
      )
    }

    function Skeleton() {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 0' } },
        [0, 1, 2].map((i) =>
          h('div', { key: i, style: { height: 34, borderRadius: 8, background: C.panel, border: `1px solid ${C.line2}` } })
        )
      )
    }

    function IconSkill(props) {
      const size = (props && props.size) || 18
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M10 3l2.3 2.3L10 7.6 7.7 5.3 10 3z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
        h('path', { d: 'M5.3 7.7L7.6 10l-2.3 2.3L3 10l2.3-2.3z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round', opacity: 0.75 }),
        h('path', { d: 'M14.7 7.7L17 10l-2.3 2.3L12.4 10l2.3-2.3z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round', opacity: 0.75 }),
        h('path', { d: 'M10 12.4l2.3 2.3L10 17l-2.3-2.3L10 12.4z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round', opacity: 0.55 })
      )
    }

    function IconChevron({ open }) {
      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 18,
            height: 18,
            color: C.text2,
            transform: open ? 'rotate(90deg)' : 'none',
            transition: 'transform .15s',
            flex: 'none',
          },
        },
        h(
          'svg',
          { width: 11, height: 11, viewBox: '0 0 10 10', fill: 'none', 'aria-hidden': 'true' },
          h('path', { d: 'M3.5 1.5L7 5l-3.5 3.5', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' })
        )
      )
    }

    function IconChevronDown({ size = 16 }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M4 6.5L8 10.5l4-4', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' })
      )
    }

    function IconSearch({ size = 14 }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('circle', { cx: 7, cy: 7, r: 4.6, stroke: 'currentColor', strokeWidth: 1.4 }),
        h('path', { d: 'M10.6 10.6L14 14', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' })
      )
    }

    // ---------------- 卡片状态 ----------------
    function Badge() {
      const [counts, setCounts] = useState(null)
      const [failed, setFailed] = useState(false)
      useEffect(() => {
        let alive = true
        const run = async () => {
          try {
            const [skills, mcp] = await Promise.all([
              getJson('/catalog?layer=global'),
              getJson('/mcp/catalog?layer=global'),
            ])
            if (!alive) return
            setCounts({ skills: countSkills(skills.tree), mcp: (mcp.servers || []).length })
            setFailed(false)
          } catch {
            if (alive) setFailed(true)
          }
        }
        run()
        const t = setInterval(run, 30000)
        return () => {
          alive = false
          clearInterval(t)
        }
      }, [])
      if (failed) return h(Pill, { tone: 'warn' }, '未启用')
      if (!counts) return h(Pill, { tone: '' }, '读取中…')
      return h(Pill, { tone: 'ok' }, `${counts.skills} 技能 · ${counts.mcp} 连接`)
    }

    // ---------------- 二级页 ----------------
    function SkillHubPage(props) {
      const ctx = props && props.ctx
      const session = useSessionContext(ctx)
      const folder = session.folder || ''
      const sessionId = session.sessionId || ''

      const [tab, setTab] = useState('skills')
      const [layer, setLayer] = useState('global')
      const [query, setQuery] = useState('')
      const [skills, setSkills] = useState(null)
      const [mcp, setMcp] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [expanded, setExpanded] = useState({})
      const [collections, setCollections] = useState(loadCollections)
      const [composer, setComposer] = useState(null)
      const [external, setExternal] = useState([])
      const [addSkill, setAddSkill] = useState(null)
      const [addMcp, setAddMcp] = useState(null)
      const [saving, setSaving] = useState(false)
      const generation = useRef(0)

      const layerReady =
        layer === 'global' || (layer === 'project' && folder !== '') || (layer === 'session' && sessionId !== '')

      const scope = useMemo(
        () => Object.assign({}, sessionId ? { sessionId } : {}, folder ? { folder } : {}),
        [sessionId, folder]
      )

      const load = useCallback(async () => {
        const current = ++generation.current
        setLoading(true)
        setError(null)
        try {
          const params = new URLSearchParams()
          params.set('layer', layer)
          if (folder !== '') params.set('folder', folder)
          if (sessionId !== '') params.set('sessionId', sessionId)
          const qs = params.toString()
          const [skillData, mcpData] = await Promise.all([
            getJson(`/catalog?${qs}`),
            getJson(`/mcp/catalog?${qs}`),
          ])
          if (current !== generation.current) return
          setSkills(normalizeSkillCatalog(skillData))
          setMcp(normalizeMcpCatalog(mcpData))
          setExternal(Array.isArray(skillData.external) ? skillData.external : [])
        } catch (e) {
          if (current !== generation.current) return
          setError(e.message || String(e))
        } finally {
          if (current === generation.current) setLoading(false)
        }
      }, [layer, folder, sessionId])

      useEffect(() => {
        load()
      }, [load])

      useEffect(() => {
        if (layer !== 'global' && !layerReady) setLayer('global')
      }, [layer, layerReady])

      useEffect(() => {
        if (!notice) return undefined
        const t = setTimeout(() => setNotice(null), 2600)
        return () => clearTimeout(t)
      }, [notice])

      const persistCollections = useCallback((next) => {
        try {
          saveCollections(next)
          setCollections(next)
          return true
        } catch (e) {
          setError(`组合未保存：${e.message || String(e)}`)
          return false
        }
      }, [])

      const toggleSkills = useCallback(
        async (ids, on) => {
          if (busy || !layerReady || !ids || ids.length === 0) return
          setBusy(true)
          setError(null)
          try {
            const data = await postJson('/toggle', Object.assign({ layer, kind: 'ids', ids, on }, scope))
            setSkills(normalizeSkillCatalog(data))
            setNotice(on ? '已开启所选技能' : '已关闭所选技能')
            notifyChanged(layer)
            refreshAutocomplete()
          } catch (e) {
            setError(e.message || String(e))
          } finally {
            setBusy(false)
          }
        },
        [busy, layer, layerReady, scope]
      )

      const toggleAllSkills = useCallback(
        async (on) => {
          if (busy || !layerReady) return
          setBusy(true)
          setError(null)
          try {
            const data = await postJson('/toggle', Object.assign({ layer, kind: 'all', on }, scope))
            setSkills(normalizeSkillCatalog(data))
            setNotice(on ? '已开启全部技能' : '已关闭全部技能')
            notifyChanged(layer)
            refreshAutocomplete()
          } catch (e) {
            setError(e.message || String(e))
          } finally {
            setBusy(false)
          }
        },
        [busy, layer, layerReady, scope]
      )

      const toggleMcp = useCallback(
        async (servers, on) => {
          if (busy || !layerReady || !servers || servers.length === 0) return
          setBusy(true)
          setError(null)
          try {
            let latest = null
            for (const server of servers) {
              latest = await postJson('/mcp/toggle', Object.assign({ layer, server, on }, scope))
            }
            if (latest) setMcp(normalizeMcpCatalog(latest))
            setNotice(on ? '已开启所选连接器' : '已关闭所选连接器')
            notifyChanged(layer)
          } catch (e) {
            setError(e.message || String(e))
          } finally {
            setBusy(false)
          }
        },
        [busy, layer, layerReady, scope]
      )

      const toggleAllMcp = useCallback(
        async (on) => {
          const servers = (mcp && mcp.servers) || []
          const names = servers
            .filter((s) => (on ? s.supported : s.supported || s.gate === 'off'))
            .map((s) => s.name)
          await toggleMcp(names, on)
        },
        [mcp, toggleMcp]
      )

      const removeSkill = useCallback(
        async (skill) => {
          if (busy || !skill) return
          const where = skill.directory || skill.path || ''
          if (!window.confirm(`删除技能「${skill.name}」？\n\n${where}\n\n会从磁盘移除，无法撤销。`)) return
          setBusy(true)
          setError(null)
          try {
            const data = await postJson('/skill/delete', { id: skill.id })
            setSkills(normalizeSkillCatalog(data))
            setNotice(`已删除技能「${skill.name}」`)
            notifyChanged(layer)
            refreshAutocomplete()
            load()
          } catch (e) {
            setError(e.message || String(e))
          } finally {
            setBusy(false)
          }
        },
        [busy, layer, load]
      )

      const removeMcp = useCallback(
        async (server) => {
          if (busy || !server) return
          if (!window.confirm(`删除 MCP 连接器「${server.name}」？\n\n会从 DSH 的 MCP 配置中移除。`)) return
          setBusy(true)
          setError(null)
          try {
            await postJson('/mcp/delete', { name: server.name })
            setNotice(`已删除连接器「${server.name}」`)
            notifyChanged(layer)
            await load()
          } catch (e) {
            setError(e.message || String(e))
          } finally {
            setBusy(false)
          }
        },
        [busy, layer, load]
      )

      const submitSkill = useCallback(async () => {
        if (!addSkill || saving) return
        setSaving(true)
        setError(null)
        try {
          if (addSkill.mode === 'import') {
            if (!addSkill.path.trim()) throw new Error('请填写技能目录路径')
            await postJson('/install', { sourceDir: addSkill.path.trim(), home: addSkill.home })
          } else {
            if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(addSkill.name.trim())) throw new Error('技能名称仅允许小写字母、数字和单个连字符')
            if (!addSkill.description.trim() || !addSkill.content.trim()) throw new Error('请填写技能描述和正文')
            await postJson('/skill/create', {
              name: addSkill.name.trim(),
              description: addSkill.description.trim(),
              content: addSkill.content,
              home: addSkill.home,
            })
          }
          setNotice(addSkill.mode === 'import' ? '已导入技能目录' : `已创建技能「${addSkill.name.trim()}」`)
          setAddSkill(null)
          notifyChanged(layer)
          refreshAutocomplete()
          await load()
        } catch (e) {
          setError(e.message || String(e))
        } finally {
          setSaving(false)
        }
      }, [addSkill, saving, layer, load])

      const submitMcp = useCallback(async () => {
        if (!addMcp || saving) return
        setSaving(true)
        setError(null)
        try {
          if (!/^[A-Za-z0-9_-]{1,32}$/.test(addMcp.name.trim())) throw new Error('MCP 名称需要 1–32 位字母、数字、下划线或连字符')
          if (((mcp && mcp.servers) || []).some((server) => server.name === addMcp.name.trim()) || ((mcp && mcp.configured) || []).includes(addMcp.name.trim())) throw new Error('同名 MCP 已存在，请更换名称，避免覆盖配置')
          const body = { name: addMcp.name.trim(), transport: addMcp.transport, enabled: true }
          if (addMcp.transport === 'stdio') {
            if (!addMcp.command.trim()) throw new Error('请填写启动命令')
            body.command = addMcp.command.trim()
            body.args = parseArgsText(addMcp.args)
            body.env = parseEnvText(addMcp.env)
          } else {
            let endpoint
            try { endpoint = new URL(addMcp.url.trim()) } catch { throw new Error('请填写有效的 HTTP URL') }
            if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('MCP URL 仅支持 http 或 https')
            body.url = addMcp.url.trim()
            body.headers = parseHeadersText(addMcp.headers)
          }
          await postJson('/mcp/add', body)
          setNotice(`已把连接器「${body.name}」写入 MCP 配置`)
          setAddMcp(null)
          notifyChanged(layer)
          await load()
        } catch (e) {
          setError(e.message || String(e))
        } finally {
          setSaving(false)
        }
      }, [addMcp, saving, layer, load, mcp])

      const allSkills = useMemo(() => (skills ? collectSkills(skills.tree) : []), [skills])
      const extraSkills = useMemo(() => externalRows(external, allSkills), [external, allSkills])
      const skillGateById = useMemo(() => {
        const map = new Map()
        for (const skill of allSkills) map.set(skill.id, skill.gate)
        return map
      }, [allSkills])
      const mcpGateByName = useMemo(() => {
        const map = new Map()
        for (const server of (mcp && mcp.servers) || []) map.set(server.name, server.gate)
        return map
      }, [mcp])

      const q = query.trim().toLowerCase()

      const skillsTree = useMemo(() => (skills ? (q ? filterTree(skills.tree, q) : skills.tree) : []), [skills, q])
      const mcpServers = useMemo(
        () => ((mcp && mcp.servers) || []).filter((s) => !q || String(s.name).toLowerCase().indexOf(q) >= 0),
        [mcp, q]
      )
      const mcpGroups = useMemo(() => groupServers(mcpServers), [mcpServers])
      const configuredMcp = useMemo(() => new Set(mcp && Array.isArray(mcp.configured) ? mcp.configured : []), [mcp])

      const toggleNodeOpen = useCallback((key) => {
        setExpanded((current) => Object.assign({}, current, { [key]: !(current[key] ?? true) }))
      }, [])

      const renderDelete = (name, onClick, label = '删除') =>
        h(
          'button',
          {
            type: 'button',
            title: `删除 ${name}`,
            'aria-label': `删除 ${name}`,
            disabled: busy,
            onClick: (e) => {
              e.stopPropagation()
              if (!busy) onClick()
            },
            style: {
              border: 'none',
              background: 'transparent',
              color: C.err,
              fontSize: 11.5,
              lineHeight: '18px',
              padding: '0 3px',
              whiteSpace: 'nowrap',
              cursor: busy ? 'not-allowed' : 'pointer',
              opacity: busy ? 0.4 : 0.85,
            },
          },
          label
        )

      const moveOut = (skill, collection) => {
        const next = collection
          ? withoutMember(collections, 'skills', collection.id, skill.id)
          : { ...collections, ungrouped: [...new Set([...(collections.ungrouped || []), skill.id])] }
        if (persistCollections(next)) {
          setNotice(`已将「${skill.name}」移出分组，技能文件与开关状态不变`)
          if (collection) setComposer((current) => current?.kind === 'skills' && current.editId === collection.id
            ? { ...current, members: current.members.filter((id) => id !== skill.id) } : current)
        }
      }

      const renderMoveOut = (skill, collection) => h(Btn, {
        small: true, disabled: busy || saving,
        onClick: () => moveOut(skill, collection),
      }, '移出分组')

      const renderSkillLeaf = (skill, depth, label, collection) =>
        h(
          'div',
          {
            key: `skill:${skill.id}`,
            style: {
              display: 'grid',
              gridTemplateColumns: 'minmax(0,1fr) auto auto',
              alignItems: 'center',
              gap: 8,
              minHeight: 30,
              padding: `3px 6px 3px ${10 + depth * 16}px`,
              borderRadius: 7,
            },
          },
          h(
            'div',
            { style: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 } },
            h('span', { style: { width: 5, height: 5, borderRadius: 999, background: C.text2, opacity: 0.6, flex: 'none' } }),
            h(
              'span',
              {
                title: skill.path,
                style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5, color: C.text },
              },
              label || skill.name
            ),
            skill.collision ? h(Pill, { tone: 'warn' }, '冲突') : null
          ),
          h(Switch, {
            state: skill.gate,
            disabled: !layerReady || busy,
            label: `${skill.name}：${skill.gate === 'on' ? '开启' : '关闭'}`,
            onChange: (on) => toggleSkills([skill.id], on),
          }),
          h('div', { style: { display: 'flex', gap: 7, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' } },
            collection || categoryOf(skill).id !== 'other' ? renderMoveOut(skill, collection) : null,
            renderDelete(`技能 ${skill.name}`, () => removeSkill(skill), '删除技能')
          )
        )

      const renderExternalLeaf = (skill, depth) =>
        h(
          'div',
          {
            key: skill.id,
            style: {
              display: 'grid',
              gridTemplateColumns: 'minmax(0,1fr) auto',
              alignItems: 'center',
              gap: 8,
              minHeight: 30,
              padding: `3px 6px 3px ${10 + depth * 16}px`,
              borderRadius: 7,
            },
          },
          h(
            'div',
            { style: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 } },
            h('span', { style: { width: 5, height: 5, borderRadius: 999, background: C.primary, opacity: 0.55, flex: 'none' } }),
            h(
              'span',
              {
                title: skill.description,
                style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5, color: C.text },
              },
              skill.name
            )
          ),
          h('div', { style: { display: 'flex', gap: 7, alignItems: 'center', flexWrap: 'wrap' } },
            !skill.officialSystem && categoryOf(skill).id !== 'other' ? renderMoveOut(skill) : null,
            h('span', { title: `由 ${skill.provider || '插件'} 提供，无法在这里开关或删除` },
              h(Pill, { tone: '' }, skill.provider || '插件')
            )
          )
        )

      const renderSkillNode = (node, depth, key) => {
        if (!node) return null
        if (node.kind === 'broken') {
          return h(
            'div',
            {
              key: `broken:${node.path || key}`,
              style: {
                padding: `5px 6px 5px ${10 + depth * 16}px`,
                fontSize: 12,
                color: C.warn,
                lineHeight: 1.6,
              },
            },
            `${node.name || '未知技能'} · ${node.reason && node.reason.kind ? node.reason.kind : '无法读取'}`
          )
        }
        if (node.kind === 'root-skill') return renderSkillLeaf(node, depth)
        const leaf = soleSkill(node)
        if (leaf) return renderSkillLeaf(leaf, depth, node.name)

        const ids = nodeSkillIds(node)
        const gate = gateOfSkills([node])
        const openKey = node.path || key
        const open = q !== '' || (expanded[openKey] ?? true)
        const count = ids.length
        const children = node.children || []

        return h(
          'div',
          { key: `group:${openKey}` },
          h(
            'div',
            {
              style: {
                display: 'grid',
                gridTemplateColumns: '18px minmax(0,1fr) auto auto',
                alignItems: 'center',
                gap: 6,
                minHeight: 32,
                padding: `3px 6px 3px ${6 + depth * 16}px`,
                borderRadius: 7,
              },
            },
            h(
              'button',
              {
                type: 'button',
                onClick: () => toggleNodeOpen(openKey),
                'aria-expanded': open,
                'aria-label': open ? '收起' : '展开',
                style: { border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', display: 'inline-flex' },
              },
              h(IconChevron, { open })
            ),
            h(
              'div',
              { style: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 7 } },
              h(
                'span',
                {
                  title: node.path,
                  style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5, fontWeight: 600, color: C.text },
                },
                node.name
              ),
              h(Pill, { tone: '' }, `${count} 项`)
            ),
            h(Switch, {
              state: gate,
              disabled: !layerReady || busy || ids.length === 0,
              label: `${node.name}：${gate === 'on' ? '开启' : gate === 'mixed' ? '部分开启' : '关闭'}`,
              onChange: (on) => toggleSkills(ids, on),
            }),
            h('span')
          ),
          open
            ? h(
                'div',
                null,
                (children.length ? children : node.children || []).map((child, i) =>
                  renderSkillNode(child, depth + 1, `${openKey}/${i}`)
                )
              )
            : null
        )
      }

      const renderCategoryGroups = () => {
        const visible = categorySkills(allSkills.concat(extraSkills), collections).filter((skill) => matchesSkill(skill, q))
        const groups = groupByCategory(visible)
        if (groups.length === 0) {
          return h(Empty, { title: q ? '没有匹配的未分组技能' : '技能均已归入上方组合', desc: q ? '请查看上方组合的搜索结果，或换个关键词。' : '展开组合查看成员；移出分组后会显示在「未分组」。' })
        }
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 } },
          groups.map(({ category, skills: list }) => {
            const managed = list.filter((skill) => !skill.external)
            const ids = managed.map((skill) => skill.id)
            const gate = gateOfGates(managed.map((skill) => skill.gate))
            const openKey = `cat:${category.id}`
            const open = q !== '' || (expanded[openKey] ?? true)
            return h(
              'section',
              { key: openKey, style: { marginBottom: 4 } },
              h(
                'div',
                {
                  style: {
                    display: 'grid',
                    gridTemplateColumns: '18px minmax(0,1fr) auto',
                    alignItems: 'center',
                    gap: 6,
                    minHeight: 32,
                    padding: '3px 6px',
                    borderRadius: 7,
                    background: C.panel,
                  },
                },
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => toggleNodeOpen(openKey),
                    'aria-expanded': open,
                    'aria-label': open ? '收起' : '展开',
                    style: { border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', display: 'inline-flex' },
                  },
                  h(IconChevron, { open })
                ),
                h(
                  'div',
                  { style: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 7 } },
                  h('span', { style: { fontSize: 12.5, fontWeight: 600, color: C.text } }, category.label),
                  h(Pill, { tone: '' }, `${list.length} 项`)
                ),
                ids.length === 0
                  ? null
                  : h(Switch, {
                      state: gate,
                      disabled: !layerReady || busy,
                      label: `${category.label}：批量开关`,
                      onChange: (on) => toggleSkills(ids, on),
                    })
              ),
              open
                ? h(
                    'div',
                    { style: { marginTop: 2 } },
                    list.map((skill) => (skill.external ? renderExternalLeaf(skill, 1) : renderSkillLeaf(skill, 1)))
                  )
                : null
            )
          })
        )
      }

      const renderDirectoryGroups = () => {
        if (skillsTree.length === 0) {
          return h(Empty, { title: '没有匹配的技能', desc: '换个关键词。' })
        }
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 2, marginTop: 4 } },
          skillsTree.map((home) => {
            const ids = collectSkills(home.children).map((s) => s.id)
            if (!ids.length) return null
            const openKey = `home:${home.home}`
            const open = q !== '' || (expanded[openKey] ?? true)
            const gate = gateOfSkills(home.children)
            const label = home.home === 'agent' ? 'Agent 目录' : 'DSH 目录'
            return h(
              'section',
              { key: openKey, style: { marginBottom: 6 } },
              h(
                'div',
                {
                  style: {
                    display: 'grid',
                    gridTemplateColumns: '18px minmax(0,1fr) auto',
                    alignItems: 'center',
                    gap: 6,
                    minHeight: 32,
                    padding: '3px 6px',
                    borderRadius: 7,
                    background: C.panel,
                  },
                },
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => toggleNodeOpen(openKey),
                    'aria-expanded': open,
                    'aria-label': open ? '收起' : '展开',
                    style: { border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', display: 'inline-flex' },
                  },
                  h(IconChevron, { open })
                ),
                h(
                  'div',
                  { style: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 7 } },
                  h('span', { title: home.path, style: { fontSize: 12.5, fontWeight: 600, color: C.text } }, label),
                  h(Pill, { tone: '' }, `${ids.length} 项`)
                ),
                h(Switch, {
                  state: gate,
                  disabled: !layerReady || busy || ids.length === 0,
                  label: `${label}：批量开关`,
                  onChange: (on) => toggleSkills(ids, on),
                })
              ),
              open
                ? h(
                    'div',
                    { style: { marginTop: 2 } },
                    home.children.map((node, i) => renderSkillNode(node, 1, `${openKey}/${i}`))
                  )
                : null
            )
          })
        )
      }

      const renderCollectionRow = (kind, collection) => {
        if (!collection) return null
        const members = Array.isArray(collection.members) ? collection.members : []
        const clean = uniqueMembers(members, kind, allSkills)
        const duplicates = members.length - clean.length
        const gate =
          kind === 'skills'
            ? gateOfGates(clean.map((id) => skillGateById.get(id)))
            : gateOfGates(clean.map((name) => mcpGateByName.get(name)))
        const present =
          kind === 'skills' ? clean.filter((id) => skillGateById.has(id)) : clean.filter((name) => mcpGateByName.has(name))
        const missing = clean.length - present.length
        const openKey = `collection:${kind}:${collection.id}`
        const open = q !== '' || (expanded[openKey] ?? true)
        const rows = kind === 'skills' ? allSkills : ((mcp && mcp.servers) || [])
        const byId = new Map(rows.map((row) => [kind === 'skills' ? row.id : row.name, row]))
        const visibleMembers = clean.filter((id) => !q || String(collection.name).toLowerCase().includes(q) ||
          (kind === 'skills' ? matchesSkill(byId.get(id) || { name: id }, q) : id.toLowerCase().includes(q)))
        if (q && !visibleMembers.length && !String(collection.name).toLowerCase().includes(q)) return null
        return h(
          'section',
          { key: openKey, style: { marginBottom: 8 } },
          h(
          'div',
          {
            style: {
              display: 'grid',
              gridTemplateColumns: 'minmax(0,1fr) auto auto',
              alignItems: 'center',
              gap: 8,
              minHeight: 32,
              padding: '4px 7px',
              border: `1px solid ${C.line2}`,
              borderRadius: 8,
              background: C.panel,
              marginBottom: 5,
            },
          },
          h(
            'div',
            { style: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 7 } },
            h('button', {
              type: 'button', onClick: () => toggleNodeOpen(openKey),
              'aria-expanded': open, 'aria-label': `${open ? '收起' : '展开'}组合 ${collection.name || '未命名组合'}`,
              style: { display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, padding: 0, border: 'none', color: C.text, background: 'transparent', cursor: 'pointer', font: 'inherit' },
            },
              h(IconChevron, { open }),
              h('span', { style: { fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, collection.name || '未命名组合')
            ),
            h(Pill, { tone: '' }, `${clean.length} 项`),
            duplicates > 0 ? h(Pill, { tone: 'warn' }, `重复 ${duplicates}`) : null,
            missing > 0 ? h(Pill, { tone: 'warn' }, `缺失 ${missing}`) : null
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 3, flexWrap: 'wrap', justifyContent: 'flex-end' } },
            duplicates > 0 ? h(Btn, {
              small: true,
              onClick: () => {
                const next = { ...collections, [kind]: collections[kind].map((row) => row.id === collection.id ? { ...row, members: clean } : row) }
                if (persistCollections(next)) setNotice(`已从「${collection.name}」剔出 ${duplicates} 个重复项`)
              },
            }, '剔出重复') : null,
            h(Btn, {
              small: true,
              onClick: () =>
                setComposer({
                  kind,
                  editId: collection.id,
                  name: collection.name || '',
                  members: members.slice(),
                }),
            }, '编辑'),
            h(Btn, {
              small: true,
              onClick: () => {
                if (!window.confirm(`删除组合「${collection.name || '未命名组合'}」？\n\n仅删除分组，技能文件和 MCP 配置保留。`)) return
                const next = Object.assign({}, collections, {
                  [kind]: (collections[kind] || []).filter((c) => c.id !== collection.id),
                })
                if (kind === 'skills') next.ungrouped = [...new Set([...(collections.ungrouped || []), ...members])]
                persistCollections(next)
              },
            }, '删除组合')
          ),
          h(Switch, {
            state: gate,
            disabled: !layerReady || busy || present.length === 0,
            label: `${collection.name || '组合'}：批量开关`,
            onChange: (on) =>
              kind === 'skills' ? toggleSkills(present, on) : toggleMcp(present, on),
          })
          ),
          open ? h('div', { style: { padding: '2px 0 4px 12px', borderLeft: `1px solid ${C.line2}` } },
            visibleMembers.length === 0 ? h('div', { style: { color: C.text2, fontSize: 12, padding: 8 } }, '组合暂无成员，点「编辑」添加。') :
            visibleMembers.map((id) => {
              const member = byId.get(id)
              if (kind === 'skills' && member) return renderSkillLeaf(member, 1, undefined, collection)
              return h('div', { key: id, style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', padding: '5px 8px' } },
                h('span', { style: { flex: 1, minWidth: 100, overflowWrap: 'anywhere', fontSize: 12, color: member ? C.text : C.warn } }, member ? id : `缺失：${id}`),
                member ? h(Switch, { state: member.gate, disabled: busy || !layerReady || (!member.supported && member.gate === 'on'), label: `${id}：开关`, onChange: (on) => toggleMcp([id], on) }) : null,
                h(Btn, { small: true, disabled: busy || saving, onClick: () => {
                  if (persistCollections(withoutMember(collections, kind, collection.id, id))) setNotice('已移出组合，原资源保留')
                } }, '移出分组'),
                kind === 'mcp' && member && configuredMcp.has(id) ? renderDelete(id, () => removeMcp(member), '删除连接器') : null
              )
            })
          ) : null
        )
      }

      const renderComposer = (kind) => {
        if (!composer || composer.kind !== kind) return null
        const pool =
          kind === 'skills'
            ? allSkills.map((s) => ({ id: s.id, label: s.name, detail: `${s.home} · ${s.path || s.id}` }))
            : ((mcp && mcp.servers) || []).map((s) => ({ id: s.name, label: s.name, detail: `${s.tools} tools` }))
        const byId = new Map(pool.map((item) => [item.id, item]))
        const cleaned = uniqueMembers(composer.members, kind, allSkills)
        const duplicates = composer.members.length - cleaned.length
        const missing = cleaned.filter((id) => !byId.has(id))
        const memberQuery = (composer.query || '').trim().toLowerCase()
        const candidates = pool.filter((item) => `${item.label} ${item.detail}`.toLowerCase().includes(memberQuery))
        return h(
          'div',
          {
            style: {
              border: `1px solid ${C.line}`,
              borderRadius: 9,
              background: C.card,
              padding: '10px 11px',
              marginBottom: 8,
            },
          },
          h('div', { style: { fontSize: 12.5, fontWeight: 600, marginBottom: 8 } }, composer.editId ? '编辑组合' : '新建组合'),
          h('input', {
            value: composer.name,
            'aria-label': '组合名称',
            onChange: (e) => setComposer(Object.assign({}, composer, { name: e.target.value })),
            placeholder: '组合名称，例如：浏览器工具',
            style: {
              width: '100%',
              boxSizing: 'border-box',
              height: 30,
              padding: '0 9px',
              marginBottom: 8,
              borderRadius: 7,
              border: `1px solid ${C.line}`,
              background: C.panel,
              color: C.text,
              outline: 'none',
              fontSize: 12.5,
              fontFamily: 'inherit',
            },
          }),
          h('div', { style: { fontSize: 11.5, color: C.text2, marginBottom: 8 } },
            `已选 ${cleaned.length} 项。移出仅修改本组合；选择同名项会替换旧来源，保存去重时保留先选项。`),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 } },
            h(Btn, { small: true, disabled: duplicates === 0, onClick: () => setComposer({ ...composer, members: cleaned }) }, `剔出重复 (${duplicates})`),
            h(Btn, { small: true, disabled: missing.length === 0, onClick: () => setComposer({ ...composer, members: cleaned.filter((id) => byId.has(id)) }) }, `移除缺失 (${missing.length})`)
          ),
          h('div', { style: { maxHeight: 150, overflow: 'auto', marginBottom: 8 } },
            Array.from(new Set(composer.members)).map((id) => {
              const item = byId.get(id)
              return h('div', { key: id, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0' } },
                h('span', { title: item ? item.detail : id, style: { flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontSize: 12, color: item ? C.text : C.warn } }, item ? `${item.label} · ${item.detail}` : `缺失：${id}`),
                h(Btn, { small: true, onClick: () => setComposer({ ...composer, members: composer.members.filter((member) => member !== id) }) }, '移出')
              )
            })
          ),
          h(TextInput, { value: composer.query || '', placeholder: '搜索可添加成员的名称或路径', onChange: (value) => setComposer({ ...composer, query: value }) }),
          h(
            'div',
            { style: { maxHeight: 220, overflow: 'auto', border: `1px solid ${C.line2}`, borderRadius: 7, padding: '4px 6px', marginBottom: 8 } },
            candidates.length === 0
              ? h('div', { style: { fontSize: 12, color: C.text2, padding: 6 } }, loading ? '正在加载可选项…' : '暂无匹配的可选项')
              : candidates.map((item) =>
                  h(
                    'label',
                    {
                      key: item.id,
                      style: { display: 'flex', alignItems: 'center', gap: 7, padding: '4px 3px', fontSize: 12.5, cursor: 'pointer' },
                    },
                    h('input', {
                      type: 'checkbox',
                      checked: composer.members.indexOf(item.id) >= 0,
                      onChange: (e) => {
                        const members = e.target.checked
                          ? selectMember(composer.members, item.id, kind, allSkills)
                          : composer.members.filter((x) => x !== item.id)
                        setComposer(Object.assign({}, composer, { members }))
                      },
                    }),
                    h('span', { title: item.detail, style: { minWidth: 0, overflowWrap: 'anywhere' } },
                      h('span', null, item.label),
                      h('small', { style: { display: 'block', color: C.text2, fontSize: 11 } }, item.detail)
                    )
                  )
                )
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 6, justifyContent: 'flex-end' } },
            h(Btn, { small: true, onClick: () => setComposer(null) }, '取消'),
            h(
              Btn,
              {
                small: true,
                primary: true,
                onClick: () => {
                  const name = composer.name.trim() || `组合 ${(collections[kind] || []).length + 1}`
                  const next = Object.assign({}, collections)
                  const list = (collections[kind] || []).slice()
                  if (composer.editId) {
                    const at = list.findIndex((c) => c.id === composer.editId)
                    if (at < 0) { setError('该组合已被删除，请取消编辑后重新创建'); return }
                    list[at] = Object.assign({}, list[at], { name, members: cleaned })
                  } else {
                    list.push({ id: `${kind}-${Date.now()}`, name, members: cleaned })
                  }
                  next[kind] = list
                  if (kind === 'skills') {
                    const previous = (collections.skills || []).find((row) => row.id === composer.editId)?.members || []
                    const removed = previous.filter((id) => !cleaned.includes(id))
                    next.ungrouped = [...new Set([...(collections.ungrouped || []), ...removed])].filter((id) => !cleaned.includes(id))
                  }
                  if (persistCollections(next)) {
                    setExpanded((current) => ({ ...current, [`collection:${kind}:${composer.editId || list[list.length - 1].id}`]: true }))
                    setNotice(`已保存组合「${name}」${duplicates ? `，剔出 ${duplicates} 个重复项` : ''}`)
                    setComposer(null)
                  }
                },
              },
              '保存'
            )
          )
        )
      }

      const formBox = {
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        border: `1px solid ${C.line}`,
        borderRadius: 9,
        background: C.card,
        padding: '10px 11px',
        marginBottom: 8,
      }

      const formTitle = (title, right) =>
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12.5, fontWeight: 600, color: C.text } }, title),
          h('span', { style: { flex: 1 } }),
          right
        )

      const renderAddSkill = () => {
        if (!addSkill) return null
        const create = addSkill.mode !== 'import'
        const update = (patch) => setAddSkill(Object.assign({}, addSkill, patch))
        return h(
          'div',
          { style: formBox },
          formTitle(
            '添加技能',
            h(Segmented, {
              value: addSkill.mode,
              onChange: (mode) => update({ mode }),
              options: [
                { id: 'create', label: '新建技能' },
                { id: 'import', label: '导入目录' },
              ],
            })
          ),
          h('div', { style: { fontSize: 11.5, color: C.text2 } }, '写入所选本机技能目录；上方作用范围只控制开关，不限制新增文件的可见范围。'),
          create
            ? [
                h(
                  Field,
                  { key: 'name', label: '名称', hint: '小写字母、数字与连字符，例如 my-skill' },
                  h(TextInput, { value: addSkill.name, mono: true, placeholder: 'my-skill', onChange: (v) => update({ name: v }) })
                ),
                h(
                  Field,
                  { key: 'description', label: '描述', hint: '一句话说明何时使用，会出现在 / 技能列表里' },
                  h(TextInput, { value: addSkill.description, placeholder: '当用户需要…时使用', onChange: (v) => update({ description: v }) })
                ),
                h(
                  Field,
                  { key: 'content', label: '正文' },
                  h(TextArea, { value: addSkill.content, rows: 6, placeholder: '# 技能说明\n\n具体步骤…', onChange: (v) => update({ content: v }) })
                ),
              ]
            : h(
                Field,
                { key: 'path', label: '目录路径', hint: '该目录下需要已有 SKILL.md' },
                h(TextInput, { value: addSkill.path, mono: true, placeholder: 'D:\\skills\\my-skill', onChange: (v) => update({ path: v }) })
              ),
          h(
            Field,
            { key: 'home', label: '存放位置' },
            h(SelectBox, {
              value: addSkill.home,
              onChange: (v) => update({ home: v }),
              options: [
                { value: 'dsh', label: 'DSH 目录（~/.dsh/skills）' },
                { value: 'agent', label: 'Agent 目录（~/.agents/skills）' },
              ],
            })
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 6, justifyContent: 'flex-end' } },
            h(Btn, { small: true, disabled: saving, onClick: () => setAddSkill(null) }, '取消'),
            h(Btn, { small: true, primary: true, disabled: saving, onClick: submitSkill }, saving ? '保存中…' : create ? '创建' : '导入')
          )
        )
      }

      const renderAddMcp = () => {
        if (!addMcp) return null
        const stdio = addMcp.transport === 'stdio'
        const update = (patch) => setAddMcp(Object.assign({}, addMcp, patch))
        return h(
          'div',
          { style: formBox },
          formTitle(
            '添加 MCP 连接器',
            h(Segmented, {
              value: addMcp.transport,
              onChange: (transport) => update({ transport }),
              options: [
                { id: 'stdio', label: 'stdio' },
                { id: 'streamable-http', label: 'HTTP' },
              ],
            })
          ),
          h('div', { style: { fontSize: 11.5, color: C.text2 } }, '写入当前 profile 的 MCP 配置，保存后将启动连接；上方作用范围只控制工具开关。'),
          h(
            Field,
            { key: 'name', label: '名称', hint: '1-32 位字母、数字、下划线或连字符；工具名为 mcp__<名称>__…' },
            h(TextInput, { value: addMcp.name, mono: true, placeholder: 'filesystem', onChange: (v) => update({ name: v }) })
          ),
          stdio
            ? [
                h(
                  Field,
                  { key: 'command', label: '命令' },
                  h(TextInput, { value: addMcp.command, mono: true, placeholder: 'npx', onChange: (v) => update({ command: v }) })
                ),
                h(
                  Field,
                  { key: 'args', label: '参数', hint: '空格分隔，含空格的参数加引号；也可填写 JSON 字符串数组' },
                  h(TextInput, {
                    value: addMcp.args,
                    mono: true,
                    placeholder: '-y @modelcontextprotocol/server-filesystem D:\\work',
                    onChange: (v) => update({ args: v }),
                  })
                ),
                h(
                  Field,
                  { key: 'env', label: '环境变量', hint: '每行 KEY=VALUE，可留空' },
                  h(TextArea, { value: addMcp.env, rows: 3, placeholder: 'TOKEN=…', onChange: (v) => update({ env: v }) })
                ),
              ]
            : [
                h(
                  Field,
                  { key: 'url', label: 'URL' },
                  h(TextInput, {
                    value: addMcp.url,
                    mono: true,
                    placeholder: 'http://127.0.0.1:3000/mcp',
                    onChange: (v) => update({ url: v }),
                  })
                ),
                h(
                  Field,
                  { key: 'headers', label: '请求头', hint: '每行 KEY=VALUE 或 KEY: VALUE，可留空' },
                  h(TextArea, {
                    value: addMcp.headers,
                    rows: 3,
                    placeholder: 'Authorization=Bearer …',
                    onChange: (v) => update({ headers: v }),
                  })
                ),
              ],
          h(
            'div',
            { style: { display: 'flex', gap: 6, justifyContent: 'flex-end' } },
            h(Btn, { small: true, disabled: saving, onClick: () => setAddMcp(null) }, '取消'),
            h(Btn, { small: true, primary: true, disabled: saving, onClick: submitMcp }, saving ? '保存中…' : '保存')
          )
        )
      }

      return h(
        'div',
        { className: 'skillhub-page', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h('style', null, `.skillhub-page :is(input, textarea, select, button):focus-visible { outline: 2px solid ${C.primary} !important; outline-offset: 2px; }`),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h(Tab, { active: tab === 'skills', onClick: () => setTab('skills') }, `技能 ${skills ? allSkills.length + extraSkills.length : '…'}`),
          h(Tab, { active: tab === 'mcp', onClick: () => setTab('mcp') }, `MCP ${mcp && mcp.servers ? mcp.servers.length : '…'}`),
          h('span', { style: { flex: 1 } }),
          h(Segmented, {
            value: layer,
            onChange: setLayer,
            options: LAYERS.map((item) => ({
              id: item.id,
              label: item.label,
              disabled: item.id === 'project' ? folder === '' : item.id === 'session' ? sessionId === '' : false,
              title:
                item.id === 'project' && folder === ''
                  ? '未检测到当前项目目录'
                  : item.id === 'session' && sessionId === ''
                    ? '未检测到当前打开的对话'
                    : undefined,
            })),
          })
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                height: 30,
                padding: '0 9px',
                minWidth: 180,
                flex: '1 1 200px',
                maxWidth: 320,
                borderRadius: 7,
                border: `1px solid ${C.line}`,
                background: C.panel,
                color: C.text2,
              },
            },
            h(IconSearch, { size: 14 }),
            h('input', {
              value: query,
              onChange: (e) => setQuery(e.target.value),
              placeholder: tab === 'skills' ? '搜索技能…' : '搜索连接器…',
              'aria-label': tab === 'skills' ? '搜索技能' : '搜索连接器',
              style: {
                flex: 1,
                minWidth: 0,
                height: '100%',
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: C.text,
                fontSize: 12.5,
                fontFamily: 'inherit',
              },
            }),
            query
              ? h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => setQuery(''),
                    title: '清空',
                    style: { border: 'none', background: 'transparent', color: C.text2, cursor: 'pointer', fontSize: 14, lineHeight: 1, padding: 0 },
                  },
                  '×'
                )
              : null
          ),
          h('span', { style: { flex: 1 } }),
          h(
            Btn,
            {
              small: true,
              primary: true,
              disabled: busy || saving,
              onClick: () => {
                if (tab === 'skills') setAddSkill(addSkill ? null : Object.assign({}, BLANK_SKILL_FORM))
                else setAddMcp(addMcp ? null : Object.assign({}, BLANK_MCP_FORM))
              },
            },
            tab === 'skills' ? (addSkill ? '收起添加' : '手动添加 Skill') : addMcp ? '收起添加' : '手动添加 MCP'
          ),
          h(Btn, {
            small: true,
            disabled: busy || !layerReady,
            onClick: () => (tab === 'skills' ? toggleAllSkills(true) : toggleAllMcp(true)),
          }, '全部开启'),
          h(Btn, {
            small: true,
            disabled: busy || !layerReady,
            onClick: () => (tab === 'skills' ? toggleAllSkills(false) : toggleAllMcp(false)),
          }, '全部关闭'),
          h(Btn, { small: true, disabled: busy, onClick: load }, loading ? '刷新中…' : '刷新')
        ),
        !sessionId
          ? h(
              'div',
              { style: { fontSize: 11.5, color: C.text2, lineHeight: 1.7 } },
              '当前没有检测到打开的对话；「本项目」「本对话」暂不可用。切回一个对话后再打开本页即可。'
            )
          : null,
        error
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12,
                  lineHeight: 1.6,
                  color: C.err,
                  border: `1px solid ${C.err}`,
                  background: `color-mix(in srgb, ${C.err} 8%, transparent)`,
                  borderRadius: 8,
                  padding: '7px 10px',
                },
              },
              h('span', { style: { flex: 1 } }, error),
              h(Btn, { small: true, onClick: load }, '重试')
            )
          : null,
        notice
          ? h(
              'div',
              {
                style: {
                  fontSize: 12,
                  lineHeight: 1.6,
                  color: C.ok,
                  border: `1px solid ${C.ok}`,
                  background: `color-mix(in srgb, ${C.ok} 8%, transparent)`,
                  borderRadius: 8,
                  padding: '7px 10px',
                },
              },
              notice
            )
          : null,
        h(
          'div',
          { style: { fontSize: 11.5, color: C.text2, lineHeight: 1.7 } },
          `当前作用范围：${layer === 'global' ? '全局' : layer === 'project' ? '本项目' : '本对话'}` +
            (layer !== 'global' && folder ? `（${folder}）` : '') +
            (busy ? ' · 正在保存…' : '')
        ),
        tab === 'skills'
          ? h(
              'div',
              null,
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
                h('span', { style: { fontSize: 12, fontWeight: 600, color: C.text2 } }, '组合'),
                h('span', { style: { flex: 1 } }),
                h(Btn, {
                  small: true,
                  onClick: () => setComposer({ kind: 'skills', editId: null, name: '', members: [] }),
                }, '新建组合')
              ),
              (collections.skills || []).map((c) => renderCollectionRow('skills', c)),
              renderComposer('skills'),
              renderAddSkill(),
              loading && !skills
                ? h(Skeleton, null)
                : error && !skills
                  ? null
                  : !skills || (allSkills.length === 0 && extraSkills.length === 0)
                    ? h(Empty, {
                        title: q ? '没有匹配的技能' : '还没有技能',
                        desc: q ? '换个关键词。' : '点「添加技能」新建技能或导入目录；预设和插件提供的技能也会列在这里。',
                      })
                    : renderCategoryGroups()
            )
          : h(
              'div',
              null,
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
                h('span', { style: { fontSize: 12, fontWeight: 600, color: C.text2 } }, '组合'),
                h('span', { style: { flex: 1 } }),
                h(Btn, {
                  small: true,
                  onClick: () => setComposer({ kind: 'mcp', editId: null, name: '', members: [] }),
                }, '新建组合')
              ),
              (collections.mcp || []).map((c) => renderCollectionRow('mcp', c)),
              renderComposer('mcp'),
              renderAddMcp(),
              loading && !mcp
                ? h(Skeleton, null)
                : error && !mcp
                  ? null
                  : !mcp || mcpServers.length === 0
                    ? h(Empty, {
                        title: q ? '没有匹配的连接器' : '还没有 MCP 连接器',
                        desc: q ? '换个关键词。' : '点「添加连接器」把 stdio 命令或 HTTP 端点写进 DSH 的 MCP 配置。',
                      })
                    : h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 } },
                      mcpGroups.map((group) => {
                        const names = group.servers.map((s) => s.name)
                        const gate = gateOfGates(group.servers.map((s) => s.gate))
                        const openKey = `mcp:${group.prefix}`
                        const open = q !== '' || (expanded[openKey] ?? true)
                        return h(
                          'section',
                          { key: openKey },
                          h(
                            'div',
                            {
                              style: {
                                display: 'grid',
                                gridTemplateColumns: '18px minmax(0,1fr) auto',
                                alignItems: 'center',
                                gap: 6,
                                minHeight: 32,
                                padding: '3px 6px',
                                borderRadius: 7,
                                background: C.panel,
                              },
                            },
                            h(
                              'button',
                              {
                                type: 'button',
                                onClick: () => toggleNodeOpen(openKey),
                                'aria-expanded': open,
                                'aria-label': open ? '收起' : '展开',
                                style: { border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', display: 'inline-flex' },
                              },
                              h(IconChevron, { open })
                            ),
                            h(
                              'div',
                              { style: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 7 } },
                              h('span', { style: { fontSize: 12.5, fontWeight: 600, color: C.text } }, group.prefix === '其他' ? '连接器' : group.prefix),
                              h(Pill, { tone: '' }, `${names.length} 项`)
                            ),
                            h(Switch, {
                              state: gate,
                              disabled: !layerReady || busy,
                              label: `${group.prefix}：批量开关`,
                              onChange: (on) => toggleMcp(names, on),
                            })
                          ),
                          open
                            ? h(
                                'div',
                                { style: { marginTop: 2 } },
                                group.servers.map((server) =>
                                  h(
                                    'div',
                                    {
                                      key: `mcp:${server.name}`,
                                      style: {
                                        display: 'grid',
                                        gridTemplateColumns: 'minmax(0,1fr) auto auto',
                                        alignItems: 'center',
                                        gap: 8,
                                        minHeight: 30,
                                        padding: '3px 6px 3px 30px',
                                        borderRadius: 7,
                                      },
                                    },
                                    h(
                                      'div',
                                      { style: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                                      h('span', { style: { fontSize: 12.5, color: C.text } }, server.name),
                                      h(Pill, { tone: '' }, `${server.tools} tools`),
                                      !server.supported ? h(Pill, { tone: 'warn' }, '不可动态隐藏') : null
                                    ),
                                    h(Switch, {
                                      state: server.gate,
                                      disabled: !layerReady || busy || (!server.supported && server.gate === 'on'),
                                      label: `${server.name}：${server.gate === 'on' ? '开启' : '关闭'}`,
                                      onChange: (on) => toggleMcp([server.name], on),
                                    }),
                                    configuredMcp.has(server.name)
                                      ? renderDelete(server.name, () => removeMcp(server))
                                      : h('span', { style: { width: 1 } })
                                  )
                                )
                              )
                            : null
                        )
                      })
                    )
            ),
        h(
          'div',
          { style: { fontSize: 11, color: C.text2, lineHeight: 1.8, marginTop: 2 } },
          'SkillHub 1.3.1 ·「组合」只保存在本浏览器；移出和去重不会删除技能文件。技能开关写入 ~/.dsh/skillhub，新增或删除 MCP 连接器写入 profile 的 mcp-manager 配置。'
        )
      )
    }

    // ---------------- 输入框「技能」胶囊：本对话即时开关 ----------------
    function SessionSkillPanel({ sessionId, folder, onClose }) {
      const [catalog, setCatalog] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(true)
      const [query, setQuery] = useState('')
      const [busy, setBusy] = useState(false)
      const generation = useRef(0)

      const load = useCallback(async () => {
        const current = ++generation.current
        setLoading(true)
        setError(null)
        try {
          const params = new URLSearchParams()
          params.set('layer', 'session')
          params.set('sessionId', sessionId)
          if (folder) params.set('folder', folder)
          const data = await getJson(`/catalog?${params.toString()}`)
          if (current !== generation.current) return
          setCatalog(normalizeSkillCatalog(data))
        } catch (e) {
          if (current !== generation.current) return
          setError(e.message || String(e))
        } finally {
          if (current === generation.current) setLoading(false)
        }
      }, [sessionId, folder])

      useEffect(() => {
        load()
      }, [load])

      const toggle = useCallback(
        async (ids, on) => {
          if (busy || !ids || ids.length === 0) return
          setBusy(true)
          setError(null)
          try {
            const data = await postJson(
              '/toggle',
              Object.assign({ layer: 'session', kind: 'ids', ids, on, sessionId }, folder ? { folder } : {})
            )
            setCatalog(normalizeSkillCatalog(data))
            notifyChanged('session')
            refreshAutocomplete()
          } catch (e) {
            setError(e.message || String(e))
          } finally {
            setBusy(false)
          }
        },
        [busy, folder, sessionId]
      )

      const all = catalog ? collectSkills(catalog.tree) : []
      const q = query.trim().toLowerCase()
      const visible = q ? all.filter((skill) => matchesSkill(skill, q)) : all
      const groups = groupByCategory(visible)

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0, flex: '1 1 auto', height: '100%' } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { fontSize: 13, fontWeight: 600, color: C.text } }, '本对话技能'),
          h(Pill, { tone: '' }, `${all.length} 项`),
          h('span', { style: { flex: 1 } }),
          h(
            'button',
            {
              type: 'button',
              onClick: onClose,
              title: '关闭',
              'aria-label': '关闭',
              style: {
                border: 'none',
                background: 'transparent',
                color: C.text2,
                cursor: 'pointer',
                fontSize: 16,
                lineHeight: 1,
                padding: '2px 4px',
              },
            },
            '×'
          )
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              height: 28,
              padding: '0 8px',
              border: `1px solid ${C.line}`,
              borderRadius: 7,
              background: C.panel,
              color: C.text2,
            },
          },
          h(IconSearch, { size: 13 }),
          h('input', {
            value: query,
            onChange: (e) => setQuery(e.target.value),
            placeholder: '搜索本对话技能…',
            'aria-label': '搜索本对话技能',
            style: {
              flex: 1,
              minWidth: 0,
              height: '100%',
              border: 'none',
              outline: 'none',
              background: 'transparent',
              color: C.text,
              fontSize: 12,
              fontFamily: 'inherit',
            },
          })
        ),
        error
          ? h(
              'div',
              {
                style: {
                  fontSize: 11.5,
                  lineHeight: 1.6,
                  color: C.err,
                  border: `1px solid ${C.err}`,
                  background: `color-mix(in srgb, ${C.err} 8%, transparent)`,
                  borderRadius: 7,
                  padding: '6px 8px',
                },
              },
              error
            )
          : null,
        h(
          'div',
          {
            style: {
              flex: '1 1 auto',
              minHeight: 0,
              overflowY: 'auto',
              overflowX: 'hidden',
              overscrollBehavior: 'contain',
              paddingRight: 2,
            },
          },
          loading && !catalog
            ? h('div', { style: { fontSize: 12, color: C.text2, padding: 8 } }, '读取中…')
            : groups.length === 0
              ? h('div', { style: { fontSize: 12, color: C.text2, padding: 8 } }, q ? '没有匹配的技能。' : '这个对话暂时没有可用技能。')
              : groups.map(({ category, skills: list }) =>
                  h(
                    'div',
                    { key: category.id, style: { marginBottom: 6 } },
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 4px 3px' } },
                      h('span', { style: { fontSize: 11, fontWeight: 600, color: C.text2 } }, category.label),
                      h('span', { style: { fontSize: 10.5, color: C.text2, opacity: 0.75 } }, String(list.length))
                    ),
                    list.map((skill) =>
                      h(
                        'div',
                        {
                          key: skill.id,
                          style: {
                            display: 'grid',
                            gridTemplateColumns: 'minmax(0,1fr) auto',
                            alignItems: 'center',
                            gap: 8,
                            minHeight: 28,
                            padding: '2px 4px',
                            borderRadius: 6,
                          },
                        },
                        h(
                          'span',
                          {
                            title: skill.description || skill.path,
                            style: {
                              fontSize: 12,
                              color: C.text,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            },
                          },
                          skill.name
                        ),
                        h(Switch, {
                          state: skill.gate,
                          disabled: busy,
                          label: `${skill.name}：${skill.gate === 'on' ? '开启' : '关闭'}`,
                          onChange: (on) => toggle([skill.id], on),
                        })
                      )
                    )
                  )
                )
        ),
        h(
          'div',
          { style: { fontSize: 10.5, color: C.text2, lineHeight: 1.6 } },
          '只影响当前对话；全局值仍由「拓展」里的技能页管理。'
        )
      )
    }

    function SkillChip(props) {
      const sessionId = props.sessionId
      const folder = props.useSessions((list) => (list.byId && props.sessionId && list.byId[props.sessionId] ? list.byId[props.sessionId].cwd : '')) || ''
      SESSION_HINT.sessionId = sessionId || ''
      SESSION_HINT.folder = folder

      const [open, setOpen] = useState(false)
      const [pos, setPos] = useState(null)
      const [hover, setHover] = useState(false)
      const triggerRef = useRef(null)
      const panelRef = useRef(null)

      const place = useCallback(() => {
        const node = triggerRef.current
        if (!node) return
        const rect = node.getBoundingClientRect()
        const width = Math.min(400, window.innerWidth - 24)
        const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))
        const bottom = Math.max(12, window.innerHeight - rect.top + 8)
        setPos({ left, bottom, width, maxHeight: Math.min(560, Math.max(260, rect.top - 24)) })
      }, [])

      useEffect(() => {
        if (!open) return undefined
        place()
        const onPointer = (event) => {
          if (!(event.target instanceof Node)) return
          if (triggerRef.current && triggerRef.current.contains(event.target)) return
          if (panelRef.current && panelRef.current.contains(event.target)) return
          setOpen(false)
        }
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          setOpen(false)
        }
        const onResize = () => place()
        document.addEventListener('pointerdown', onPointer)
        document.addEventListener('keydown', onKey)
        window.addEventListener('resize', onResize)
        return () => {
          document.removeEventListener('pointerdown', onPointer)
          document.removeEventListener('keydown', onKey)
          window.removeEventListener('resize', onResize)
        }
      }, [open, place])

      const panel =
        open && pos
          ? ReactDOM.createPortal(
              h(
                'div',
                {
                  ref: panelRef,
                  role: 'dialog',
                  'aria-label': '本对话技能',
                  style: {
                    position: 'fixed',
                    left: pos.left,
                    bottom: pos.bottom,
                    width: pos.width,
                    maxHeight: pos.maxHeight,
                    zIndex: 1200,
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    boxSizing: 'border-box',
                    padding: '10px 11px',
                    border: `1px solid ${C.line2}`,
                    borderRadius: 10,
                    background: C.panel,
                    boxShadow: '0 10px 30px rgba(0,0,0,.18)',
                    color: C.text,
                  },
                },
                h(SessionSkillPanel, {
                  sessionId,
                  folder,
                  onClose: () => setOpen(false),
                })
              ),
              document.body
            )
          : null

      return h(
        'span',
        { style: { display: 'inline-flex', position: 'relative' } },
        h(
          'button',
          {
            ref: triggerRef,
            type: 'button',
            'aria-expanded': open,
            'aria-haspopup': 'dialog',
            title: '本对话技能开关',
            onClick: () => setOpen((value) => !value),
            onMouseEnter: () => setHover(true),
            onMouseLeave: () => setHover(false),
            style: {
              height: 30,
              minWidth: 0,
              padding: '0 8px 0 7px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              border: '1px solid transparent',
              borderRadius: 8,
              outline: 'none',
              background: open || hover ? 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.14))' : 'transparent',
              color: C.text2,
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 500,
              lineHeight: '20px',
              fontFamily: 'inherit',
              whiteSpace: 'nowrap',
              transition: 'background-color .1s ease, color .1s ease',
            },
          },
          h(IconSkill, { size: 16 }),
          h('span', { style: { whiteSpace: 'nowrap' } }, '技能'),
          h(
            'span',
            {
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flex: 'none',
                color: C.text2,
                opacity: 0.7,
                transform: open ? 'rotate(180deg)' : 'none',
                transition: 'transform .12s ease',
              },
            },
            h(IconChevronDown, { size: 14 })
          )
        ),
        panel
      )
    }

    const ITEM = {
      id: 'skillhub',
      name: { zh: '技能与 MCP', en: 'Skills & MCP' },
      desc: {
        zh: '统一管理本机技能、技能包与 MCP 连接器：分类开关、添加与删除',
        en: 'Manage local skills, skill packs and MCP connectors with category switches, add and delete',
      },
      order: 20,
      pluginName: 'dsh-ext-skillhub',
      icon: IconSkill,
      Badge,
      Page: SkillHubPage,
    }

    function apply(ctx) {
      let timer = null
      let disposeItem = null
      let tries = 0

      try {
        const loader = ctx.get && ctx.get('loader')
        if (loader) {
          const refresher = createSlashRefresh(loader)
          slashRefresher = refresher
          ctx.effect(() => {
            refresher.refresh().catch((error) => {
              console.warn(`[${NS}] 技能补全刷新失败`, error)
            })
            return () => {
              if (slashRefresher === refresher) slashRefresher = null
              refresher.dispose()
            }
          }, `${NS}: autocomplete refresh`)
        }
      } catch (e) {
        console.warn(`[${NS}] 初始化技能补全刷新失败`, e)
      }

      const attach = () => {
        const hub = (ctx.get && ctx.get('extensionHub')) || window.__DSH_EXTENSION_HUB__
        if (hub && typeof hub.register === 'function') {
          disposeItem = hub.register(ITEM)
          return
        }
        if (++tries > 75) {
          console.warn(`[${NS}] 没有找到 extensionHub，卡片未注册`)
          return
        }
        timer = setTimeout(attach, 200)
      }

      ctx.effect(() => {
        attach()
        return () => {
          if (timer) clearTimeout(timer)
          if (typeof disposeItem === 'function') disposeItem()
          disposeItem = null
        }
      }, `${NS}: register card`)

      try {
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'dsh-ext-skillhub',
              order: 40,
              label: () => '技能',
            },
            SkillChip
          )
        )
      } catch (e) {
        console.warn(`[${NS}] 注册输入框技能胶囊失败`, e)
      }
    }

    return { apply, inject: ['slots', 'loader'] }
  },
})
