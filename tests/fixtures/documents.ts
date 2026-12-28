import JSZip from 'jszip'

export function pdfFile(text: string) {
  const stream = 'BT /F1 16 Tf 30 50 Td (' + text + ') Tj ET\n'
  const objects = [
    '<</Type /Catalog /Pages 2 0 R>>',
    '<</Type /Pages /Kids [3 0 R] /Count 1>>',
    '<</Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources <</Font <</F1 4 0 R>>>> /Contents 5 0 R>>',
    '<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>',
    '<</Length ' + stream.length + '>>\nstream\n' + stream + 'endstream',
  ]
  let file = '%PDF-1.4\n'
  let xref = 'xref\n0 6\n0000000000 65535 f \n'
  objects.forEach((object, index) => {
    xref += String(file.length).padStart(10, '0') + ' 00000 n \n'
    file += index + 1 + ' 0 obj\n' + object + '\nendobj\n'
  })
  return Buffer.from(
    file + xref + 'trailer\n<</Size 6 /Root 1 0 R>>\nstartxref\n' + file.length + '\n%%EOF\n',
  )
}

export function docxFile() {
  const doc = new JSZip()
  doc.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  )
  doc.file(
    'word/document.xml',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>test</w:t></w:r></w:p></w:body></w:document>',
  )
  return doc
}
