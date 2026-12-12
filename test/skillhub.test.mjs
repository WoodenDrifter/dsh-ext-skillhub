import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
const host = readFileSync(new URL('../src/host.js', import.meta.url), 'utf8')
// Execute only production pure helpers: no React/DOM mock or preview renderer.
const helpers = client.slice(client.indexOf('    function uniqueMembers('), client.indexOf('    const BLANK_SKILL_FORM'))
const context = vm.createContext({ localStorage: { getItem: () => null, setItem() {} }, COLLECTION_KEY: 'test' })
vm.runInContext(`${helpers}\nthis.api = { uniqueMembers, selectMember, categorySkills, withoutMember, normalizeCollections, loadCollections, saveCollections, parseArgsText }`, context)
const { api } = context
const plain = (value) => JSON.parse(JSON.stringify(value))

test('dedupe exact ids while preserving first order and unknown members', () => {
  assert.deepEqual(plain(api.uniqueMembers(['a', 'b', 'a', '', null, 'gone', 'gone'], 'skills')), ['a', 'b', 'gone'])
})
test('same-name skills in different paths dedupe within one collection only', () => {
  const skills = [{ id: 'a', name: 'one' }, { id: 'b', name: 'one' }, { id: 'c', name: 'two' }]
  assert.deepEqual(plain(api.uniqueMembers(['b', 'a', 'c'], 'skills', skills)), ['b', 'c'])
  assert.deepEqual(plain(api.uniqueMembers(['a'], 'skills', skills)), ['a'])
})
test('explicit same-name source selection replaces old source', () => {
  assert.deepEqual(plain(api.selectMember(['a', 'c'], 'b', 'skills', [{ id: 'a', name: 'same' }, { id: 'b', name: 'same' }, { id: 'c', name: 'other' }])), ['c', 'b'])
})
test('MCP names dedupe without treating skill metadata as MCP aliases', () => {
  assert.deepEqual(plain(api.uniqueMembers(['a', 'b', 'a'], 'mcp', [{ id: 'a', name: 'same' }, { id: 'b', name: 'same' }])), ['a', 'b'])
})
test('legacy collections retain ids, duplicates and missing members until explicit save', () => {
  assert.deepEqual(plain(api.normalizeCollections({ skills: [null, { id: 'old', name: '组合', members: ['a', 'a', 'missing'] }], mcp: 4 })),
    { skills: [{ id: 'old', name: '组合', members: ['a', 'a', 'missing'] }], mcp: [], ungrouped: [] })
})
test('assigned skills and same-name copies do not repeat in automatic categories', () => {
  const skills = [{ id: 'a', name: 'one' }, { id: 'copy', name: 'one' }, { id: 'b', name: 'two' }]
  assert.deepEqual(plain(api.categorySkills(skills, { skills: [{ id: 'group', members: ['a'] }], ungrouped: [] })), [{ id: 'b', name: 'two' }])
})
test('moving out changes only selected membership and marks skill ungrouped', () => {
  const old = { skills: [{ id: 'one', members: ['a', 'b'] }, { id: 'two', members: ['b'] }], mcp: [] }
  const next = api.withoutMember(old, 'skills', 'one', 'a')
  assert.deepEqual(plain(next), { skills: [{ id: 'one', members: ['b'] }, { id: 'two', members: ['b'] }], mcp: [], ungrouped: ['a'] })
  assert.deepEqual(old.skills[0].members, ['a', 'b'])
  assert.deepEqual(plain(api.categorySkills([{ id: 'a', name: 'one' }], next)), [{ id: 'a', name: 'one', forceUngrouped: true }])
})
test('membership in a second group stays visible only in groups after moving out of first', () => {
  const next = api.withoutMember({ skills: [{ id: 'one', members: ['a'] }, { id: 'two', members: ['a'] }] }, 'skills', 'one', 'a')
  assert.deepEqual(plain(api.categorySkills([{ id: 'a', name: 'one' }], next)), [])
})
test('MCP removal leaves skills and ungrouped bookkeeping unchanged', () => {
  const next = api.withoutMember({ skills: [], mcp: [{ id: 'one', members: ['server'] }] }, 'mcp', 'one', 'server')
  assert.deepEqual(plain(next), { skills: [], mcp: [{ id: 'one', members: [] }] })
})
test('malformed storage does not crash page; persistence errors are not swallowed', () => {
  context.localStorage.getItem = () => '{bad json'
  assert.deepEqual(plain(api.loadCollections()), { skills: [], mcp: [] })
  context.localStorage.setItem = () => { throw new Error('quota') }
  assert.throws(() => api.saveCollections({}), /quota/)
})
test('MCP args preserve quoted Windows paths and accept JSON', () => {
  assert.deepEqual(plain(api.parseArgsText('-y server "C:\\My Work"')), ['-y', 'server', 'C:\\My Work'])
  assert.deepEqual(plain(api.parseArgsText('["--arg", "hello world", ""]')), ['--arg', 'hello world', ''])
  assert.deepEqual(plain(api.parseArgsText('--arg ""')), ['--arg', ''])
  assert.throws(() => api.parseArgsText('"unfinished'), /引号/)
  assert.throws(() => api.parseArgsText('[1]'), /字符串数组/)
})

const httpSource = host.slice(host.indexOf('function clientCatalog('), host.indexOf('//#region lib/types/provider.js'))
const httpContext = vm.createContext({ Buffer, URL })
vm.runInContext(`${httpSource}\nthis.api = { mcpEntry, handleSkillHubHttp }`, httpContext)
const http = httpContext.api

test('MCP validation rejects unsafe URLs and invalid argument types', () => {
  assert.throws(() => http.mcpEntry({ name: 'bad/name', transport: 'stdio', command: 'node' }), /MCP name/)
  assert.throws(() => http.mcpEntry({ name: 'one', transport: 'streamable-http', url: 'file:///x' }), /http or https/)
  assert.throws(() => http.mcpEntry({ name: 'one', transport: 'stdio', command: 'node', args: [1] }), /string array/)
  assert.equal(http.mcpEntry({ name: 'one', transport: 'streamable-http', url: 'https://example.test/mcp' }).entry.url, 'https://example.test/mcp')
})

async function request(handler, path, body) {
  let status, payload
  const req = { method: 'POST', url: `/skillhub${path}`, headers: { host: 'localhost' }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) } }
  await handler(req, { writeHead(code) { status = code }, end(data) { payload = JSON.parse(data) } })
  return { status, payload }
}
const catalog = { offered: [], tree: [], collisions: [], broken: [], layer: 'global' }
test('manual skill create invokes existing Host operation and invalidates catalog', async () => {
  let input, invalidated = 0
  const handler = http.handleSkillHubHttp({ createSkill(value) { input = value; return catalog } }, () => invalidated++, () => undefined)
  const result = await request(handler, '/skill/create', { name: 'example', description: 'desc', content: '# body', home: 'dsh' })
  assert.equal(result.status, 200)
  assert.equal(input.name, 'example')
  assert.equal(invalidated, 1)
})
test('manual MCP add invokes config adapter without leaking configuration', async () => {
  let saved
  const handler = http.handleSkillHubHttp({}, () => {}, () => undefined, undefined, { mcpConfig: { available: () => true, async add(name, entry) { saved = { name, entry } } } })
  const result = await request(handler, '/mcp/add', { name: 'test', transport: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'fixture-only' } })
  assert.equal(result.status, 200)
  assert.equal(saved.entry.command, 'node')
  assert.deepEqual(result.payload, { ok: true, name: 'test' })
})
test('unauthenticated mutation never reaches Host operations', async () => {
  let called = false
  const handler = http.handleSkillHubHttp({ createSkill() { called = true } }, () => {}, () => 401)
  assert.equal((await request(handler, '/skill/create', {})).status, 401)
  assert.equal(called, false)
})
test('official-system category relies on verified source flag, not keyword names', () => {
  const categorySource = client.slice(client.indexOf('    function skillNameOf('), client.indexOf('    function groupByCategory('))
  const c = vm.createContext({})
  vm.runInContext(`${categorySource}\nthis.category = categoryOf`, c)
  assert.equal(c.category({ name: 'dsh-doc', officialSystem: true }).id, 'system')
  assert.equal(c.category({ name: 'prompt-injector', provider: 'third-party' }).id, 'other')
  assert.equal(c.category({ name: 'diagnose-windows-sandbox-acl' }).id, 'other')
  assert.equal(c.category({ name: 'custom' }).label, '未分组')
  assert.equal(c.category({ name: 'browser-helper', forceUngrouped: true }).id, 'other')
  assert.equal(c.category({ name: 'dsh-doc', forceUngrouped: true, officialSystem: true }).id, 'system')
})
