import "server-only"

import { crc32 } from "node:zlib"

/**
 * A streaming .zip writer, store only (spec 10): the media is already
 * compressed, so files are copied as they arrive and never held whole in
 * memory. Sizes and CRC follow each file in a data descriptor (flag bit 3);
 * names are UTF-8 (bit 11). No zip64: an export stays well under 4 GB.
 */

export interface ZipEntry {
  name: string
  /** Opened only when the entry is written; null leaves the entry out. */
  open: () => Promise<ReadableStream<Uint8Array> | Uint8Array | null>
}

const FLAGS = 0x0008 | 0x0800
const LIMIT = 0xffffffff

function dosDateTime(date: Date) {
  return {
    time:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      Math.floor(date.getSeconds() / 2),
    date:
      ((date.getFullYear() - 1980) << 9) |
      ((date.getMonth() + 1) << 5) |
      date.getDate(),
  }
}

function header(size: number, fill: (view: DataView) => void): Uint8Array {
  const bytes = new Uint8Array(size)
  fill(new DataView(bytes.buffer))
  return bytes
}

export function zipStream(
  entries: ZipEntry[],
  now = new Date()
): ReadableStream<Uint8Array> {
  const { time, date } = dosDateTime(now)
  const written: {
    name: Uint8Array
    crc: number
    size: number
    offset: number
  }[] = []
  let offset = 0
  const queue = [...entries]
  const missing: string[] = []
  let noted = false

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const push = (chunk: Uint8Array) => {
        controller.enqueue(chunk)
        offset += chunk.byteLength
      }
      // Each pull writes something or closes: a pull that enqueues nothing
      // is not called again, so skipped files loop here instead.
      for (;;) {
        const entry = queue.shift()
        if (entry) {
          const source = await entry.open()
          if (!source) {
            missing.push(entry.name)
            continue
          }
          const name = new TextEncoder().encode(entry.name)
          const start = offset
          push(
            header(30 + name.length, (view) => {
              view.setUint32(0, 0x04034b50, true)
              view.setUint16(4, 20, true)
              view.setUint16(6, FLAGS, true)
              view.setUint16(8, 0, true) // stored
              view.setUint16(10, time, true)
              view.setUint16(12, date, true)
              // CRC and sizes come in the data descriptor.
              view.setUint16(26, name.length, true)
              new Uint8Array(view.buffer).set(name, 30)
            })
          )
          let crc = 0
          let size = 0
          const take = (chunk: Uint8Array) => {
            crc = crc32(chunk, crc)
            size += chunk.byteLength
            push(chunk)
          }
          if (source instanceof Uint8Array) take(source)
          else {
            const reader = source.getReader()
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              take(value)
            }
          }
          if (size > LIMIT || offset > LIMIT)
            throw new Error("The export is too large for a zip file.")
          push(
            header(16, (view) => {
              view.setUint32(0, 0x08074b50, true)
              view.setUint32(4, crc >>> 0, true)
              view.setUint32(8, size, true)
              view.setUint32(12, size, true)
            })
          )
          written.push({ name, crc: crc >>> 0, size, offset: start })
          return
        }
        // A note on what couldn't be read goes in place of those files.
        if (missing.length && !noted) {
          noted = true
          const text = `These files couldn't be read when the export was made:\r\n${missing.join("\r\n")}\r\n`
          queue.push({
            name: "MISSING.txt",
            open: async () => new TextEncoder().encode(text),
          })
          continue
        }
        // Central directory, then its end record.
        const directoryStart = offset
        for (const file of written)
          push(
            header(46 + file.name.length, (view) => {
              view.setUint32(0, 0x02014b50, true)
              view.setUint16(4, 20, true)
              view.setUint16(6, 20, true)
              view.setUint16(8, FLAGS, true)
              view.setUint16(10, 0, true)
              view.setUint16(12, time, true)
              view.setUint16(14, date, true)
              view.setUint32(16, file.crc, true)
              view.setUint32(20, file.size, true)
              view.setUint32(24, file.size, true)
              view.setUint16(28, file.name.length, true)
              view.setUint32(42, file.offset, true)
              new Uint8Array(view.buffer).set(file.name, 46)
            })
          )
        const directorySize = offset - directoryStart
        push(
          header(22, (view) => {
            view.setUint32(0, 0x06054b50, true)
            view.setUint16(8, written.length, true)
            view.setUint16(10, written.length, true)
            view.setUint32(12, directorySize, true)
            view.setUint32(16, directoryStart, true)
          })
        )
        controller.close()
        return
      }
    },
  })
}
