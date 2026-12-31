import { expect, it } from 'vitest'
import JSZip from 'jszip'
import { docxFile, pdfFile } from './fixtures/documents'
import { extract } from '../src/workers/extract'
import { limits, validateImage } from '../src/core/images'
import { createCanvas } from '@napi-rs/canvas'

it('extracts PDF text and handles scans without OCR', async () => {
  const attachment = await extract('doc.pdf', pdfFile('hello'))
  expect(attachment.text?.trim()).toBe('hello')
  await expect(extract('empty.pdf', pdfFile(''))).rejects.toMatchObject({ kind: 'attachment_empty' })
})

it('extracts raw DOCX text and rejects macro archives', async () => {
  const doc = docxFile()
  const file = await extract('doc.docx', await doc.generateAsync({ type: 'nodebuffer' }))
  expect(file.text?.trim()).toBe('test')
  doc.file('word/vbaProject.bin', 'macro')
  await expect(extract('macro.docx', await doc.generateAsync({ type: 'nodebuffer' }))).rejects.toMatchObject({
    kind: 'attachment_invalid',
  })
})

it('rejects reported archive expansion before inflating large entries', async () => {
  const doc = new JSZip()
  doc.file('word/document.xml', 'x')
  const buf = await doc.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  const directory = buf.lastIndexOf(Buffer.from('PK\x01\x02'))
  buf.writeUInt32LE(limits.expanded + 1, directory + 24)
  await expect(extract('huge.docx', buf)).rejects.toMatchObject({ kind: 'attachment_limit' })
})

it('verifies image signatures, extension and pixel limits', async () => {
  const canvas = createCanvas(8, 8)
  for (const format of ['png', 'jpeg', 'webp'] as const) {
    const image = format === 'png' ? canvas.encodeSync('png') : canvas.encodeSync(format)
    const result = await extract('attachment.' + format, image)
    expect(result.mime).toBe('image/' + format)
    expect(result.dataUrl).toBe('data:image/' + format + ';base64,' + image.toString('base64'))
  }
  const bytes = canvas.encodeSync('png')
  await expect(extract('x.jpg', bytes)).rejects.toMatchObject({ kind: 'attachment_invalid' })
  bytes.writeUInt32BE(100_000_000, 16)
  expect(() => validateImage(bytes)).toThrow()
})

it('bounds text, invalid filenames and binary payloads', async () => {
  expect((await extract('test.ts', Buffer.from('Привет'))).text).toBe('Привет')
  await expect(extract('doc.txt', Buffer.from([0, 1, 2]))).rejects.toThrow()
  await expect(extract('../test.ts', Buffer.from('hello'))).rejects.toThrow()
  await expect(extract('fake.png', Buffer.from('hello'))).rejects.toThrow()
  await expect(extract('huge.md', Buffer.alloc(limits.bytes + 1))).rejects.toMatchObject({
    kind: 'attachment_limit',
  })
  await expect(extract('code.js', Buffer.from('a'.repeat(limits.text + 1)))).rejects.toMatchObject({
    kind: 'attachment_limit',
  })
})
