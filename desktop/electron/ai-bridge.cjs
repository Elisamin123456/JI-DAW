const childProcess = require('node:child_process')
const { randomBytes, randomUUID, timingSafeEqual } = require('node:crypto')
const { constants } = require('node:fs')
const fs = require('node:fs/promises')
const http = require('node:http')
const { createRequire } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const readline = require('node:readline')
const { TextDecoder } = require('node:util')

const HOST = '127.0.0.1'
const MAX_BODY_BYTES = 512 * 1024
const WINDOWS = process.platform === 'win32'
const SESSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

async function executable(file) {
  try {
    await fs.access(file, WINDOWS ? constants.F_OK : constants.X_OK)
    return (await fs.stat(file)).isFile()
  } catch {
    return false
  }
}

async function windowsCodexPaths(env) {
  const localApps = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps')
  const storeApps = env.ProgramFiles && path.join(env.ProgramFiles, 'WindowsApps')
  const codexBin = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin')
  const candidates = []
  if (localApps) candidates.push(path.join(localApps, 'codex.exe'))
  if (codexBin) candidates.push(path.join(codexBin, 'codex.exe'))
  for (const root of [localApps, storeApps, codexBin].filter(Boolean)) {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.reverse()) {
      if (!entry.isDirectory()) continue
      const dir = path.join(root, entry.name)
      if (root === codexBin) candidates.push(path.join(dir, 'codex.exe'))
      else if (/^OpenAI\.Codex_/i.test(entry.name)) {
        candidates.push(path.join(dir, 'codex.exe'), path.join(dir, 'app', 'resources', 'codex.exe'))
      }
    }
  }
  return candidates
}

async function unwrapWindowsNpmCli(file) {
  if (!WINDOWS || !/^codex\.cmd$/i.test(path.basename(file)) || !['x64', 'arm64'].includes(process.arch)) return file
  const wrapper = await fs.readFile(file, 'utf8').catch(() => '')
  if (!wrapper.includes('node_modules\\@openai\\codex\\bin\\codex.js')) return file
  const npmRoot = path.join(path.dirname(file), 'node_modules', '@openai', 'codex')
  const target = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
  let vendor = path.join(npmRoot, 'vendor')
  try {
    const resolve = createRequire(path.join(npmRoot, 'package.json')).resolve
    const platformPackage = resolve(`@openai/codex-win32-${process.arch}/package.json`)
    vendor = path.join(path.dirname(platformPackage), 'vendor')
  } catch {
    // Older builds bundle the executable directly instead of using a platform package.
  }
  const native = path.join(vendor, target, 'bin', 'codex.exe')
  return await executable(native) ? native : file
}

async function codexFromConfig(env) {
  const home = env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')
  const toml = await fs.readFile(path.join(home, 'config.toml'), 'utf8').catch(() => '')
  const match = toml.match(/^\s*CODEX_CLI_PATH\s*=\s*(['"])(.+?)\1/m)
  if (!match) return null
  const raw = match[1] === '"' ? match[2].replace(/\\\\/g, '\\') : match[2]
  const file = path.resolve(raw)
  return await executable(file) ? file : null
}

async function findCodex(env) {
  const explicit = env.CODEX_CLI_PATH?.trim() || env.CODEX_BIN?.trim()
  if (explicit) {
    const file = path.resolve(explicit)
    if (await executable(file)) return unwrapWindowsNpmCli(file)
  }
  const configured = await codexFromConfig(env)
  if (configured) return unwrapWindowsNpmCli(configured)
  if (WINDOWS) {
    for (const file of await windowsCodexPaths(env)) {
      if (await executable(file)) return unwrapWindowsNpmCli(file)
    }
  }
  const names = WINDOWS ? ['codex.exe', 'codex.cmd', 'codex'] : ['codex']
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const file = path.resolve(dir.replace(/^"(.*)"$/, '$1'), name)
      if (await executable(file)) return unwrapWindowsNpmCli(file)
    }
  }
  throw new Error('找不到本地 Codex CLI。请将 codex 加入 PATH，或将 CODEX_CLI_PATH 指向可执行文件。')
}

const EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh'])
const MODEL_NAME = /^[a-zA-Z0-9._:/-]{1,120}$/

function spawnCodex(file, outputFile, sessionId, model, effort, cwd, env) {
  const safeEffort = EFFORT_LEVELS.has(effort) ? effort : 'medium'
  const safeModel = typeof model === 'string' && MODEL_NAME.test(model.trim()) ? model.trim() : ''
  const flags = [
    '-a', 'never', 'exec',
    ...(safeModel ? ['-m', safeModel] : []),
    '-c', `model_reasoning_effort=${safeEffort}`,
    '-c', 'approval_policy=never',
    '-c', 'mcp_servers={}',
    '--sandbox', 'read-only',
    '--skip-git-repo-check',
    '--json',
    '--output-last-message'
  ]
  const args = sessionId ? ['resume', sessionId, '-'] : ['-']
  const options = { cwd, env, windowsHide: true, detached: !WINDOWS, stdio: ['pipe', 'pipe', 'pipe'] }
  if (WINDOWS && /\.(?:cmd|bat)$/i.test(file)) {
    // cmd expands these two quoted environment variables once. The entire prompt travels via stdin.
    const command = `""%JIDAW_CODEX_EXEC%" ${flags.join(' ')} "%JIDAW_CODEX_OUTPUT%" ${args.join(' ')}"`
    return childProcess.spawn(env.ComSpec ?? 'cmd.exe', ['/d', '/v:off', '/s', '/c', command], {
      ...options, windowsVerbatimArguments: true,
      env: { ...env, JIDAW_CODEX_EXEC: file, JIDAW_CODEX_OUTPUT: outputFile }
    })
  }
  return childProcess.spawn(file, [...flags, outputFile, ...args], options)
}

function stopCodex(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  if (WINDOWS) {
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    const fallback = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      // A wrapper descendant may still hold the inherited pipe handles.
      child.stdout.destroy()
      child.stderr.destroy()
    }
    const killer = childProcess.spawn(taskkill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
    killer.once('error', fallback)
    killer.once('exit', code => { if (code !== 0) fallback() })
  } else {
    try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
  }
}

function createCodexChat({ cwd, env = process.env, onProgress } = {}) {
  const jobs = new Map()
  const cancelError = () => new Error('已取消 Codex 请求')

  async function run(job, request) {
    const emit = status => {
      if (!job.cancelled && typeof onProgress === 'function') {
        try { onProgress({ requestId: request.requestId, status }) } catch { /* ignore listener errors */ }
      }
    }
    emit('正在启动本地 Codex…')
    const file = await findCodex(env)
    if (job.cancelled) throw cancelError()
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jidaw-codex-'))
    const outputFile = path.join(tempDir, 'last-message.txt')
    try {
      if (job.cancelled) throw cancelError()
      // 在空白临时目录运行，避免 Codex 扫描代码仓库浪费时间；仍兼容单测传入的 cwd
      const child = spawnCodex(file, outputFile, request.sessionId, request.model, request.effort, tempDir || cwd, env)
      job.child = child
      let sessionId = request.sessionId
      let finalText = ''
      let jsonError = ''
      let stderr = ''
      let reasoningChunks = 0
      const parseErrText = raw => {
        if (typeof raw !== 'string' || !raw.trim()) return ''
        try {
          const inner = JSON.parse(raw)
          if (typeof inner?.error?.message === 'string') return inner.error.message
          if (typeof inner?.message === 'string') return inner.message
        } catch { /* raw text */ }
        return raw.trim()
      }
      readline.createInterface({ input: child.stdout }).on('line', line => {
        let event
        try { event = JSON.parse(line) } catch { return }
        if (event?.type === 'thread.started' && SESSION_ID.test(event.thread_id)) {
          sessionId = event.thread_id
          emit('已连接 Codex，正在分析当前和音图…')
        }
        if (event?.type === 'turn.started') {
          emit('正在推演纯律声部与对位结构…')
        }
        if (event?.type === 'item.started' && event.item?.type === 'reasoning') {
          emit('正在深度思考和声方案…')
        }
        if (event?.type === 'item.completed' && event.item?.type === 'reasoning') {
          reasoningChunks++
          emit(`正在持续推理（已完成第 ${reasoningChunks} 段）…`)
        }
        if (event?.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
          finalText = event.item.text
          emit('回复已生成，正在解析指令…')
        }
        if (event?.type === 'turn.failed' && event.error?.message) {
          jsonError = parseErrText(event.error.message)
        } else if (event?.type === 'error' && event.message) {
          jsonError = parseErrText(event.message)
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6000) })
      child.stdin.on('error', () => {})
      const exit = new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
      // 首次对话发送 systemPrompt + prompt；resume 续聊时 Codex 线程已保留 systemPrompt，仅发本轮 prompt 避免重复灌字
      const payload = request.sessionId ? request.prompt : `${request.systemPrompt}\n\n${request.prompt}`
      child.stdin.end(payload, 'utf8')
      const code = await exit
      if (job.cancelled) throw cancelError()
      if (code !== 0) {
        const detail = jsonError || stderr.trim()
        throw new Error(`Codex CLI 调用失败（退出码 ${code ?? '未知'}）${detail ? '：' + detail : ''}`)
      }
      const text = await fs.readFile(outputFile, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return finalText
      })
      if (job.cancelled) throw cancelError()
      if (!text.trim()) throw new Error('Codex CLI 没有返回可用的回复')
      return sessionId ? { text, sessionId } : { text }
    } finally {
      await fs.unlink(outputFile).catch(error => { if (error.code !== 'ENOENT') throw error })
      await fs.rmdir(tempDir)
    }
  }

  async function chat(request) {
    if (typeof request?.requestId !== 'string' || !request.requestId.trim()
      || typeof request.prompt !== 'string' || typeof request.systemPrompt !== 'string'
      || (request.model !== undefined && (typeof request.model !== 'string' || (request.model.trim() && !MODEL_NAME.test(request.model.trim()))))
      || (request.sessionId !== undefined && (typeof request.sessionId !== 'string' || !SESSION_ID.test(request.sessionId)))) {
      throw new Error('Codex 请求格式无效')
    }
    if (jobs.has(request.requestId)) throw new Error('Codex 请求 ID 已在使用')
    const job = { cancelled: false, child: undefined, done: undefined }
    jobs.set(request.requestId, job)
    job.done = run(job, request).finally(() => jobs.delete(request.requestId))
    return job.done
  }

  async function cancel(requestId) {
    const job = jobs.get(requestId)
    if (!job) return
    if (!job.cancelled) {
      job.cancelled = true
      stopCodex(job.child)
    }
    await job.done.catch(() => {})
  }

  return { chat, cancel, cancelAll: () => Promise.all([...jobs.keys()].map(cancel)) }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function readActionPlan(req) {
  const tooLarge = () => new HttpError(413, '请求正文超出 512 KB')
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) {
    req.resume()
    return Promise.reject(tooLarge())
  }
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    const read = chunk => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        req.off('data', read)
        reject(tooLarge())
      } else chunks.push(chunk)
    }
    req.on('data', read)
    req.once('error', reject)
    req.once('end', () => {
      if (size > MAX_BODY_BYTES) return
      let plan
      try {
        plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)))
      } catch {
        reject(new HttpError(400, '请求正文不是有效的 UTF-8 JSON'))
        return
      }
      if (!Array.isArray(plan?.actions)
        || (plan.summary !== undefined && typeof plan.summary !== 'string')
        || (plan.projectEpoch !== undefined && !Number.isSafeInteger(plan.projectEpoch))
        || Object.keys(plan).some(key => key !== 'summary' && key !== 'actions' && key !== 'projectEpoch')) {
        reject(new HttpError(400, '请求应包含 actions 数组和可选的 summary / projectEpoch'))
        return
      }
      resolve(plan)
    })
  })
}

function sendJson(res, status, value) {
  if (res.destroyed) return
  const body = JSON.stringify(value ?? null)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
    ...(status === 413 ? { Connection: 'close' } : {})
  })
  res.end(body)
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = error => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, HOST)
  })
}

function closeServer(server) {
  if (!server?.listening) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => server.closeAllConnections(), 1000)
    timer.unref()
    server.close(error => {
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    })
    server.closeIdleConnections()
  })
}

function createAiBridge({
  getWebContents, port = 17823, requestTimeout = 10_000,
  bridgePath = path.join(os.homedir(), '.ji-daw', 'bridge.json')
}) {
  const pending = new Map()
  let server, starting, closing, info
  const bridgeInfo = () => info ? { ...info, enabled: true } : { url: '', token: '', enabled: false }

  function rendererRequest(method, payload, res) {
    const sender = getWebContents()
    if (closing || !sender || sender.isDestroyed()) throw new HttpError(503, '当前没有可用的 JI-DAW 窗口')
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const finish = (error, data) => {
        clearTimeout(timer)
        pending.delete(id)
        res.off('close', onClose)
        if (error) reject(error)
        else resolve(data)
      }
      const safetyMargin = requestTimeout > 1000 ? 500 : Math.floor(requestTimeout * 0.25)
      const deadlineAt = Date.now() + Math.max(50, requestTimeout - safetyMargin)
      const onClose = () => finish(new HttpError(503, 'HTTP 客户端已断开'))
      const timer = setTimeout(() => finish(new HttpError(504, 'JI-DAW 窗口响应超时')), requestTimeout)
      res.once('close', onClose)
      pending.set(id, { sender, finish })
      try {
        sender.send('ai-bridge:request', payload === undefined ? { id, method, deadlineAt } : { id, method, payload, deadlineAt })
      } catch {
        finish(new HttpError(503, '无法连接 JI-DAW 窗口'))
      }
    })
  }

  function respond(sender, response) {
    const request = pending.get(response?.id)
    if (!request || request.sender !== sender || typeof response.ok !== 'boolean') return
    const status = Number.isInteger(response.status) && response.status >= 400 && response.status <= 599 ? response.status : 422
    const error = response.ok ? undefined : new HttpError(status, typeof response.error === 'string' ? response.error : '渲染层拒绝请求')
    request.finish(error, response.data)
  }

  async function route(req, res, authorization) {
    if (req.method === 'GET' && req.url === '/health') {
      sendJson(res, 200, { ok: true, app: 'ji-daw' })
      return
    }
    const header = Buffer.from(req.headers.authorization ?? '')
    if (header.length !== authorization.length || !timingSafeEqual(header, authorization)) {
      req.resume()
      sendJson(res, 401, { error: 'Bearer Token 无效' })
      return
    }
    if (req.method === 'GET' && req.url === '/state') {
      sendJson(res, 200, await rendererRequest('get-state', undefined, res))
    } else if (req.method === 'POST' && req.url === '/actions') {
      const plan = await readActionPlan(req)
      sendJson(res, 200, await rendererRequest('apply-actions', plan, res))
    } else {
      req.resume()
      sendJson(res, 404, { error: '找不到请求的路由' })
    }
  }

  async function start() {
    if (closing) await closing
    if (info) return bridgeInfo()
    if (starting) return starting
    const token = randomBytes(32).toString('hex')
    const authorization = Buffer.from(`Bearer ${token}`)
    server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
      route(req, res, authorization).catch(error => {
        if (res.headersSent) res.destroy()
        else sendJson(res, error instanceof HttpError ? error.status : 500,
          { error: error instanceof HttpError ? error.message : '本地 Bridge 请求失败' })
      })
    })
    starting = (async () => {
      try {
        try {
          await listen(server, port)
        } catch (error) {
          if (error.code !== 'EADDRINUSE' || port === 0) throw error
          await listen(server, 0)
        }
        const url = `http://${HOST}:${server.address().port}`
        await fs.mkdir(path.dirname(bridgePath), { recursive: true, mode: 0o700 })
        const tempPath = `${bridgePath}.${token}.tmp`
        try {
          await fs.writeFile(tempPath, JSON.stringify({ url, token, pid: process.pid, updatedAt: new Date().toISOString() }), {
            flag: 'wx', mode: 0o600
          })
          await fs.rename(tempPath, bridgePath)
        } finally {
          await fs.unlink(tempPath).catch(error => { if (error.code !== 'ENOENT') throw error })
        }
        info = { url, token }
        return bridgeInfo()
      } catch (error) {
        await closeServer(server)
        throw error
      }
    })()
    try { return await starting } finally { starting = undefined }
  }

  function disconnect(sender) {
    for (const request of pending.values()) {
      if (sender === undefined || request.sender === sender) request.finish(new HttpError(503, 'JI-DAW 窗口已关闭'))
    }
  }

  async function close() {
    if (closing) return closing
    closing = (async () => {
      await starting?.catch(() => {})
      disconnect()
      const previous = info
      info = undefined
      try {
        await closeServer(server)
      } finally {
        server = undefined
        if (previous) {
          const contents = await fs.readFile(bridgePath, 'utf8').catch(error => {
            if (error.code !== 'ENOENT') throw error
          })
          let record
          try { record = JSON.parse(contents) } catch {}
          if (record?.pid === process.pid && record.token === previous.token) {
            await fs.unlink(bridgePath).catch(error => { if (error.code !== 'ENOENT') throw error })
          }
        }
      }
    })()
    try { await closing } finally { closing = undefined }
  }

  return { start, close, bridgeInfo, respond, disconnect }
}

module.exports = { createAiBridge, createCodexChat }
