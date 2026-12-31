import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { extname } from 'node:path'
import { fromBufferPromise } from 'yauzl'
import { limits, validateImage } from '../core/images'
import { ProviderError } from '../core/errors'
import type { Attachment } from '../shared/types'

function invalid(): never {
  throw new ProviderError('attachment_invalid', 'attachment')
}

function checkSize(size: number, limit: number) {
  if (size > limit) throw new ProviderError('attachment_limit', 'attachment')
}

async function docx(buffer: Buffer) {
  const zip = await fromBufferPromise(buffer, { validateEntrySizes: true, strictFileNames: true })
  try {
    checkSize(zip.entryCount, limits.entries)
    const paths = new Set<string>()
    let bytes = 0
    for await (const entry of zip.eachEntry()) {
      const path = entry.fileName
      if (entry.isEncrypted() || paths.has(path) || /vbaProject\.bin$/i.test(path)) invalid()
      paths.add(path)
      checkSize(bytes + entry.uncompressedSize, limits.expanded)
      // Check actual inflation too. Never write archive paths to disk.
      const stream = await zip.openReadStreamPromise(entry)
      for await (const chunk of stream) {
        bytes += chunk.length
        checkSize(bytes, limits.expanded)
      }
    }
    if (!paths.has('[Content_Types].xml') || !paths.has('word/document.xml')) invalid()
  } finally {
    zip.close()
  }
  const mammoth = await import('mammoth')
  return (await mammoth.default.extractRawText({ buffer })).value
}

async function pdf(buffer: Buffer) {
  if (!buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) invalid()
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  // PDF.js treats an Electron utility process as a browser but it has no Web Worker.
  // Supply its local worker module for in-process parsing inside this isolated process.
  if (process.parentPort) {
    GlobalWorkerOptions.workerSrc = pathToFileURL(
      require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
    ).href
  }
  const task = getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
    useSystemFonts: false,
    disableFontFace: true,
    maxImageSize: limits.pixels,
    useWorkerFetch: false,
  })
  try {
    const document = await task.promise
    checkSize(document.numPages, limits.pages)
    let text = ''
    for (let index = 1; index <= document.numPages; index++) {
      const page = await document.getPage(index)
      const { items } = await page.getTextContent()
      for (const item of items) {
        if ('str' in item) text += item.str + (item.hasEOL ? '\n' : ' ')
        checkSize(text.length, limits.text)
      }
      text += '\n'
      page.cleanup()
    }
    return text
  } finally {
    await task.destroy()
  }
}

const textExtension =
  /^\.(txt|md|markdown|csv|tsv|log|json|jsonl|xml|yaml|yml|toml|ini|sql|sh|bash|ps1|py|rb|c|cpp|cc|cs|hpp|h|js|jsx|mjs|cjs|ts|tsx|rs|java|go|php|kt|swift|html|css|scss|vue|svelte|tex|lua|r|dart)$/i

export async function extract(name: string, bytes: Uint8Array): Promise<Attachment> {
  if (
    !(bytes instanceof Uint8Array) ||
    !bytes.length ||
    !name ||
    name.length > 255 ||
    /[\\/\p{Cc}]/u.test(name)
  )
    invalid()
  checkSize(bytes.length, limits.bytes)
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const file = { id: randomUUID(), name, size: bytes.length }
  const extension = extname(name).toLowerCase()
  let mime = 'text/plain'
  let text: string
  if (/^\.(png|jpg|jpeg|webp)$/.test(extension)) {
    mime = validateImage(bytes)
    if (mime !== 'image/' + extension.slice(1).replace(/^jpg$/, 'jpeg')) invalid()
    const { loadImage } = await import('@napi-rs/canvas')
    const decoded = await loadImage(buffer)
    checkSize(decoded.width * decoded.height, limits.pixels)
    return { ...file, mime, dataUrl: 'data:' + mime + ';base64,' + buffer.toString('base64') }
  }
  if (extension === '.docx') {
    mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    text = await docx(buffer)
  } else if (extension === '.pdf') {
    mime = 'application/pdf'
    text = await pdf(buffer)
  } else if (textExtension.test(extension)) {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    if (text.includes('\0') || text.startsWith('%PDF-')) invalid()
  } else {
    throw new ProviderError('attachment_format', 'type')
  }
  checkSize(text.length, limits.text)
  if (!text.trim()) throw new ProviderError('attachment_empty', 'text')
  return { ...file, mime, text }
}
