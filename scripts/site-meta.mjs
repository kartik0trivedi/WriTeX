// Gives each User Guide page its own description and canonical address, and writes sitemap.xml.
import fs from 'node:fs'

const SITE = 'https://kartiktrivedi.in/WriTeX/'
const dir = '_site/guide/'
const descriptions = JSON.parse(fs.readFileSync('guide/descriptions.json', 'utf8'))
const chapters = [...fs.readFileSync('guide/src/SUMMARY.md', 'utf8').matchAll(/\]\(([\w-]+)\.md\)/g)].map((m) => m[1])
const urls = [SITE]

for (const [i, name] of chapters.entries()) {
  const description = descriptions[name]
  if (!description) throw new Error(`guide/descriptions.json has no entry for "${name}"`)
  const url = i === 0 ? `${SITE}guide/` : `${SITE}guide/${name}.html`
  urls.push(url)
  // mdBook writes the first chapter twice: as index.html and under its own name
  for (const file of i === 0 ? ['index.html', `${name}.html`] : [`${name}.html`]) {
    let html = fs.readFileSync(dir + file, 'utf8')
    if (i === 0) html = html.replace(/<title>.*?<\/title>/, '<title>WriTeX User Guide</title>')
    const title = /<title>(.*?)<\/title>/.exec(html)[1]
    const meta = /<meta name="description" content="[^"]*">/
    if (!meta.test(html)) throw new Error(`No description tag in ${file}`)
    html = html.replace(
      meta,
      `<meta name="description" content="${description}">
        <link rel="canonical" href="${url}">
        <meta property="og:type" content="article">
        <meta property="og:site_name" content="WriTeX">
        <meta property="og:title" content="${title}">
        <meta property="og:description" content="${description}">
        <meta property="og:url" content="${url}">
        <meta property="og:image" content="${SITE}social.png">
        <meta name="twitter:card" content="summary_large_image">`
    )
    fs.writeFileSync(dir + file, html)
  }
}

fs.writeFileSync(
  '_site/sitemap.xml',
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}
</urlset>
`
)
