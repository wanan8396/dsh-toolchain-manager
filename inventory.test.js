import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { discoverToolchains } from './inventory.js'
import { apply } from './index.js'

function fixture(t) {
  const root = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'dsh-toolchains-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = (name, data, mode = 0o644) => {
    const target = path.join(root, name)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, data, { mode })
    return target
  }
  const link = (from, to) => {
    const target = path.join(root, to)
    mkdirSync(path.dirname(target), { recursive: true })
    symlinkSync(path.join(root, from), target)
  }
  const inspect = (env = {}, arch = 'arm64') => Object.fromEntries(
    discoverToolchains({ root, env, arch, home: root, systemJvms: [] }).map((row) => [row.id, row]),
  )
  return { root, file, link, inspect }
}

function elf(machine, encoding = 1) {
  const data = Buffer.alloc(64)
  data.writeUInt32BE(0x7f454c46)
  data[4] = 2
  data[5] = encoding
  if (encoding === 1) data.writeUInt16LE(machine, 18)
  else data.writeUInt16BE(machine, 18)
  return data
}

const launcher = '#!/bin/sh\nexit 97\n'

test('finds off-PATH Kotlin and Gradle; reports missing tools without install actions', (t) => {
  const { root, file, link, inspect } = fixture(t)
  const kotlin = file('sources/kotlin-cli-1.4.31/bin/kotlinc', launcher, 0o755)
  file('sources/gradle-custom/bin/gradle', launcher, 0o755)
  file('sources/gradle-custom/lib/gradle-launcher-8.14.1.jar', '')
  let rows = inspect({ GRADLE_HOME: path.join(root, 'sources/gradle-custom') })
  assert.deepEqual([rows.kotlin.path, rows.kotlin.version, rows.kotlin.status], [kotlin, '1.4.31', 'off-path'])
  assert.deepEqual([rows.gradle.version, rows.gradle.status], ['8.14.1', 'off-path'])
  assert.equal(rows.maven.status, 'missing')
  assert.equal(rows.kotlin.removable, false)
  assert.equal(rows.maven.install, null)
  link('sources/kotlin-cli-1.4.31/bin/kotlinc', 'bin/kotlinc')
  rows = inspect({ PATH: path.join(root, 'bin') })
  assert.equal(rows.kotlin.status, 'path')
  assert.equal(rows.kotlin.version, '1.4.31')
  assert.equal(rows.kotlin.details.length, 0)
})

test('compares the active java and javac versions and deduplicates JDK homes', (t) => {
  const { root, file, link, inspect } = fixture(t)
  file('sources/jdk-21/release', 'JAVA_VERSION="21.0.13"\n')
  file('sources/jdk-21/bin/java', elf(183), 0o755)
  file('sources/jdk-11/release', 'JAVA_VERSION="11.0.33"\n')
  file('sources/jdk-11/bin/java', elf(183), 0o755)
  file('sources/jdk-11/bin/javac', elf(183), 0o755)
  link('sources/jdk-21/bin/java', 'bin/java')
  link('sources/jdk-11/bin/javac', 'bin/javac')
  link('sources/jdk-11', 'jdk')
  const rows = inspect({ PATH: path.join(root, 'bin') })
  assert.equal(rows.javac.version, '11.0.33')
  assert.equal(rows.javac.issue, 'java-version-mismatch')
  assert.equal(rows.jdk.details.length, 1)
  assert.equal(rows.jdk.version, '11.0.33')
})

test('detects real SDK packages and uses ELF headers, not host directory names', (t) => {
  const { root, file, link, inspect } = fixture(t)
  file('sdk/platforms/android-33/android.jar', 'sdk marker')
  file('sdk/platforms/android-35/source.properties', 'AndroidVersion.ApiLevel=35')
  file('sdk/build-tools/33.0.2/source.properties', 'Pkg.Revision=33.0.2')
  const sdkAapt2 = file('sdk/build-tools/33.0.2/aapt2', elf(183), 0o755)
  link('sdk/build-tools/33.0.2', 'sdk/build-tools/33.0.0')
  file('sdk/platform-tools/source.properties', 'Pkg.Revision=37.0.3')
  file('sdk/platform-tools/adb', elf(62), 0o755)
  file('sdk/platform-tools/fastboot', elf(183, 2), 0o644)
  file('sdk/ndk/25.2.9519653/source.properties', 'Pkg.Revision=25.2.9519653')
  file('sdk/ndk/25.2.9519653/toolchains/llvm/prebuilt/linux-x86_64/bin/clang', elf(183), 0o755)
  const rows = inspect({ ANDROID_HOME: path.join(root, 'sdk') })
  assert.equal(rows['android-sdk'].version, 'API 33')
  assert.equal(rows['android-build-tools'].details.length, 1)
  assert.equal(rows['android-ndk'].arch, 'arm64')
  assert.equal(rows.adb.status, 'arch-mismatch')
  assert.equal(rows.adb.arch, 'x64')
  assert.equal(rows.adb.version, '37.0.3')
  assert.equal(rows.fastboot.status, 'not-executable')
  assert.equal(rows.aapt2.path, sdkAapt2)
  assert.equal(rows.aapt2.status, 'off-path')
  assert.equal(inspect({}, 'x64').adb.status, 'off-path')
})

test('registers the existing host route and returns inventory on overview', async (t) => {
  const { root, file } = fixture(t)
  file('sources/kotlin-cli-1.4.31/bin/kotlinc', launcher, 0o755)
  const old = process.env.DSH_DEPENDENCY_ROOT
  process.env.DSH_DEPENDENCY_ROOT = root
  t.after(() => {
    if (old === undefined) delete process.env.DSH_DEPENDENCY_ROOT
    else process.env.DSH_DEPENDENCY_ROOT = old
  })
  let route
  let dispose
  apply({ effect(callback) { dispose = callback() }, webServer: { register(value) { route = value; return () => { route = null } } } })
  assert.equal(route.path, '/plugins/toolchain-manager')
  const [status, body] = await new Promise((resolve) => {
    let status
    route.handler({ url: '/plugins/toolchain-manager/overview', method: 'GET' }, {
      writeHead(value) { status = value },
      end(raw) { resolve([status, JSON.parse(raw)]) },
    })
  })
  assert.equal(status, 200)
  assert.equal(body.root, root)
  assert(body.tools.some((row) => row.id === 'node'))
  assert(body.tools.some((row) => row.id === 'kotlin' && row.version === '1.4.31'))
  assert(Array.isArray(body.venvs))
  dispose()
  assert.equal(route, null)
})
