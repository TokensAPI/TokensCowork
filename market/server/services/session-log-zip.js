import { crc32 } from 'node:zlib'

export const MAX_ZIP_ENTRIES = 60000 // 兼容直连接口的既有上限。
// 0xffff is the ZIP64 sentinel, so prepared classic ZIP entries stop one short of it.
export const ZIP32_MAX_ENTRIES = 65534
export const MAX_ZIP_BYTES = 0xffffffff - 1024 * 1024
export const ZIP_END_BYTES = 22

function filenameBytes(name) {
  if (!/^[A-Za-z0-9._-]+\.json$/u.test(name) || name.length > 200) throw new Error('ZIP 文件名无效')
  return Buffer.from(name)
}

/** 单项在完整 ZIP 内的全部开销：本地头、两个文件名、描述符、中央目录头。 */
export function zipEntryBytes(name, compressedSize) {
  return 30 + 16 + 46 + 2 * filenameBytes(name).length + compressedSize
}

/** 每份 JSON 只压缩一次；统计在正文流经时更新，不缓存原文或压缩结果。 */
export async function* deflateZipEntry(chunks, entry, { maxBytes = MAX_ZIP_BYTES } = {}) {
  entry.size = 0; entry.compressedSize = 0; entry.checksum = 0
  async function* measured() {
    for await (const chunk of chunks) {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      entry.size += buffer.length
      if (entry.size > maxBytes) throw new Error('单个会话超过 ZIP32 大小边界，无法生成完整 ZIP')
      entry.checksum = crc32(buffer, entry.checksum)
      yield buffer
    }
  }
  const compressed = ReadableStream.from(measured()).pipeThrough(new CompressionStream('deflate-raw'))
  for await (const buffer of compressed) {
    entry.compressedSize += buffer.length
    if (entry.compressedSize > maxBytes) throw new Error('单项压缩结果超过 ZIP32 大小边界')
    yield buffer
  }
}

/** 连接取消只终止迭代；真实读取/审计错误仍使响应失败。 */
export function sessionLogZipStream(files) {
  const iterator = sessionLogZip(files)
  let cancelled = false
  return new ReadableStream({
    async pull(controller) {
      try {
        const next = await iterator.next()
        if (!cancelled) next.done ? controller.close() : controller.enqueue(next.value)
      } catch (error) { if (!cancelled) controller.error(error) }
    },
    async cancel() { cancelled = true; await iterator.return().catch(() => {}) },
  })
}

/** 兼容直出 API：同样复用流式压缩器与 ZIP 封装，不另造格式。 */
export async function* sessionLogZip(files, options = {}) {
  async function* compressed() {
    for await (const file of files) {
      const entry = { name: file.name }
      entry.chunks = deflateZipEntry(file.chunks, entry, options)
      yield entry
    }
  }
  yield* sessionLogZipCompressed(compressed(), { ...options, maxEntries: MAX_ZIP_ENTRIES })
}

/** 已压缩项只复制到 ZIP；只保留有界中央目录，不重新压缩或缓存整卷。 */
export async function* sessionLogZipCompressed(files, { maxBytes = MAX_ZIP_BYTES, maxEntries = ZIP32_MAX_ENTRIES } = {}) {
  const directory = []
  let offset = 0
  function bytes(chunk) {
    offset += chunk.length
    if (offset > maxBytes) throw new Error('ZIP 超过 ZIP32 大小边界，请使用分卷导出')
    return chunk
  }
  for await (const entry of files) {
    if (directory.length >= maxEntries) throw new Error('ZIP 项数超过 ZIP32 边界')
    const filename = filenameBytes(entry.name), localOffset = offset
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0808, 6); local.writeUInt16LE(8, 8)
    local.writeUInt16LE(33, 12); local.writeUInt16LE(filename.length, 26)
    yield bytes(local); yield bytes(filename)
    let copied = 0
    for await (const chunk of entry.chunks) { copied += chunk.length; yield bytes(chunk) }
    if (copied !== entry.compressedSize || !Number.isSafeInteger(entry.size) || entry.size > MAX_ZIP_BYTES)
      throw new Error('ZIP 压缩项大小不一致')
    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50); descriptor.writeUInt32LE(entry.checksum, 4)
    descriptor.writeUInt32LE(entry.compressedSize, 8); descriptor.writeUInt32LE(entry.size, 12)
    yield bytes(descriptor)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0808, 8); central.writeUInt16LE(8, 10); central.writeUInt16LE(33, 14)
    central.writeUInt32LE(entry.checksum, 16); central.writeUInt32LE(entry.compressedSize, 20)
    central.writeUInt32LE(entry.size, 24); central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(localOffset, 42)
    directory.push({ central, filename })
  }
  const directoryOffset = offset
  for (const { central, filename } of directory) { yield bytes(central); yield bytes(filename) }
  const end = Buffer.alloc(ZIP_END_BYTES)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(directory.length, 8); end.writeUInt16LE(directory.length, 10)
  end.writeUInt32LE(offset - directoryOffset, 12); end.writeUInt32LE(directoryOffset, 16)
  yield bytes(end)
}
