import { crc32 } from 'node:zlib'

export const MAX_ZIP_ENTRIES = 60000
// ZIP32 字段的边界；控制台会提前生成独立小卷，避免整批 512 MiB 中途断流。
export const MAX_ZIP_BYTES = 0xffffffff - 1024 * 1024

/** 连接取消只终止迭代；传输中真正的读取/审计错误仍使响应失败。 */
export function sessionLogZipStream(files) {
  const iterator = sessionLogZip(files)
  let cancelled = false
  return new ReadableStream({
    async pull(controller) {
      try {
        const next = await iterator.next()
        if (!cancelled) next.done ? controller.close() : controller.enqueue(next.value)
      } catch (error) {
        if (!cancelled) controller.error(error)
      }
    },
    async cancel() {
      cancelled = true
      // A pending storage read may reject while the caller is cancelling.
      await iterator.return().catch(() => {})
    },
  })
}

/** ZIP32 流式 DEFLATE：正文随背压压缩，只保留有界中央目录；取消会销毁上游迭代器。 */
export async function* sessionLogZip(files, { maxBytes = MAX_ZIP_BYTES } = {}) {
  const directory = []
  let offset = 0
  function bytes(chunk) {
    offset += chunk.length
    if (offset > maxBytes) throw new Error('ZIP 超过 ZIP32 大小边界，请使用分卷导出')
    return chunk
  }
  for await (const { name, chunks } of files) {
    // 文件名必须是单层安全路径，不能在解压目录之外写文件。
    if (!/^[A-Za-z0-9._-]+\.json$/u.test(name) || name.length > 200 || directory.length >= MAX_ZIP_ENTRIES)
      throw new Error('ZIP 文件名或数量无效')
    const filename = Buffer.from(name)
    const localOffset = offset
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0808, 6) // UTF-8 + trailing data descriptor
    local.writeUInt16LE(8, 8) // DEFLATE
    local.writeUInt16LE(33, 12) // 1980-01-01
    local.writeUInt16LE(filename.length, 26)
    yield bytes(local)
    yield bytes(filename)
    let size = 0, compressedSize = 0, checksum = 0
    async function* measured() {
      for await (const chunk of chunks) {
        const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        if (size + buffer.length > maxBytes) throw new Error('单个会话超过 ZIP32 大小边界，无法生成完整 ZIP')
        size += buffer.length
        checksum = crc32(buffer, checksum)
        yield buffer
      }
    }
    const compressed = ReadableStream.from(measured()).pipeThrough(new CompressionStream('deflate-raw'))
    for await (const buffer of compressed) {
      compressedSize += buffer.length
      yield bytes(buffer)
    }
    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50)
    descriptor.writeUInt32LE(checksum, 4)
    descriptor.writeUInt32LE(compressedSize, 8)
    descriptor.writeUInt32LE(size, 12)
    yield bytes(descriptor)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0808, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(33, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(compressedSize, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(filename.length, 28)
    central.writeUInt32LE(localOffset, 42)
    directory.push({ central, filename })
  }
  const directoryOffset = offset
  for (const { central, filename } of directory) {
    yield bytes(central)
    yield bytes(filename)
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(directory.length, 8)
  end.writeUInt16LE(directory.length, 10)
  end.writeUInt32LE(offset - directoryOffset, 12)
  end.writeUInt32LE(directoryOffset, 16)
  yield bytes(end)
}
