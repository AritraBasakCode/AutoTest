import type { Run } from './api'

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
const LABEL = { passed: 'Passed', failed: 'Failed', flagged: 'Flagged', not_verified: 'Not verified' } as const
const COLOR = { passed: '#16794a', failed: '#c4302b', flagged: '#b26a00', not_verified: '#6b7280' } as const

export function reportHtml(run: Run): string {
  const summary = run.summary!
  const areas = run.areas.map((area) => {
    const rows = [...area.checks]
      .sort((a, b) => ['failed', 'flagged', 'not_verified', 'passed'].indexOf(a.status) - ['failed', 'flagged', 'not_verified', 'passed'].indexOf(b.status))
      .map((check) => `<tr><td style="color:${COLOR[check.status]};font-weight:600;white-space:nowrap">${LABEL[check.status]}</td>
        <td>${escape(check.title)}${check.kind === 'flag' ? ' <small>(good practice)</small>' : ''}${check.explanation ? `<div class="ex">${escape(check.explanation)}</div>` : ''}</td></tr>`)
      .join('')
    return `<h2>${escape(area.title)} <small style="color:${COLOR[area.status ?? 'not_verified']}">${LABEL[area.status ?? 'not_verified']}</small></h2>
      <p class="files">${escape(area.kind === 'screens' ? `${area.files.length} screens` : area.files.join(', '))}</p>
      ${area.note ? `<p class="note">${escape(area.note)}</p>` : ''}
      ${rows ? `<table>${rows}</table>` : ''}`
  }).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(run.project_name)} – AutoTest report</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:32px auto;padding:0 20px;color:#1f2328}
h1{margin-bottom:4px}h2{margin-top:28px;font-size:18px}small{font-weight:500}.files,.meta{color:#6b7280;font-size:13px;margin:0}
.counts span{display:inline-block;margin-right:16px;font-weight:600}.note{background:#fff7e6;padding:8px 12px;border-radius:6px}
table{border-collapse:collapse;width:100%}td{border-top:1px solid #e5e7eb;padding:8px;vertical-align:top}.ex{color:#4b5563;font-size:13px;margin-top:4px}</style></head>
<body><h1>${escape(run.project_name)}</h1><p class="meta">AutoTest Smart Check · ${escape(new Date(run.finished_at ?? run.started_at).toLocaleString())} · ${escape(run.scan?.framework ?? '')}</p>
<p style="font-size:22px;font-weight:700">${summary.score ?? '–'}% of verified checks passed</p>
<p class="counts">${(['passed', 'failed', 'flagged', 'not_verified'] as const).map((key) => `<span style="color:${COLOR[key]}">${summary[key]} ${LABEL[key]}</span>`).join('')}</p>
${run.scan?.not_found.length ? `<p class="meta">Not found in this app (not checked): ${escape(run.scan.not_found.join(', '))}</p>` : ''}
${run.notes.map((note) => `<p class="note">${escape(note)}</p>`).join('')}
${run.ai_usage ? `<p class="meta">AI use: ${run.ai_usage.calls} calls, ${(run.ai_usage.input_tokens + run.ai_usage.output_tokens).toLocaleString()} tokens (${escape(run.ai_usage.model)})</p>` : ''}
<p class="meta">Failed = broken. Flagged = works but risky. Not verified = could not be tested reliably and is not counted.</p>
${areas}</body></html>`
}

export function downloadReport(run: Run) {
  const blob = new Blob([reportHtml(run)], { type: 'text/html' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `${run.project_name.replace(/[^\w-]+/g, '-')}-autotest-${run.id.slice(0, 6)}.html`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
