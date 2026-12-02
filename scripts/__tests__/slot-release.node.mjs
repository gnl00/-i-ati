/* eslint-disable @typescript-eslint/explicit-function-return-type -- Node ESM scripts have no TypeScript annotations. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { resolveReleaseExecutable, resolveReleaseLaunch, snapshotWorktree, stagePreviewRelease, stageRelease } from '../lib/slot-release.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ati-slot-build-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'checkout')
  await mkdir(source)
  execFileSync('git', ['init', '-q'], { cwd: source })
  return { root, source }
}

test('snapshot uses the working version, includes new sources and respects deletions and ignores', async t => {
  const { root, source } = await fixture(t)
  const copy = join(root, 'copy')
  await writeFile(join(source, '.gitignore'), 'cache/\n')
  await writeFile(join(source, 'tracked'), 'original')
  await writeFile(join(source, 'deleted'), 'original')
  execFileSync('git', ['add', '.'], { cwd: source })
  await writeFile(join(source, 'tracked'), 'edited')
  await rm(join(source, 'deleted'))
  await mkdir(join(source, 'cache'))
  await writeFile(join(source, 'cache', 'local'), 'ignored')
  await writeFile(join(source, 'new file'), 'new', { mode: 0o755 })
  await snapshotWorktree(source, copy)
  await writeFile(join(source, 'tracked'), 'changed after snapshot')
  assert.equal(await readFile(join(copy, 'tracked'), 'utf8'), 'edited')
  assert.equal(await readFile(join(copy, 'new file'), 'utf8'), 'new')
  if (process.platform !== 'win32') assert.ok((await lstat(join(copy, 'new file'))).mode & 0o100)
  assert.deepEqual((await readdir(copy)).sort(), ['.gitignore', 'new file', 'tracked'])
})

test('an unsuccessful test gate never publishes the candidate or changes an earlier release', async t => {
  const { root, source } = await fixture(t)
  await writeFile(join(source, 'package.json'), JSON.stringify({
    name: 'slot-fixture', version: '1.0.0', scripts: { 'test:run': 'node -e "process.exit(42)"' }
  }))
  await writeFile(join(source, 'pnpm-lock.yaml'), [
    "lockfileVersion: '9.0'", 'settings:', '  autoInstallPeers: true', '  excludeLinksFromLockfile: false',
    'importers:', '  .: {}', ''
  ].join('\n'))
  const releaseDir = join(root, 'new-release')
  await writeFile(join(root, 'old-release'), 'earlier release')
  await assert.rejects(stageRelease({ sourceDir: source, releaseDir }), /test:run failed/)
  assert.deepEqual((await readdir(root)).sort(), ['checkout', 'old-release'])
  assert.equal(await readFile(join(root, 'old-release'), 'utf8'), 'earlier release')
})

test('release resolution is confined to its own directory and previous releases are never overwritten', async t => {
  const { root, source } = await fixture(t)
  const release = join(root, 'release')
  await mkdir(release)
  await writeFile(join(root, 'outside'), 'another executable')
  await chmod(join(root, 'outside'), 0o755)
  await writeFile(join(release, 'release.json'), JSON.stringify({ executable: '../outside' }))
  await assert.rejects(resolveReleaseExecutable(release), /outside the release/)
  await assert.rejects(stageRelease({ sourceDir: source, releaseDir: release }), /already exists/)
})

test('manual preview builds into its own slot with the local compiler and keeps its runtime after the checkout is removed', async t => {
  const { root, source } = await fixture(t)
  const candidate = join(root, 'preview-candidate')
  const finalDir = join(root, 'A')
  const dep = join(source, 'node_modules', 'installed-dep')
  const electron = join(source, 'node_modules', 'electron')
  const compiler = join(source, 'node_modules', 'electron-vite')
  await mkdir(join(electron, 'dist'), { recursive: true })
  await mkdir(compiler)
  await mkdir(dep)
  await mkdir(join(source, 'resources'))
  await mkdir(join(source, 'out'))
  await writeFile(join(source, 'package.json'), '{"main":"out/main/index.js"}')
  await writeFile(join(source, 'out', 'old-file'), 'already open in pnpm dev')
  await writeFile(join(source, 'resources', 'fixture'), 'resources')
  await writeFile(join(dep, 'native-binary'), 'original runtime')
  await symlink(dep, join(source, 'node_modules', 'linked-dep'), process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(join(electron, 'package.json'), '{}')
  await writeFile(join(electron, 'path.txt'), 'electron')
  await writeFile(join(electron, 'dist', 'electron'), 'installed Electron executable', { mode: 0o755 })
  await writeFile(join(compiler, 'package.json'), '{"bin":{"electron-vite":"vite.cjs"}}')
  await writeFile(join(compiler, 'vite.cjs'), `
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    const path = require('node:path')
    const [command, flag, output] = process.argv.slice(2)
    assert.equal(command, 'build')
    assert.equal(flag, '--outDir')
    fs.mkdirSync(path.join(output, 'main'), { recursive: true })
    fs.writeFileSync(path.join(output, 'main/index.js'), 'new bundle')
  `)
  const external = join(root, 'external')
  const externalLink = join(source, 'node_modules', 'workspace-dep')
  await mkdir(external)
  await symlink(external, externalLink, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(stagePreviewRelease({ sourceDir: source, releaseDir: candidate, finalDir }), /outside its source tree/)
  await rm(externalLink)
  await stagePreviewRelease({ sourceDir: source, releaseDir: candidate, finalDir })
  assert.deepEqual(await readdir(join(source, 'out')), ['old-file'])
  await rename(candidate, finalDir)
  await rm(source, { recursive: true })
  const launch = await resolveReleaseLaunch(finalDir)
  assert.equal(await readFile(launch.executable, 'utf8'), 'installed Electron executable')
  assert.deepEqual(launch.args, ['.'])
  assert.equal(await readFile(join(finalDir, 'out/main/index.js'), 'utf8'), 'new bundle')
  assert.equal(await readFile(join(finalDir, 'resources/fixture'), 'utf8'), 'resources')
  assert.equal(await readFile(join(finalDir, 'node_modules/linked-dep/native-binary'), 'utf8'), 'original runtime')
})
