const { app, BrowserWindow, ipcMain, shell, powerSaveBlocker } = require('electron');
const { autoUpdater } = require('electron-updater');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const os = require('os');
const { buildNodeArgs, appVersionEnv, coreLaunchEnv } = require('./node_args');
const {
  defaultKeystorePath,
  listKeystoreAddresses,
  signValidatorTx,
  wrapKeystoreFile,
  expandHome,
} = require('./keystore_sign');
const {
  LOCK_GRACE_MS,
  taskkillArgs,
  parseWmicNamedCsv,
  parseTasklistCsv,
  parseNetstatAno,
  parsePsPidComm,
  parseSsLp,
  selectNamedCoreOrphans,
  selectGoldogramPortOrphans,
  mergeKillTargets,
  killTargetLogLine,
  waitForExit,
  waitPidsGone,
  sleep,
} = require('./process_kill');
const { createAutoUpdateController } = require('./auto_update');
const { collectDiskStats, wipeBlocksDir, defaultDatadir } = require('./disk_stats');
const { appendMainLog } = require('./main_log');
const gogAddress = require('./gog_address');
const { readSeedList } = require('./seeds');
const { moveAsideIfForeignGenesis, LIVE_GENESIS } = require('./genesis_guard');
const { readBook, addPeer, mergePeers } = require('./peer_book');
const { syncFirewall } = require('./firewall');

const SMOKE = process.argv.includes('--smoke') || process.env.GOLDOGRAM_SMOKE === '1';
if (SMOKE) {
  app.setPath('userData', path.join(os.tmpdir(), 'goldogram-node-smoke-' + process.pid));
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('headless');
}

let mainWindow;
let nodeProcess = null;
let minerProcess = null;
let lastCoreError = '';
let intentionalStop = false;
let sleepBlockerId = null;
let keepAwake = true;
const pendingDashLogs = [];
/** @type {{ path: string, password: string, unlockedAt: number } | null} */
let unlockedKeystore = null;
/** Last successful start-node options (used to restart after Unlock). */
let lastNodeStartOpts = null;
/** @type {ReturnType<typeof createAutoUpdateController> | null} */
let updateController = null;
const smokeConsoleErrors = [];
let smokeFinished = false;

// Seeds come from config/seeds.txt (same file the binary reads). No built-in
// list that names one machine twice. Port 18333 when a line omits it.
function defaultSeedList() {
  return readSeedList(seedsRoot(), process.env);
}

function collectedSeeds(extra) {
  const bundled = defaultSeedList().split(',').map((s) => s.trim()).filter(Boolean);
  const book = readBook(app.getPath('userData'));
  const more = extra ? String(extra).split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) : [];
  return mergePeers(bundled, book, more).join(',');
}
// HTTP is optional. Nothing is baked in as the chain to follow.
const DEFAULT_API_NODES = '';
const LIVE_P2P_PORT = 18333;

function statusPort() {
  const raw = process.env.GOLDOGRAM_STATUS_PORT && String(process.env.GOLDOGRAM_STATUS_PORT).trim();
  const n = raw ? Number(raw) : 8080;
  return Number.isInteger(n) && n > 0 ? n : 8080;
}

function p2pPort() {
  const raw = process.env.GOLDOGRAM_P2P_PORT && String(process.env.GOLDOGRAM_P2P_PORT).trim();
  const n = raw ? Number(raw) : LIVE_P2P_PORT;
  return Number.isInteger(n) && n > 0 ? n : LIVE_P2P_PORT;
}

function statusUrl() {
  return 'http://127.0.0.1:' + statusPort() + '/api/status';
}

function statusOrigin() {
  return 'http://127.0.0.1:' + statusPort();
}

async function postStatus(path, body) {
  const res = await fetch(statusOrigin() + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data.error || ('HTTP ' + res.status) };
  }
  return Object.assign({ ok: true }, data);
}

function setKeepAwake(on) {
  keepAwake = !!on;
  if (keepAwake && nodeProcess) {
    if (sleepBlockerId == null || !powerSaveBlocker.isStarted(sleepBlockerId)) {
      sleepBlockerId = powerSaveBlocker.start('prevent-app-suspension');
      appendMainLog('[Node] keeping this PC awake while the node runs');
    }
  } else if (sleepBlockerId != null && powerSaveBlocker.isStarted(sleepBlockerId)) {
    powerSaveBlocker.stop(sleepBlockerId);
    sleepBlockerId = null;
  }
}

function seedsRoot() {
  if (app.isPackaged) return process.resourcesPath;
  return path.join(__dirname, '..');
}

function getBinaryPath(name) {
  const isWin = process.platform === 'win32';
  const binaryName = isWin ? `${name}.exe` : name;
  if (app.isPackaged) return path.join(process.resourcesPath, binaryName);
  const folder = isWin ? 'win' : (process.platform === 'darwin' ? 'mac' : 'linux');
  return path.join(__dirname, '../bin', folder, binaryName);
}

function dashLog(line) {
  const payload = { type: 'stdout', line: String(line) };
  appendMainLog(line);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('node-log', payload);
  } else {
    pendingDashLogs.push(payload);
  }
}

function flushDashLogs() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  while (pendingDashLogs.length) {
    mainWindow.webContents.send('node-log', pendingDashLogs.shift());
  }
}

function skipSweepPids() {
  const pids = [process.pid];
  if (nodeProcess && nodeProcess.pid) pids.push(nodeProcess.pid);
  if (minerProcess && minerProcess.pid) pids.push(minerProcess.pid);
  return pids;
}

function listAllProcesses() {
  if (process.platform === 'win32') {
    const r = spawnSync(
      'wmic',
      ['process', 'get', 'ProcessId,Name,ExecutablePath', '/FORMAT:CSV'],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }
    );
    const rows = parseWmicNamedCsv(r.stdout || '');
    if (rows.length) return rows;
    const t = spawnSync('tasklist', ['/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    return parseTasklistCsv(t.stdout || '');
  }
  const r = spawnSync('ps', ['-eo', 'pid=,comm='], { encoding: 'utf8', timeout: 8000 });
  return parsePsPidComm(r.stdout || '');
}

function listPortListeners(procs) {
  const byPid = new Map((procs || []).map((p) => [p.pid, p]));
  if (process.platform === 'win32') {
    const r = spawnSync('netstat', ['-ano', '-p', 'TCP'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    return parseNetstatAno(r.stdout || '').map((p) => {
      const proc = byPid.get(p.pid) || {};
      return { ...p, name: proc.name || proc.exePath || '', exePath: proc.exePath || '' };
    });
  }
  const r = spawnSync('ss', ['-lptn'], { encoding: 'utf8', timeout: 8000 });
  return parseSsLp(r.stdout || '').map((p) => {
    if (p.name) return p;
    const proc = byPid.get(p.pid) || {};
    return { ...p, name: proc.name || '' };
  });
}

function isPidAlive(pid) {
  if (!pid) return false;
  if (process.platform === 'win32') {
    const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    return String(r.stdout || '').includes(String(pid));
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function forceKillPid(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', taskkillArgs(pid), { windowsHide: true });
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch (_) { /* already gone */ }
  }
}

async function killChild(child) {
  if (!child || !child.pid) return;
  const pid = child.pid;
  forceKillPid(pid);
  await waitForExit(child);
}

async function killGoldogramOrphans() {
  const skip = skipSweepPids();
  const procs = listAllProcesses();
  const named = selectNamedCoreOrphans(procs, skip);
  const listeners = selectGoldogramPortOrphans(listPortListeners(procs), skip);
  const targets = mergeKillTargets(named, listeners);
  for (const t of targets) {
    forceKillPid(t.pid);
    dashLog(killTargetLogLine(t));
  }
  if (targets.length) {
    await waitPidsGone(targets.map((t) => t.pid), isPidAlive);
    dashLog('[Node] orphan sweep: killed ' + targets.length + ' process(es)');
  }
  await sleep(LOCK_GRACE_MS);
}

async function stopTrackedNode() {
  const child = nodeProcess;
  intentionalStop = true;
  nodeProcess = null;
  await killChild(child);
  setKeepAwake(keepAwake);
  if (minerProcess) {
    const m = minerProcess;
    minerProcess = null;
    await killChild(m);
  }
  await sleep(LOCK_GRACE_MS);
}

/** Soft-stop for auto-update: prefer graceful exit so the current mine attempt can finish. */
async function gracefulStopTrackedNode(deadlineMs) {
  const child = nodeProcess;
  const miner = minerProcess;
  const deadline = Number(deadlineMs) || Date.now() + 60000;
  if (child && child.pid) {
    dashLog('[Update] stopping core cleanly before install…');
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T'], { windowsHide: true });
      } else {
        try { process.kill(child.pid, 'SIGTERM'); } catch (_) { /* gone */ }
      }
    } catch (_) { /* ignore */ }
    while (Date.now() < deadline && isPidAlive(child.pid)) {
      await sleep(500);
    }
    if (isPidAlive(child.pid)) {
      dashLog('[Update] core still alive — force kill');
      await killChild(child);
    } else {
      await waitForExit(child);
    }
  }
  nodeProcess = null;
  if (miner && miner.pid) {
    minerProcess = null;
    await killChild(miner);
  }
  await sleep(LOCK_GRACE_MS);
}

async function waitForQuietMineWindow(deadlineMs) {
  const deadline = Number(deadlineMs) || Date.now() + 90000;
  while (Date.now() < deadline) {
    if (!nodeProcess || !nodeProcess.pid) return;
    try {
      const res = await fetch(statusUrl());
      const data = await res.json();
      const mining = data && data.mining ? data.mining : {};
      const state = String(mining.state || '');
      // Finish the current attempt: wait until not actively hashing a template.
      if (state !== 'mining' || !mining.active) return;
    } catch (_) {
      return;
    }
    await sleep(1000);
  }
}

async function prepareForSilentInstall(deadlineMs) {
  await waitForQuietMineWindow(deadlineMs);
  await gracefulStopTrackedNode(deadlineMs);
  dashLog('[Update] core stopped — installing update');
}

function emitNodeStopped(code, error) {
  mainWindow?.webContents.send('node-stopped', { code, error: error || null });
  if (error) {
    mainWindow?.webContents.send('node-log', { type: 'stderr', line: error });
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 700,
    minWidth: 800,
    minHeight: 600,
    show: !SMOKE,
    backgroundColor: '#0a0a0a',
    titleBarStyle: process.platform === 'win32' ? 'default' : 'hiddenInset',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
    icon: path.join(__dirname, '../assets/icon.png'),
  });
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.webContents.once('did-finish-load', () => {
    flushDashLogs();
    if (SMOKE) void runPackagedSmoke(mainWindow);
  });
  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    appendMainLog(`[Renderer console L${level}] ${message} (${sourceId}:${line})`);
    if (SMOKE && level >= 2) smokeConsoleErrors.push(`${message} (${sourceId}:${line})`);
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    appendMainLog(`[Renderer] did-fail-load ${code} ${desc} ${url}`);
  });
  mainWindow.webContents.on('preload-error', (_e, preloadPath, error) => {
    const msg = error && error.message ? error.message : String(error || 'preload failed');
    appendMainLog(`[Preload] ${preloadPath}: ${msg}`);
    if (SMOKE) smokeConsoleErrors.push('preload-error ' + msg);
  });
}


ipcMain.handle('tools:open-offline-keygen', async () => {
  const fs = require('fs');
  const file = path.join(__dirname, '../assets/tools/goldogram-offline-keygen.html');
  if (!fs.existsSync(file)) return { ok: false, error: 'missing' };
  const err = await shell.openPath(file);
  return { ok: !err, error: err || null };
});
ipcMain.handle('tools:offline-keygen-hash', async () => {
  const fs = require('fs');
  const file = path.join(__dirname, '../assets/tools/goldogram-offline-keygen.sha256');
  if (!fs.existsSync(file)) return '';
  return fs.readFileSync(file, 'utf8').trim();
});

app.whenReady().then(async () => {
  appendMainLog('main process started');
  appendMainLog('expected genesis ' + LIVE_GENESIS);
  if (SMOKE) {
    setTimeout(() => {
      if (!smokeFinished) {
        console.error('PACKAGED_SMOKE FAIL: timed out before smoke finished');
        app.exit(1);
      }
    }, 90000).unref();
    createWindow();
    return;
  }
  await killGoldogramOrphans();
  createWindow();
  const addPeerArg = process.argv.find((a) => a.startsWith('--add-peer='));
  if (process.env.GOLDOGRAM_NO_AUTOSTART !== '1') {
    setTimeout(() => {
      const start = () => startFullNode({ datadir: '', seeds: '', mine: false });
      const run = addPeerArg
        ? Promise.resolve(addPeer(app.getPath('userData'), addPeerArg.slice('--add-peer='.length))).then(start)
        : start();
      Promise.resolve(run).catch((e) => {
        appendMainLog('auto-start failed: ' + (e && e.message ? e.message : e));
      });
    }, 1500);
  }
  updateController = createAutoUpdateController({
    autoUpdater,
    userData: () => app.getPath('userData'),
    log: (line) => dashLog(line),
    send: (channel, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, payload);
      }
    },
    prepareForInstall: prepareForSilentInstall,
    getVersion: () => app.getVersion(),
  });
  updateController.start();
});

// macOS: re-create the window when the dock icon is clicked and no window is open.
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('window-all-closed', () => {
  if (updateController) updateController.stop();
  stopTrackedNode();
  if (SMOKE || process.platform !== 'darwin') app.quit();
});

async function startFullNode(opts = {}) {
  const {
    datadir,
    seeds,
    validatorAddress,
    mine,
    rewardAddress,
    enableValidator,
    miningThreads,
    gateway,
    gatewayPort,
    p2pPublicAddress,
    keepAwake: keepAwakeOpt,
  } = opts;
  if (typeof keepAwakeOpt === 'boolean') keepAwake = keepAwakeOpt;
  lastNodeStartOpts = { datadir, seeds, validatorAddress, mine, rewardAddress, enableValidator, miningThreads, gateway, gatewayPort, p2pPublicAddress, keepAwake };
  lastCoreError = '';
  await stopTrackedNode();
  await killGoldogramOrphans();
  const binaryPath = getBinaryPath('goldogram-core');
  const resolvedDir = defaultDatadir(datadir);
  const aside = moveAsideIfForeignGenesis({ binaryPath, datadir: resolvedDir, env: process.env });
  if (aside.error) {
    const error = 'Could not read chain data: ' + aside.error;
    dashLog(error);
    return { error };
  }
  if (aside.moved) {
    const msg = 'This data directory belongs to another chain (genesis ' + aside.found + '). It was moved to ' + aside.to + '. A new directory was started. Nothing was deleted.';
    dashLog(msg);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('genesis-moved', aside);
    }
  }
  const ksPath = defaultKeystorePath(resolvedDir);
  const ksAddrs = listKeystoreAddresses(ksPath);
  const hasKeystore = ksAddrs.length > 0;
  const vAddr = (validatorAddress && String(validatorAddress).trim()) || '';
  const fw = syncFirewall({
    p2pPort: p2pPort(),
    gateway: !!gateway,
    gatewayPort: gatewayPort || 18433,
  });
  dashLog('[Firewall] P2P TCP ' + fw.p2pPort + (fw.gateway ? ('; gateway TCP ' + fw.gatewayPort) : '; gateway off'));
  const args = buildNodeArgs({
    datadir: resolvedDir,
    validatorAddress: vAddr,
    mine,
    rewardAddress,
    enableValidator: !!enableValidator && !!vAddr,
    hasKeystore,
    p2pPort: p2pPort(),
    gateway: !!gateway,
    gatewayPort: gatewayPort || 18433,
    p2pPublicAddress,
  });
  if (gateway && !args.includes('--gateway')) {
    const error = 'Gateway not started: set a reward address or validator address first.';
    dashLog(error);
    return { error };
  }
  const reward = rewardAddress && String(rewardAddress).trim();
  if (reward && !args.includes('--mine')) {
    args.push('--mine');
  }
  if (process.env.GOLDOGRAM_UPNP === '0' || process.env.GOLDOGRAM_NO_UPNP === '1') {
    args.push('--no-upnp');
  }
  if (process.env.GOLDOGRAM_LAN === '0') {
    args.push('--no-lan');
  }
  console.log('[Node] spawn argv:', binaryPath, args.join(' '));
  mainWindow?.webContents.send('node-log', { type: 'stdout', line: '[Node] spawn argv: ' + args.join(' ') });
  if (hasKeystore && args.includes('--validator')) {
    mainWindow?.webContents.send('node-log', {
      type: 'stdout',
      line: `[Validator] keystore loaded (${ksPath})`,
    });
  }
  const seedList = collectedSeeds(seeds);
  const env = {
    ...process.env,
    ...appVersionEnv(app.getVersion()),
    SEED_NODES: seedList,
    API_NODES: DEFAULT_API_NODES,
    GOLDOGRAM_DATADIR: resolvedDir,
    GOLDOGRAM_STATUS_PORT: String(statusPort()),
    GOLDOGRAM_DESKTOP: "1",
    VALIDATOR_KEYSTORE_PATH: ksPath,
  };
  const rewardForMine = rewardAddress && String(rewardAddress).trim();
  if (rewardForMine && !mine) {
    env.GOLDOGRAM_MINE_START_PAUSED = '1';
  }
  if (unlockedKeystore && unlockedKeystore.password) {
    env.DILITHIUM5_KEY_ENCRYPTION_KEY = unlockedKeystore.password;
  }
  const claimAddr = vAddr || reward;
  if (claimAddr) {
    env.VALIDATOR_ADDRESS = claimAddr;
  }
  if (reward) {
    env.MINING_REWARD_ADDRESS = reward;
    const threads = Math.max(1, Math.min(16, Math.floor(Number(miningThreads) || 2)));
    env.GOLDOGRAM_MINING_THREADS = String(threads);
    delete env.API_NODE;
  } else {
    env.API_NODE = DEFAULT_API_NODES.split(',')[0];
  }
  let child;
  try {
    child = spawn(binaryPath, args, { env: coreLaunchEnv(env) });
    appendMainLog('goldogram-core.exe started pid=' + child.pid + ' path=' + binaryPath);
    appendMainLog('[Node] spawn argv: ' + args.join(' '));
  } catch (e) {
    const error = 'spawn failed: ' + (e && e.message ? e.message : String(e));
    emitNodeStopped(1, error);
    return { error };
  }
  nodeProcess = child;
  child.stdout.on('data', (data) => {
    data.toString().split('\n').filter(Boolean).forEach(line => {
      mainWindow?.webContents.send('node-log', { type: 'stdout', line });
      appendMainLog(line);
      if (/\[FullNode\] genesis /i.test(line) && !child.__genesisLogged) {
        child.__genesisLogged = true;
        appendMainLog(line.trim());
      }
      if (/could not acquire lock|os error 33/i.test(line)) {
        emitNodeStopped(1, line);
      }
      if (/older chain, please update/i.test(line)) {
        dashLog('[Chain] this version belongs to an older chain, please update');
        try {
          const { dialog } = require('electron');
          if (mainWindow && !mainWindow.__olderChainDialogShown) {
            mainWindow.__olderChainDialogShown = true;
            dialog.showMessageBox(mainWindow, {
              type: 'warning',
              title: 'Goldogram Node',
              message: 'This version belongs to an older chain, please update',
              detail: line.slice(0, 500),
            });
          }
        } catch (_) { /* headless */ }
      }
    });
  });
  child.stderr.on('data', (data) => {
    data.toString().split('\n').filter(Boolean).forEach(line => {
      mainWindow?.webContents.send('node-log', { type: 'stderr', line });
      lastCoreError = line;
      appendMainLog(line);
      if (/could not acquire lock|os error 33|datadir is locked/i.test(line)) {
        emitNodeStopped(1, line);
      }
      if (/Gateway not started|CORS_ORIGINS/i.test(line)) {
        mainWindow?.webContents.send('node-log', { type: 'stderr', line });
      }
      if (/older chain, please update/i.test(line)) {
        dashLog('[Chain] this version belongs to an older chain, please update');
        try {
          const { dialog } = require('electron');
          dialog.showMessageBox(mainWindow, {
            type: 'warning',
            title: 'Goldogram Node',
            message: 'This version belongs to an older chain, please update',
            detail: line.slice(0, 500),
          });
        } catch (_) { /* headless */ }
      }
    });
  });
  child.on('error', (err) => {
    if (nodeProcess === child) nodeProcess = null;
    emitNodeStopped(1, 'spawn failed: ' + err.message);
  });
  child.on('exit', (code) => {
    const intentional = intentionalStop || nodeProcess !== child;
    if (nodeProcess === child) nodeProcess = null;
    setKeepAwake(keepAwake);
    if (intentional) {
      intentionalStop = false;
      emitNodeStopped(0, null);
      return;
    }
    const reason = lastCoreError || (code !== 0 && code != null ? `goldogram-core exited (code ${code})` : null);
    emitNodeStopped(code, reason);
  });
  intentionalStop = false;
  setKeepAwake(keepAwake);
  if (reward && mine) {
    postStatus('/api/mine', { enabled: true }).catch(() => {});
  }
  return { ok: true };
}

async function restartNodeAfterKeystoreUnlock() {
  if (!nodeProcess || !nodeProcess.pid || !lastNodeStartOpts) return false;
  mainWindow?.webContents.send('node-log', {
    type: 'stdout',
    line: '[Validator] restarting node with unlocked keystore so attest loop can sign',
  });
  const res = await startFullNode(lastNodeStartOpts);
  return !!(res && res.ok);
}

ipcMain.handle('start-node', async (_event, opts) => startFullNode(opts || {}));
ipcMain.handle('add-peer', async (_event, { peer } = {}) => {
  const added = addPeer(app.getPath('userData'), peer);
  if (!added.ok) return added;
  dashLog('Added peer ' + added.peer);
  if (nodeProcess) {
    try {
      const dialed = await postStatus('/api/peers/connect', { addr: added.peer });
      return { ...added, connected: !!dialed.ok, error: dialed.error };
    } catch (e) {
      return { ...added, connected: false, error: e.message || String(e) };
    }
  }
  return added;
});
ipcMain.handle('get-peer-book', () => ({ ok: true, peers: readBook(app.getPath('userData')) }));
ipcMain.handle('get-node-defaults', () => ({
  p2pPort: p2pPort(),
  statusPort: statusPort(),
  genesis: LIVE_GENESIS,
  datadir: defaultDatadir(''),
}));


ipcMain.handle('stop-node', async () => {
  await stopTrackedNode();
  return { ok: true };
});
ipcMain.handle('set-mining', async (_event, { enabled } = {}) => {
  if (!nodeProcess) return { ok: false, error: 'Node is not running' };
  try {
    return await postStatus('/api/mine', { enabled: !!enabled });
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});
ipcMain.handle('set-keep-awake', (_event, { on } = {}) => {
  setKeepAwake(!!on);
  return { ok: true, on: keepAwake };
});

ipcMain.handle('start-miner', async (event, { address, apiNode }) => {
  if (minerProcess) return { error: 'Miner already running' };
  await killGoldogramOrphans();
  const binaryPath = getBinaryPath('goldogram-core');
  minerProcess = spawn(binaryPath, ['node', '--mine'], {
    env: coreLaunchEnv(process.env, { MINER_ADDRESS: address, API_NODE: apiNode || '', SEED_NODES: defaultSeedList() })
  });
  minerProcess.stdout.on('data', (data) => {
    data.toString().split('\n').filter(Boolean).forEach(line => {
      mainWindow?.webContents.send('miner-log', { type: 'stdout', line });
    });
  });
  minerProcess.stderr.on('data', (data) => {
    data.toString().split('\n').filter(Boolean).forEach(line => {
      mainWindow?.webContents.send('miner-log', { type: 'stderr', line });
    });
  });
  minerProcess.on('exit', (code) => {
    minerProcess = null;
    mainWindow?.webContents.send('miner-stopped', { code });
  });
  return { ok: true };
});

ipcMain.handle('stop-miner', () => {
  if (minerProcess) { minerProcess.kill(); minerProcess = null; }
  return { ok: true };
});

let smokeStatusTick = 0;
ipcMain.handle('get-status', async () => {
  if (SMOKE) {
    smokeStatusTick += 1;
    const phase = smokeStatusTick % 4;
    const isolated = phase === 1;
    const fork = phase === 2;
    const syncing = phase === 3;
    return {
      ok: true,
      running: true,
      data: {
        height: 1000 + smokeStatusTick,
        network_height: 5000,
        peers: 3,
        difficulty: 1,
        sync_state: syncing || isolated ? 'syncing' : 'synced',
        behind_by: 4000,
        last_block_time: Math.floor(Date.now() / 1000) - 12,
        mining: {
          state: isolated ? 'isolated' : (syncing ? 'syncing' : 'idle'),
          isolated: isolated,
          fork_resynced_at: fork ? Math.floor(Date.now() / 1000) : 0,
          hashrate: 0,
          blocks_found: 0,
          mining_height: 1000 + smokeStatusTick,
        },
        peer_list: [],
      },
    };
  }
  const running = !!(nodeProcess && nodeProcess.pid);
  if (!running) return { ok: false, running: false };
  try {
    const res = await fetch(statusUrl());
    const data = await res.json();
    return { ok: true, running: !!nodeProcess, data };
  } catch {
    return { ok: false, running: !!nodeProcess };
  }
});

ipcMain.handle('get-app-version', () => app.getVersion());

ipcMain.handle('keystore-list', async (_event, { datadir } = {}) => {
  const ksPath = defaultKeystorePath(datadir);
  const addrs = listKeystoreAddresses(ksPath);
  return {
    path: ksPath,
    addresses: addrs,
    unlocked: !!(unlockedKeystore && unlockedKeystore.path === ksPath),
    exists: addrs.length > 0 || require('fs').existsSync(ksPath),
  };
});

ipcMain.handle('keystore-ensure', async (_event, { datadir, token, password, pin, apiBase, replace } = {}) => {
  const ksPath = defaultKeystorePath(datadir);
  const existing = listKeystoreAddresses(ksPath);
  const forceReplace = !!replace;
  if (existing.length && !forceReplace) {
    return { ok: true, created: false, path: ksPath, addresses: existing };
  }
  if (!token || !password) {
    return { ok: false, error: 'token and password required to create keystore' };
  }
  const base = (apiBase && String(apiBase).trim()) || 'https://goldminequant.org';
  const body = { password };
  if (pin) body.pin = String(pin);
  let exported;
  try {
    const res = await fetch(`${base.replace(/\/$/, '')}/api/wallet/export-signing-key`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    exported = await res.json();
    if (!res.ok || !exported?.ok) {
      return {
        ok: false,
        error: exported?.error || `export-signing-key HTTP ${res.status}`,
        needs_pin: /pin/i.test(String(exported?.error || '')),
      };
    }
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
  if (forceReplace && require('fs').existsSync(ksPath)) {
    try {
      require('fs').unlinkSync(ksPath);
    } catch (e) {
      return { ok: false, error: 'failed to remove old keystore: ' + (e.message || e) };
    }
  }
  const binaryPath = getBinaryPath('goldogram-core');
  const wrap = wrapKeystoreFile({
    binaryPath,
    keystorePath: ksPath,
    address: exported.address,
    pkHex: exported.pk_hex,
    skHex: exported.sk_hex,
    password,
  });
  // Drop SK from memory as soon as wrap returns.
  exported.sk_hex = undefined;
  if (!wrap.ok) return wrap;
  unlockedKeystore = { path: ksPath, password, addresses: [exported.address] };
  mainWindow?.webContents.send('node-log', {
    type: 'stdout',
    line: `[Keystore] written ${ksPath}`,
  });
  mainWindow?.webContents.send('node-log', {
    type: 'stdout',
    line: `[Validator] keystore loaded (address ${exported.address})`,
  });
  const restarted = await restartNodeAfterKeystoreUnlock();
  return {
    ok: true,
    created: !forceReplace,
    replaced: forceReplace,
    path: ksPath,
    addresses: [exported.address],
    restarted,
  };
});

ipcMain.handle('keystore-unlock', async (_event, { datadir, password } = {}) => {
  const ksPath = defaultKeystorePath(datadir);
  const addrs = listKeystoreAddresses(ksPath);
  if (!addrs.length) {
    return { ok: false, error: `No validators in keystore ${ksPath}` };
  }
  const pw = password == null ? '' : String(password);
  // Verify by attempting a dry Transfer sign (nonce/amount irrelevant for decrypt).
  const binaryPath = getBinaryPath('goldogram-core');
  const probe = signValidatorTx({
    binaryPath,
    keystorePath: ksPath,
    password: pw,
    address: addrs[0],
    txType: 'Transfer',
    amountMicro: 0,
    feeMicro: 1000,
    nonce: 1,
  });
  if (!probe.ok) {
    return { ok: false, error: probe.error || 'Unlock failed (wrong password?)' };
  }
  unlockedKeystore = { path: ksPath, password: pw, unlockedAt: Date.now() };
  mainWindow?.webContents.send('node-log', {
    type: 'stdout',
    line: `[Validator] keystore loaded (address ${addrs[0]})`,
  });
  const restarted = await restartNodeAfterKeystoreUnlock();
  return { ok: true, path: ksPath, addresses: addrs, restarted };
});

ipcMain.handle('keystore-lock', async () => {
  unlockedKeystore = null;
  return { ok: true };
});

ipcMain.handle('sign-validator-tx', async (_event, opts = {}) => {
  const datadir = opts.datadir;
  const ksPath = defaultKeystorePath(datadir);
  const pw = (unlockedKeystore && unlockedKeystore.path === ksPath)
    ? unlockedKeystore.password
    : (opts.password || '');
  if (!pw && unlockedKeystore?.path !== ksPath) {
    return { ok: false, error: 'Keystore locked — unlock first' };
  }
  const binaryPath = getBinaryPath('goldogram-core');
  return signValidatorTx({
    binaryPath,
    keystorePath: ksPath,
    password: pw,
    address: opts.address,
    txType: opts.txType,
    amountMicro: opts.amountMicro,
    feeMicro: opts.feeMicro != null ? opts.feeMicro : 1000,
    nonce: opts.nonce,
    payload: opts.payload,
    receiver: opts.receiver,
    apiBase: opts.apiBase,
    confirmCanonicalSubstitute: Boolean(opts.confirmCanonicalSubstitute),
  });
});

ipcMain.handle('check-update', async () => {
  if (!updateController) return { ok: false, error: 'updater not ready' };
  return updateController.checkNow('manual');
});

ipcMain.handle('install-update', () => {
  // Kept for API compatibility; silent path uses quitAndInstall(true, true).
  try {
    autoUpdater.quitAndInstall(true, true);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('get-update-status', () => {
  return updateController ? updateController.getStatus() : { automatic: true };
});

ipcMain.handle('set-auto-update', (_event, { automatic } = {}) => {
  if (!updateController) return { ok: false };
  updateController.setAutomatic(!!automatic);
  return { ok: true, automatic: updateController.isAutomatic() };
});

ipcMain.handle('get-disk-stats', (_event, { datadir } = {}) => {
  return { ok: true, ...collectDiskStats(datadir) };
});

ipcMain.handle('resync-from-checkpoint', async (_event, { datadir } = {}) => {
  dashLog('[Resync] stopping node and wiping local blocks (checkpoint resync)…');
  await stopTrackedNode();
  const wipe = wipeBlocksDir(datadir || (lastNodeStartOpts && lastNodeStartOpts.datadir));
  dashLog(`[Resync] ${wipe.wiped ? 'wiped' : 'no'} blocks at ${wipe.path}`);
  const opts = lastNodeStartOpts
    ? { ...lastNodeStartOpts, datadir: datadir || lastNodeStartOpts.datadir }
    : {
        datadir: defaultDatadir(datadir),
        seeds: defaultSeedList(),
        mine: false,
      };
  const started = await startFullNode(opts);
  return { ok: !!started?.ok, wipe, started };
});

ipcMain.handle('get-sysinfo', () => {
  return {
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    totalMem: os.totalmem(),
    freeMem: os.freemem(),
    appVersion: app.getVersion(),
  };
});

ipcMain.handle('gog-address-validate', (_event, addr) => gogAddress.validateGogAddress(addr));
ipcMain.handle('gog-address-extract', (_event, raw) => gogAddress.extractGogAddress(raw));

async function runPackagedSmoke(win) {
  const started = Date.now();
  const overlayDeadline = started + 8000;
  let snapshot = null;

  function rendererErrors(fatalText) {
    const uncaught = smokeConsoleErrors.filter((m) =>
      /Uncaught|TypeError|ReferenceError|is not defined|preload-error/i.test(m));
    if (uncaught.length) {
      smokeFinished = true;
      console.error('PACKAGED_SMOKE FAIL: renderer error');
      console.error(uncaught.join('\n'));
      app.exit(1);
      return true;
    }
    if (fatalText && /TypeError|ReferenceError|bridge missing|unhandledrejection/i.test(fatalText)) {
      smokeFinished = true;
      console.error('PACKAGED_SMOKE FAIL: fatal overlay');
      console.error(fatalText);
      app.exit(1);
      return true;
    }
    return false;
  }

  try {
    while (Date.now() < overlayDeadline) {
      await sleep(400);
      snapshot = await win.webContents.executeJavaScript(`({
        miner: typeof window.miner,
        node: typeof window.node,
        updater: typeof window.updater,
        gogAddress: typeof window.gogAddress,
        minerOnLog: !!(window.miner && typeof window.miner.onLog === 'function'),
        overlay: !!(document.getElementById('setup-overlay')),
        overlayDisplay: (document.getElementById('setup-overlay') || {}).style.display || '',
        addressStep: !!(document.getElementById('setup-step-address')),
        addressText: (document.getElementById('setup-step-address') && document.getElementById('setup-step-address').textContent) || '',
        fatalDisplay: (document.getElementById('fatal-error-overlay') || {}).style.display || 'none',
        fatalText: (document.getElementById('fatal-error-text') || {}).textContent || '',
        banner: !!(document.getElementById('mining-sync-banner')),
        bar: !!(document.getElementById('mining-sync-bar')),
        text: !!(document.getElementById('mining-sync-text')),
      })`);
      if (rendererErrors(snapshot && snapshot.fatalText)) return;
      if (snapshot && snapshot.miner === 'object' && snapshot.addressStep) break;
    }
    if (!snapshot) {
      smokeFinished = true;
      console.error('PACKAGED_SMOKE FAIL: no renderer snapshot');
      app.exit(1);
      return;
    }
    if (snapshot.miner !== 'object' || !snapshot.minerOnLog) {
      smokeFinished = true;
      console.error('PACKAGED_SMOKE FAIL: window.miner missing', JSON.stringify(snapshot));
      app.exit(1);
      return;
    }
    if (snapshot.node !== 'object' || snapshot.gogAddress !== 'object' || snapshot.updater !== 'object') {
      smokeFinished = true;
      console.error('PACKAGED_SMOKE FAIL: preload bridge missing', JSON.stringify(snapshot));
      app.exit(1);
      return;
    }
    if (!snapshot.addressStep || snapshot.overlayDisplay === 'none') {
      smokeFinished = true;
      console.error('PACKAGED_SMOKE FAIL: address overlay not rendered', JSON.stringify(snapshot));
      app.exit(1);
      return;
    }
    if (!/Connect by address|Master wallet/i.test(snapshot.addressText || '')) {
      smokeFinished = true;
      console.error('PACKAGED_SMOKE FAIL: address overlay empty', JSON.stringify(snapshot));
      app.exit(1);
      return;
    }

    // Status polling while the address overlay is up (banner children still in DOM).
    await win.webContents.executeJavaScript(`
      (function () {
        window.__smokeRejections = [];
        window.addEventListener('unhandledrejection', function (ev) {
          try { ev.preventDefault(); } catch (_) {}
          window.__smokeRejections.push(String((ev.reason && ev.reason.message) || ev.reason || ''));
        });
        running = true;
        if (typeof statusInterval !== 'undefined' && statusInterval) clearInterval(statusInterval);
        statusInterval = setInterval(fetchStatus, 1000);
        fetchStatus();
        return true;
      })()
    `);

    const views = ['dashboard', 'logs', 'peers', 'mining', 'validator', 'info', 'config'];
    const seen = [];
    const cycleUntil = Date.now() + 30000;
    let i = 0;
    let last = null;
    while (Date.now() < cycleUntil) {
      const name = views[i % views.length];
      // First ~4s: keep the address overlay; then hide it and walk the sidebar.
      const hideOverlay = i >= 3;
      last = await win.webContents.executeJavaScript(`
        (function () {
          const name = ${JSON.stringify(name)};
          const hideOverlay = ${hideOverlay ? 'true' : 'false'};
          if (hideOverlay) {
            const overlay = document.getElementById('setup-overlay');
            if (overlay) overlay.style.display = 'none';
          }
          if (typeof showPanel === 'function') showPanel(name);
          return {
            panel: (document.querySelector('.panel.active') || {}).id || '',
            overlayDisplay: (document.getElementById('setup-overlay') || {}).style.display || '',
            rejections: (window.__smokeRejections || []).slice(),
            fatalDisplay: (document.getElementById('fatal-error-overlay') || {}).style.display || 'none',
            fatalText: (document.getElementById('fatal-error-text') || {}).textContent || '',
            banner: !!(document.getElementById('mining-sync-banner')),
            bar: !!(document.getElementById('mining-sync-bar')),
            text: !!(document.getElementById('mining-sync-text')),
            ticks: typeof smokeStatusTick === 'number' ? smokeStatusTick : null,
          };
        })()
      `);
      seen.push(name);
      if (rendererErrors(last && last.fatalText)) return;
      if (last && last.rejections && last.rejections.length) {
        smokeFinished = true;
        console.error('PACKAGED_SMOKE FAIL: unhandledrejection');
        console.error(last.rejections.join('\n'));
        app.exit(1);
        return;
      }
      i += 1;
      await sleep(1200);
    }

    const missingViews = views.filter((v) => !seen.includes(v));
    if (missingViews.length) {
      smokeFinished = true;
      console.error('PACKAGED_SMOKE FAIL: did not cycle views', missingViews.join(','));
      app.exit(1);
      return;
    }
    if (!last || !last.bar || !last.text || !last.banner) {
      smokeFinished = true;
      console.error('PACKAGED_SMOKE FAIL: mining sync banner children missing after polling', JSON.stringify(last));
      app.exit(1);
      return;
    }

    smokeFinished = true;
    console.log('PACKAGED_SMOKE OK');
    console.log(JSON.stringify({
      waitedMs: Date.now() - started,
      version: app.getVersion(),
      miner: snapshot.miner,
      overlayDisplay: snapshot.overlayDisplay,
      addressStep: snapshot.addressStep,
      views: seen,
      uniqueViews: views.slice(),
      rejections: (last && last.rejections) || [],
      banner: last && last.banner,
      bar: last && last.bar,
      text: last && last.text,
      consoleErrors: smokeConsoleErrors.length,
    }));
    app.exit(0);
  } catch (err) {
    smokeFinished = true;
    console.error('PACKAGED_SMOKE FAIL:', err && err.message ? err.message : err);
    app.exit(1);
  }
}

ipcMain.on('renderer-ipc-reject', (_event, payload = {}) => {
  appendMainLog(`[IPC reject] ${payload.handler || '?'}: ${payload.message || 'unknown'}`);
});

ipcMain.on('renderer-error', (_event, payload = {}) => {
  appendMainLog(`[Renderer error] ${payload.source || 'unknown'}: ${payload.message || ''}`);
  if (payload.stack) appendMainLog(payload.stack);
});
