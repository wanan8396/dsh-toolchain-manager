/** Discover the JVM and Android toolchains without executing files found by scanning. */
import { accessSync, closeSync, constants, openSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const MACHINE = { 3: 'ia32', 40: 'arm', 62: 'x64', 183: 'arm64', 243: 'riscv64' }
const VERSION = '\\d[\\w.+-]*'
const versionIn = (text) => text.match(new RegExp(`^${VERSION}$`))?.[0] ?? ''
const newestFirst = (a, b) => b.localeCompare(a, 'en', { numeric: true })

function isFile(file) {
  try { return statSync(file).isFile() } catch { return false }
}

function real(file) {
  try { return realpathSync(file) } catch { return file }
}

function executable(file) {
  try { accessSync(file, constants.X_OK); return true } catch { return false }
}

function children(dir, limit = 64, match = null) {
  try {
    const entries = readdirSync(dir)
    return (match === null ? entries : entries.filter((name) => match.test(name))).sort(newestFirst).slice(0, limit)
  } catch {
    return []
  }
}

function prefix(file, limit) {
  if (!isFile(file)) return Buffer.alloc(0)
  let fd
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    const buffer = Buffer.alloc(limit)
    return buffer.subarray(0, readSync(fd, buffer, 0, limit, 0))
  } catch {
    return Buffer.alloc(0)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function prop(dir, key, name = 'source.properties') {
  for (const line of prefix(path.join(dir, name), 16 * 1024).toString('utf8').split('\n')) {
    const [field, ...value] = line.split('=')
    if (field.trim() === key) return value.join('=').trim().replace(/^"|"$/g, '')
  }
  return ''
}

function elfArch(file) {
  const bytes = prefix(file, 20)
  if (bytes.length < 20 || bytes.readUInt32BE(0) !== 0x7f454c46) return ''
  const encoding = bytes[5]
  const machine = encoding === 1 ? bytes.readUInt16LE(18) : encoding === 2 ? bytes.readUInt16BE(18) : 0
  // Unknown formats (including shell launchers) establish presence, not runtime compatibility.
  return MACHINE[machine] ?? ''
}

function uniquePaths(paths) {
  const keys = new Set()
  return paths.filter((file) => {
    if (!file || !path.isAbsolute(file)) return false
    const key = real(file)
    if (keys.has(key)) return false
    keys.add(key)
    return true
  })
}

function locations(dir, match) {
  return children(dir, 64, match).map((name) => path.join(dir, name))
}

const binHome = (file) => file ? path.dirname(path.dirname(real(file))) : ''
const javaVersion = (home) => home ? versionIn(prop(home, 'JAVA_VERSION', 'release')) : ''
const major = (version) => version.match(/^(?:1\.)?(\d+)/)?.[1]

function distributionVersion(home, tool) {
  const name = path.basename(home)
  if (tool === 'kotlin') {
    const build = versionIn(prefix(path.join(home, 'build.txt'), 256).toString().trim())
    const kotlinDir = new RegExp(`^(?:kotlin(?:-cli|-compiler)?|kotlinc)-(${VERSION})$`)
    return build || name.match(kotlinDir)?.[1] || path.basename(path.dirname(home)).match(kotlinDir)?.[1] || ''
  }
  const pattern = tool === 'gradle' ? /^gradle-launcher-(.+)\.jar$/ : /^maven-core-(.+)\.jar$/
  const jar = children(path.join(home, 'lib'), 256).map((entry) => entry.match(pattern)?.[1]).find(Boolean)
  return (jar && versionIn(jar)) || name.match(new RegExp(`^(?:gradle|(?:apache-)?maven)-(${VERSION})$`))?.[1] || ''
}

/** Each row keeps the original overview.tools shape. New rows are inventory only. */
function row(id, label, group, command, main, details = []) {
  const { path: file = '', version = '', arch = '', status = 'missing' } = main ?? {}
  return {
    id, label, group, command, path: file, version, arch, status, details,
    present: ['path', 'off-path', 'detected'].includes(status),
    owner: 'inventory', removable: false, removal: null, install: null, package: '', prefix: '',
  }
}

export function discoverToolchains({ root, env = process.env, arch = process.arch, home = os.homedir(), systemJvms = ['/usr/lib/jvm', '/usr/java'] }) {
  const pathDirs = (env.PATH ?? '').split(path.delimiter).filter((dir) => path.isAbsolute(dir))
  const pathFile = (name) => pathDirs.map((dir) => path.join(dir, name)).find((file) => isFile(file) && executable(file)) ?? ''
  const binary = (file, onPath, version = '', kind = 'location') => {
    const cpu = elfArch(file)
    return {
      kind, path: file, version, arch: cpu,
      status: cpu && cpu !== arch ? 'arch-mismatch' : !executable(file) ? 'not-executable' : onPath ? 'path' : 'off-path',
    }
  }
  const executeRank = { path: 0, 'off-path': 1, detected: 1, 'arch-mismatch': 2, 'not-executable': 3 }
  function commandRow(id, label, group, command, candidates, versionAtPath = () => '') {
    const active = pathFile(command)
    const knownVersion = candidates.find((candidate) => candidate.version && real(candidate.path) === real(active))?.version
    const usable = uniquePaths([active, ...candidates.map((candidate) => candidate.path)]).filter(isFile).map((file) => {
      const found = candidates.find((candidate) => candidate.path === file)
      const onPath = file === active
      return binary(file, onPath, onPath ? knownVersion || versionAtPath(real(file)) : found?.version)
    })
    // Prefer the shell's actual choice, even if it is for the wrong architecture.
    // Otherwise pick a native copy over an incompatible one.
    if (!active) usable.sort((a, b) => executeRank[a.status] - executeRank[b.status])
    return row(id, label, group, command, usable[0], usable.slice(1, 9))
  }

  const sources = path.join(root, 'sources')
  const managedBin = path.join(root, 'bin')
  const sdkman = path.join(home, '.sdkman', 'candidates')
  const java = pathFile('java')
  const javac = pathFile('javac')
  const jdkHomes = uniquePaths([
    env.JAVA_HOME, env.JDK_HOME, binHome(javac), binHome(java), path.join(root, 'jdk'), path.join(root, 'java'),
    ...systemJvms.flatMap((dir) => locations(dir, /^(?:java|jdk|openjdk|temurin|corretto)[-_\d]/i)),
    ...locations(path.join(sdkman, 'java'), /^(?:current|\d)/),
    ...locations(sources, /^(?:java|jdk|openjdk|temurin|corretto)[-_\d]/i),
    ...locations(path.join(home, 'Library', 'Java', 'JavaVirtualMachines'), /\.jdk$/).map((dir) => path.join(dir, 'Contents', 'Home')),
  ])
  const jdks = jdkHomes.flatMap((dir) => {
    const compiler = path.join(dir, 'bin', 'javac')
    if (!isFile(compiler) || !isFile(path.join(dir, 'bin', 'java'))) return []
    const info = binary(compiler, !!javac && real(compiler) === real(javac), javaVersion(dir), 'jdk')
    return [{ ...info, path: dir }]
  })
  const readyJdks = jdks.filter((entry) => entry.status === 'path' || entry.status === 'off-path')
  const jdk = row('jdk', 'JDK', 'jvm', '', readyJdks.length ? {
    ...readyJdks[0], status: 'detected',
    version: [...new Set(readyJdks.map((entry) => entry.version).filter(Boolean))].join(', '),
  } : jdks[0], jdks.slice(0, 12))
  const compiler = commandRow('javac', 'Java (javac)', 'jvm', 'javac', jdks.map((entry) => ({
    path: path.join(entry.path, 'bin', 'javac'), version: entry.version,
  })), (file) => javaVersion(binHome(file)))
  const runtimeMajor = major(javaVersion(binHome(java)))
  const compilerMajor = compiler.status === 'path' ? major(compiler.version) : undefined
  if (runtimeMajor && compilerMajor && runtimeMajor !== compilerMajor) compiler.issue = 'java-version-mismatch'

  function jvm(id, label, command, configured, pattern, nested = []) {
    const base = [configured, path.join(root, id), path.join(sdkman, id, 'current'), ...locations(sources, pattern)]
    const homes = uniquePaths(base.flatMap((dir) => dir ? [dir, ...nested.map((child) => path.join(dir, child))] : []))
    const candidates = homes.map((dir) => ({ path: path.join(dir, 'bin', command), version: distributionVersion(dir, id) }))
    candidates.push({ path: path.join(managedBin, command), version: distributionVersion(binHome(path.join(managedBin, command)), id) })
    return commandRow(id, label, 'jvm', command, candidates, (file) => distributionVersion(binHome(file), id))
  }

  const sdkRoots = uniquePaths([env.ANDROID_SDK_ROOT, env.ANDROID_HOME, path.join(root, 'sdk'), path.join(root, 'android-sdk'),
    path.join(home, 'Android', 'Sdk'), path.join(home, 'Library', 'Android', 'sdk'), '/opt/android-sdk', '/usr/lib/android-sdk'])
  const components = (subdir, kind, match, validate, version) => {
    const seen = new Set()
    return sdkRoots.flatMap((sdk) => locations(path.join(sdk, subdir), match).flatMap((dir) => {
      const resolved = real(dir)
      if (seen.has(resolved) || !validate(dir)) return []
      seen.add(resolved)
      return [{ kind, path: dir, version: version(dir), status: 'detected', sdk }]
    }))
  }
  const revision = (dir) => versionIn(prop(dir, 'Pkg.Revision')) || versionIn(path.basename(dir))
  const platform = components('platforms', 'platform', /^android-[\w.-]+$/, (dir) => isFile(path.join(dir, 'android.jar')),
    (dir) => prop(dir, 'AndroidVersion.ApiLevel') || path.basename(dir).slice(8))
  const build = components('build-tools', 'build-tools', /^\d/, (dir) => !!prop(dir, 'Pkg.Revision')
    && ['aapt', 'aapt2', 'apksigner', 'd8', 'zipalign'].some((tool) => isFile(path.join(dir, tool))), revision)
  const cli = components('cmdline-tools', 'cmdline-tools', /^(?:latest|\d.*)$/, (dir) => isFile(path.join(dir, 'bin', 'sdkmanager')), revision)
  const platformTools = sdkRoots.map((sdk) => path.join(sdk, 'platform-tools')).filter((dir) => isFile(path.join(dir, 'adb')) || isFile(path.join(dir, 'fastboot')))
  const sdk = sdkRoots.find((dir) => [...platform, ...build, ...cli].some((entry) => entry.sdk === dir)
    || platformTools.includes(path.join(dir, 'platform-tools')))
  const apiLevels = [...new Set(platform.map((entry) => entry.version).filter(Boolean))].sort(newestFirst)
  const sdkRow = row('android-sdk', 'Android SDK', 'android', '', sdk ? {
    path: sdk, version: apiLevels.length ? `API ${apiLevels.join(', ')}` : '', status: 'detected',
  } : null, [...platform, ...cli].slice(0, 16).map(({ sdk: _sdk, ...entry }) => entry))
  const buildVersions = [...new Set(build.map((entry) => entry.version).filter(Boolean))].sort(newestFirst)
  const buildRow = row('android-build-tools', 'Build Tools', 'android', '', build.length ? {
    ...build[0], path: path.dirname(build[0].path), version: buildVersions.join(', '),
  } : null, build.slice(0, 12).map(({ sdk: _sdk, ...entry }) => entry))

  const ndkRoots = uniquePaths([
    env.ANDROID_NDK_HOME, env.ANDROID_NDK_ROOT, env.NDK_HOME, path.join(root, 'ndk'),
    ...sdkRoots.flatMap((dir) => [path.join(dir, 'ndk-bundle'), ...locations(path.join(dir, 'ndk'), /^\d/)]),
    ...locations(sources, /^android-ndk-/),
  ])
  const ndks = ndkRoots.flatMap((dir) => {
    const version = revision(dir)
    if (!version || !prop(dir, 'Pkg.Revision')) return []
    const prebuilt = path.join(dir, 'toolchains', 'llvm', 'prebuilt')
    const variants = locations(prebuilt, /^(?:linux|darwin|windows)[-_]/).flatMap((variant) => {
      const clang = path.join(variant, 'bin', 'clang')
      return isFile(clang) ? [binary(clang, false, version, 'ndk')] : []
    }).sort((a, b) => executeRank[a.status] - executeRank[b.status])
    const main = variants[0]
    return [{ kind: 'ndk', path: dir, version, arch: main?.arch ?? '', status: main?.status === 'off-path' ? 'detected' : main?.status ?? 'detected' }]
  }).sort((a, b) => executeRank[a.status] - executeRank[b.status] || newestFirst(a.version, b.version))

  const sdkCommand = (command, dirs) => commandRow(command, command, 'android', command, [
    { path: path.join(managedBin, command), version: '' },
    ...dirs.map(([dir, bin, version]) => ({ path: path.join(dir, bin, command), version })),
    { path: path.join(root, 'android-arm64-bin', command), version: '' },
  ], (file) => revision(['apksigner', 'aapt', 'aapt2', 'zipalign', 'adb', 'fastboot'].includes(command) ? path.dirname(file) : binHome(file)))
  const platformBins = platformTools.map((dir) => [dir, '', revision(dir)])
  const buildBins = build.map((entry) => [entry.path, '', entry.version])
  return [
    compiler, jdk,
    jvm('kotlin', 'Kotlin (kotlinc)', 'kotlinc', env.KOTLIN_HOME, /^(?:kotlin(?:-cli|-compiler)?|kotlinc)(?:-|$)/, ['kotlinc']),
    jvm('gradle', 'Gradle', 'gradle', env.GRADLE_HOME, /^gradle(?:-\d|$)/),
    jvm('maven', 'Maven', 'mvn', env.MAVEN_HOME || env.M2_HOME, /^(?:apache-)?maven(?:-\d|$)/),
    sdkRow, buildRow, row('android-ndk', 'Android NDK', 'android', '', ndks[0], ndks.slice(0, 12)),
    sdkCommand('sdkmanager', cli.map((entry) => [entry.path, 'bin', entry.version])),
    ...['adb', 'fastboot'].map((command) => sdkCommand(command, platformBins)),
    ...['aapt', 'aapt2', 'apksigner', 'zipalign'].map((command) => sdkCommand(command, buildBins)),
  ]
}
