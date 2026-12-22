/**
 * 终端退出后，仍驻留托盘的主进程可能继续写日志。
 * 只处理标准输出流的断管，不能在进程级别忽略其他管道的 EPIPE。
 */
function onOutputError(this: NodeJS.WriteStream, error: NodeJS.ErrnoException): void {
  if (error.code === 'EPIPE') return
  // 没有其他接收者时保留 EventEmitter 对未处理错误的抛出行为。
  if (this.listenerCount('error') === 1) throw error
}

export function guardDesktopOutput(stream: NodeJS.WriteStream): void {
  if (!stream.listeners('error').includes(onOutputError)) {
    stream.prependListener('error', onOutputError)
  }
}
