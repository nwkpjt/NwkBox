import { createHash } from 'node:crypto'
import { createReadStream, readdirSync, writeFileSync } from 'node:fs'
const sums = []
for (const filename of readdirSync('release')
  .filter((x) => /\.(deb|AppImage|exe)$/.test(x))
  .sort()) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream('release/' + filename)) hash.update(chunk)
  sums.push(hash.digest('hex') + '  ' + filename)
}
if (!sums.length) throw new Error('No installers')
writeFileSync('release/SHA256SUMS', sums.join('\n') + '\n')
