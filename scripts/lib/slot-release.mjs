/* eslint-disable @typescript-eslint/explicit-function-return-type -- Node ESM scripts have no TypeScript annotations. */
import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import {
  access, chmod, copyFile, cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath,
  rename, rm, stat, symlink, writeFile
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

function isInside(parent, file) {
  const relative = path.relative(parent, file)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function statIfPresent(file) {
  try {
    return await lstat(file)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return undefined
  }
}

// Use the working files rather than HEAD so that the developer can test an
// uncommitted change. Both the tests and the packager consume this same copy.
export async function snapshotWorktree(sourceDir, destination) {
  const root = await realpath(sourceDir)
  const { stdout } = await exec('git', ['ls-files', '-coz', '--exclude-standard'], {
    cwd: root, maxBuffer: 32 * 1024 * 1024
  })
  const links = []
  for (const name of new Set(stdout.split('\0').filter(Boolean))) {
    const source = path.join(root, name)
    const file = await statIfPresent(source)
    if (!file) continue // Tracked file removed in the working tree.
    if (!isInside(root, await realpath(source))) {
      throw new Error(`Slot source points outside the checkout: ${name}`)
    }
    const target = path.join(destination, name)
    await mkdir(path.dirname(target), { recursive: true })
    if (file.isSymbolicLink()) {
      const link = await readlink(source)
      if (path.isAbsolute(link)) throw new Error(`Absolute slot source symlink: ${name}`)
      await symlink(link, target)
      links.push(target)
    } else if (file.isFile()) {
      await copyFile(source, target, constants.COPYFILE_FICLONE)
      await chmod(target, file.mode & 0o777)
    } else {
      throw new Error(`Unsupported slot source entry: ${name}`)
    }
  }
  // A relative link to an ignored file would leave a broken candidate.
  const copyRoot = await realpath(destination)
  for (const link of links) {
    if (!isInside(copyRoot, await realpath(link))) throw new Error(`Symlink escapes slot snapshot: ${link}`)
  }
}

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    for (const name of Object.keys(env)) {
      if (name === 'ATI_SLOT' || name.startsWith('ATI_SLOT_') || name === 'ELECTRON_RUN_AS_NODE') delete env[name]
    }
    // Windows installs pnpm as a cmd shim. Its arguments here are all constants.
    const child = spawn(command, args, {
      cwd, env, stdio: 'inherit', shell: command === 'pnpm' && process.platform === 'win32'
    })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(' ')} failed (${signal ?? code})`))
    })
  })
}

async function buildSnapshot(cwd) {
  await run('pnpm', ['install', '--frozen-lockfile', '--prefer-offline', '--prod=false'], cwd)
  await run('pnpm', ['run', 'test:run'], cwd)
  const scriptTests = (await readdir(path.join(cwd, 'scripts', '__tests__')))
    .filter(name => name.endsWith('.node.mjs'))
    .map(name => path.join('scripts', '__tests__', name))
  await run(process.execPath, ['--test', ...scriptTests], cwd)
  await run('pnpm', ['run', 'build'], cwd)
  if (process.platform === 'darwin') await run('pnpm', ['run', 'native:kwwk:build'], cwd)
  await run('pnpm', ['exec', 'electron-builder', '--dir', '--config', 'electron-builder.slot.yml'], cwd)
  await run(process.execPath, ['scripts/verify-packaged-provider-resources.mjs'], cwd)
}

// Each platform packager emits one directory for --dir. Keep only that
// directory so the slot has no build workspace or development node_modules.
async function findApp(cwd) {
  const dist = path.join(cwd, 'dist')
  const dirs = (await readdir(dist, { withFileTypes: true })).filter(entry => entry.isDirectory())
  if (dirs.length !== 1) throw new Error('Expected one unpacked Electron distribution.')
  const directory = path.join(dist, dirs[0].name)
  const executable = {
    darwin: 'at-i.app/Contents/MacOS/at-i',
    win32: 'at-i-app.exe',
    linux: 'at-i-app'
  }[process.platform]
  if (!executable) throw new Error(`Unsupported slot platform: ${process.platform}`)
  await access(path.join(directory, executable), constants.X_OK)
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue
    const link = path.join(entry.parentPath, entry.name)
    if (path.isAbsolute(await readlink(link)) || !isInside(directory, await realpath(link))) {
      throw new Error(`Packaged symlink escapes the release: ${link}`)
    }
  }
  return { directory, executable }
}

export async function resolveReleaseLaunch(releaseDir) {
  const root = await realpath(releaseDir)
  const { executable, preview } = JSON.parse(await readFile(path.join(root, 'release.json'), 'utf8'))
  if (typeof executable !== 'string' || path.isAbsolute(executable)) throw new Error('Invalid slot executable.')
  const target = await realpath(path.resolve(root, executable))
  if (!isInside(root, target)) throw new Error('Slot executable points outside the release.')
  await access(target, constants.X_OK)
  return { executable: target, args: preview === true ? ['.'] : [] }
}

export async function resolveReleaseExecutable(releaseDir) {
  return (await resolveReleaseLaunch(releaseDir)).executable
}

async function releaseDestination(sourceDir, releaseDir) {
  const source = await realpath(sourceDir)
  const parent = path.dirname(path.resolve(releaseDir))
  await mkdir(parent, { recursive: true })
  const destination = path.join(await realpath(parent), path.basename(path.resolve(releaseDir)))
  if (destination === source || isInside(source, destination)) throw new Error('Store slot releases outside the source checkout.')
  if (await statIfPresent(destination)) throw new Error(`Slot release already exists: ${destination}`)
  return { source, destination }
}

// Preserve pnpm's installed layout and Electron's native binaries without
// relying on the checkout after launch. A Windows junction is absolute, so
// give it its published path while the candidate is still being prepared.
async function copyPreviewTree(source, destination, published) {
  const sourceRoot = await realpath(source)
  const links = new Map()
  for (const entry of await readdir(sourceRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue
    const file = path.join(entry.parentPath, entry.name)
    const link = await readlink(file)
    const resolved = await realpath(file)
    if (!isInside(sourceRoot, resolved)) throw new Error(`Preview link points outside its source tree: ${file}`)
    if (process.platform === 'win32' || path.isAbsolute(link) ||
      !isInside(sourceRoot, path.resolve(path.dirname(file), link))) links.set(file, resolved)
  }

  if (process.platform === 'darwin') {
    // macOS cp -c retains bundle metadata and falls back to copyfile on volumes without cloning.
    await exec('/bin/cp', ['-cR', sourceRoot, destination])
  } else {
    await cp(sourceRoot, destination, {
      recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
      filter: file => !links.has(file)
    })
  }
  for (const [file, target] of links) {
    const link = path.join(destination, path.relative(sourceRoot, file))
    const relative = path.relative(path.dirname(file), target)
    if (process.platform === 'darwin') await rm(link)
    if (process.platform === 'win32' && (await stat(file)).isDirectory()) {
      await symlink(path.join(published, path.relative(sourceRoot, target)), link, 'junction')
    } else {
      await symlink(relative, link, 'file')
    }
  }
}

export async function stagePreviewRelease({ sourceDir, releaseDir, finalDir = releaseDir }) {
  const { source, destination } = await releaseDestination(sourceDir, releaseDir)
  const local = createRequire(path.join(source, 'package.json'))
  const vitePackage = local.resolve('electron-vite/package.json')
  const vite = path.resolve(path.dirname(vitePackage), local(vitePackage).bin['electron-vite'])
  const modules = await realpath(path.join(source, 'node_modules'))
  const electronPackage = path.dirname(local.resolve('electron/package.json'))
  const binary = (await readFile(path.join(electronPackage, 'path.txt'), 'utf8')).trim()
  const electron = await realpath(path.join(electronPackage, 'dist', binary))
  if (!isInside(modules, electron)) throw new Error('The preview requires Electron in the local node_modules tree.')
  const executable = path.join('node_modules', path.relative(modules, electron))
  const scratch = await mkdtemp(path.join(path.dirname(destination), '.preview-'))
  try {
    // Like electron-vite preview, compile the current sources before opening
    // the window. A private outDir also keeps a concurrently running dev app intact.
    await run(process.execPath, [vite, 'build', '--outDir', path.join(scratch, 'out')], source)
    await copyPreviewTree(modules, path.join(scratch, 'node_modules'), path.join(finalDir, 'node_modules'))
    await copyPreviewTree(path.join(source, 'resources'), path.join(scratch, 'resources'), path.join(finalDir, 'resources'))
    await copyFile(path.join(source, 'package.json'), path.join(scratch, 'package.json'))
    await writeFile(path.join(scratch, 'release.json'), JSON.stringify({ executable, preview: true }) + '\n')
    await access(path.join(scratch, executable), constants.X_OK)
    await rename(scratch, destination)
    return path.join(destination, executable)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export async function stageRelease({ sourceDir, releaseDir }) {
  const { source, destination } = await releaseDestination(sourceDir, releaseDir)
  const scratch = await mkdtemp(path.join(path.dirname(destination), '.stage-'))
  try {
    await snapshotWorktree(source, scratch)
    await buildSnapshot(scratch)
    const { directory, executable } = await findApp(scratch)
    await writeFile(path.join(directory, 'release.json'), JSON.stringify({ executable }) + '\n', { flag: 'wx' })
    await resolveReleaseExecutable(directory)
    await rename(directory, destination)
    return path.join(destination, executable)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
