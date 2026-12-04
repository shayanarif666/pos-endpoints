import { useState } from "react"

/*
 * A small Markdown view for the "Information" dialog: headings, paragraphs, lists, tables, code
 * blocks, `code` and **bold**. Copy / Download give the same Markdown as one file (for an AI assistant).
 */

function inline(text, keyBase) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts.map((part, index) => {
    const key = `${keyBase}-${index}`
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1) {
      return (
        <code key={key} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-800">
          {part.slice(1, -1)}
        </code>
      )
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 3) {
      return <strong key={key}>{inline(part.slice(2, -2), key)}</strong>
    }
    return part
  })
}

const rowCells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim())

// Markdown → blocks: { kind: h1 | h2 | h3 | p | ul | ol | code | table, ... }.
function blocksOf(markdown) {
  const lines = markdown.split("\n")
  const blocks = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }
    if (line.startsWith("```")) {
      const code = []
      i += 1
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++])
      i += 1
      blocks.push({ kind: "code", text: code.join("\n") })
      continue
    }
    const heading = /^(#{1,3}) (.*)$/.exec(line)
    if (heading) {
      blocks.push({ kind: `h${heading[1].length}`, text: heading[2] })
      i += 1
      continue
    }
    if (line.startsWith("|")) {
      const rows = []
      while (i < lines.length && lines[i].startsWith("|")) rows.push(lines[i++])
      blocks.push({ kind: "table", head: rowCells(rows[0]), rows: rows.slice(2).map(rowCells) })
      continue
    }
    const listRe = /^(\s*)(-|\d+\.) (.*)$/
    if (listRe.test(line)) {
      const ordered = /^\s*\d+\./.test(line)
      const items = []
      while (i < lines.length && lines[i].trim()) {
        const item = listRe.exec(lines[i])
        if (item) items.push({ text: item[3], nested: item[1].length > 0 })
        else if (items.length) items[items.length - 1].text += ` ${lines[i].trim()}`
        i += 1
      }
      blocks.push({ kind: ordered ? "ol" : "ul", items })
      continue
    }
    const para = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,3} |```|\||\s*(-|\d+\.) )/.test(lines[i])) para.push(lines[i++])
    blocks.push({ kind: "p", text: para.join(" ") })
  }
  return blocks
}

function Block({ block, index }) {
  const key = `b${index}`
  switch (block.kind) {
    case "h1":
      return <h2 className="text-xl font-bold text-slate-900">{inline(block.text, key)}</h2>
    case "h2":
      return <h3 className="mt-2 border-b border-slate-200 pb-1 text-lg font-semibold text-slate-800">{inline(block.text, key)}</h3>
    case "h3":
      return <h4 className="text-base font-semibold text-slate-800">{inline(block.text, key)}</h4>
    case "code":
      return <pre className="overflow-auto rounded-md bg-slate-900 p-4 font-mono text-xs leading-5 text-slate-100">{block.text}</pre>
    case "table":
      return (
        <div className="overflow-auto rounded-md border border-slate-200">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                {block.head.map((cell, c) => (
                  <th key={c} className="px-3 py-2 font-bold">{inline(cell, `${key}h${c}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="border-t border-slate-100 align-top">
                  {row.map((cell, c) => (
                    <td key={c} className="px-3 py-2 text-slate-700">{inline(cell, `${key}r${r}c${c}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case "ul":
    case "ol": {
      const List = block.kind === "ol" ? "ol" : "ul"
      return (
        <List className={`space-y-1 pl-5 text-sm leading-6 text-slate-700 ${block.kind === "ol" ? "list-decimal" : "list-disc"}`}>
          {block.items.map((item, n) => (
            <li key={n} className={item.nested ? "ml-5 list-[circle]" : ""}>{inline(item.text, `${key}i${n}`)}</li>
          ))}
        </List>
      )
    }
    default:
      return <p className="text-sm leading-6 text-slate-700">{inline(block.text, key)}</p>
  }
}

export function GuideView({ markdown, fileName = "guide.md" }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(markdown)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard API unavailable (e.g. insecure context): Download still works.
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }))
    const link = document.createElement("a")
    link.href = url
    link.download = fileName
    link.click()
    URL.revokeObjectURL(url)
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-[#4990e2]/30 bg-[#f5f9ff] px-3 py-2 text-sm text-slate-600">
        <span className="min-w-0 flex-1">For the POS developer: copy or download this guide and give it to your AI assistant (e.g. Claude Code) as the full spec.</span>
        <button type="button" onClick={copy} className="h-8 rounded-md border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-600 hover:bg-slate-50">
          {copied ? "Copied!" : "Copy Markdown"}
        </button>
        <button type="button" onClick={download} className="h-8 rounded-md border border-slate-300 bg-white px-3 text-xs font-semibold text-[#4990e2] hover:bg-slate-50">
          Download .md
        </button>
      </div>
      {blocksOf(markdown).map((block, index) => (
        <Block key={index} block={block} index={index} />
      ))}
    </div>
  )
}
