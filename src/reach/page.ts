import { darkTheme, lightTheme, themeToCssVars, type AgentAppTheme } from '../theme'
import { DEFAULT_REACH_ACCEPT, isSpanish, openAsks, takesAnswers } from './rules'
import type { ReachService } from './service'
import type { ReachAsk, ReachReceipt, ReachRequest, ReachUpload } from './types'

export interface ReachPageOptions {
  reach: ReachService
  /** The app's name, shown above who is asking. */
  name: string
  /** Inline SVG from the app's own code, shown beside the name. */
  mark?: string
  theme?: { light: AgentAppTheme; dark?: AgentAppTheme }
  /** Most bytes one press of Send may carry. Defaults to 25 MB. */
  maxBytes?: number
}

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
/** Forms send Windows line ends. */
const lines = (value: string) => value.replaceAll('\r\n', '\n')
/** Link previews and mail scanners fetch the page without anyone reading it. */
const ROBOTS = /bot|crawl|spider|preview|scan|facebookexternalhit|whatsapp|slack/i

const CSS = `*{box-sizing:border-box}
body{margin:0;padding:clamp(1rem,6vh,4rem) 1rem 2rem;background:hsl(var(--background));color:hsl(var(--foreground));font:1rem/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%;overflow-wrap:anywhere}
main,.app,.after{width:min(100%,33rem);margin:0 auto}
.app{display:flex;gap:.5rem;align-items:center;padding:0 .25rem 1rem;font-weight:600}.app svg{width:1.5rem;height:1.5rem}
main{background:hsl(var(--card));border:1px solid hsl(var(--border));border-radius:1rem;padding:clamp(1.25rem,5vw,2rem)}
h1{font-size:clamp(1.5rem,6vw,1.875rem);line-height:1.2;letter-spacing:-.02em;margin:.25rem 0 0;text-wrap:balance}
p{margin:.75rem 0 0;color:hsl(var(--muted-foreground))}.lead{margin:0}.lead b{color:hsl(var(--foreground))}
.note{padding:.75rem .875rem;border-radius:.625rem;border:1px solid;color:hsl(var(--foreground))}.bad{border-color:hsl(var(--destructive));background:hsl(var(--destructive)/.08)}.good{border-color:hsl(var(--success));background:hsl(var(--success)/.08)}
.note ul{margin:.25rem 0 0;padding-left:1.1rem}
fieldset{border:0;padding:0;margin:1.5rem 0 0;min-width:0}legend,.label{display:block;padding:0;margin:0 0 .5rem;font-weight:600}.label{margin-top:1.5rem}
.soft{font-weight:400;color:hsl(var(--muted-foreground))}small{display:block;margin-top:.375rem;font-size:.875rem;color:hsl(var(--muted-foreground))}
input[type=file],textarea{display:block;width:100%;font:inherit;color:inherit;background:var(--bg-input);border:1px solid hsl(var(--input));border-radius:.625rem;padding:.75rem}
input[type=file]{border-style:dashed;padding:1rem}
input[type=file]::file-selector-button{font:inherit;font-weight:600;color:inherit;background:hsl(var(--card));border:1px solid hsl(var(--input));border-radius:.5rem;padding:.5rem .875rem;margin:0 .75rem 0 0;cursor:pointer}
.option{display:flex;gap:.75rem;align-items:center;min-height:2.875rem;padding:.5rem .875rem;border:1px solid hsl(var(--input));border-radius:.625rem;cursor:pointer}.option+.option{margin-top:.5rem}.option:has(:checked){border-color:hsl(var(--primary));box-shadow:0 0 0 1px hsl(var(--primary))}
input[type=radio]{width:1.15rem;height:1.15rem;margin:0;accent-color:hsl(var(--primary))}
button{display:block;width:100%;min-height:3rem;margin-top:1.5rem;padding:.75rem 1rem;font:inherit;font-weight:600;color:hsl(var(--primary-foreground));background:hsl(var(--primary));border:0;border-radius:.625rem;cursor:pointer}button:disabled{opacity:.6}
.after{padding:1rem .25rem 0;font-size:.875rem;color:hsl(var(--muted-foreground))}.after a{color:inherit;display:inline-block;padding:.5rem 0}
:focus-visible{outline:3px solid hsl(var(--ring));outline-offset:2px}`

/** Saves a wait on a phone: says a file is too large before sending it, and stops a second press. */
const SCRIPT = `const f=document.querySelector('form[data-max]');f?.addEventListener('submit',e=>{let n=0;for(const i of f.querySelectorAll('[type=file]'))for(const x of i.files)n+=x.size;
const a=document.getElementById('large');if(n>+f.dataset.max){e.preventDefault();a.hidden=false;a.scrollIntoView({block:'center'});return}const b=f.querySelector('button');b.disabled=true;b.textContent=b.dataset.busy});
addEventListener('pageshow',e=>{if(e.persisted)location.reload()})`

/** The private page: who asks, what for, and a place to answer. Plain forms, so it needs no script, account or cookie. */
export function createReachPage({ reach, name, mark = '', theme, maxBytes = 25 * 1024 * 1024 }: ReachPageOptions): (request: Request, token: string) => Promise<Response> {
  const vars = (value: AgentAppTheme) => Object.entries(themeToCssVars(value)).map(([key, color]) => `${key}:${color}`).join(';')
  const dark = theme ? theme.dark : darkTheme
  const colors = `:root{color-scheme:light;${vars(theme?.light ?? lightTheme)}}${dark ? `@media(prefers-color-scheme:dark){:root{color-scheme:dark;${vars(dark)}}}` : ''}`
  const limit = `${Math.floor(maxBytes / 1048576)} MB`

  function html(status: number, lang: 'en' | 'es', title: string, main: string, after = '') {
    const nonce = crypto.randomUUID()
    return new Response(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · ${escape(name)}</title><style nonce="${nonce}">${colors}${CSS}</style></head>
<body><div class="app">${mark}<span>${escape(name)}</span></div><main>${main}</main>${after && `<div class="after">${after}</div>`}<script nonce="${nonce}">${SCRIPT}</script></body></html>`, {
      status, headers: {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow',
        'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      },
    })
  }

  /** `typed` is put back after a problem, so nobody writes anything twice. It is keyed by ask, with the note under ''. */
  function page(request: ReachRequest, status: number, notice = '', typed: Record<string, string> = {}) {
    const es = isSpanish(request.person.language), t = (en: string, spanish: string) => es ? spanish : en
    const from = `<b dir="auto">${escape(request.from)}</b>`, asks = openAsks(request)
    const field = (ask: ReachAsk) => {
      const id = `ask-${ask.id}`, label = `${escape(ask.label)}${ask.required === false ? ` <span class="soft">${t('optional', 'opcional')}</span>` : ''}`
      if (ask.kind === 'choice') return `<fieldset><legend>${label}</legend>${ask.options!.map((option) => `<label class="option"><input type="radio" name="${id}" value="${escape(option)}"${typed[ask.id] === option ? ' checked' : ''}><span>${escape(option)}</span></label>`).join('')}</fieldset>`
      if (ask.kind === 'text') return `<label class="label" for="${id}">${label}</label><textarea id="${id}" name="${id}" rows="3" maxlength="10000">${escape(typed[ask.id] ?? '')}</textarea>`
      return `<label class="label" for="${id}">${label}</label><input id="${id}" name="${id}" type="file" multiple accept="${escape((ask.accept ?? DEFAULT_REACH_ACCEPT).join(','))}" aria-describedby="${id}-max"><small id="${id}-max">${t(`A photo, scan or file. Up to ${limit} at a time.`, `Una foto, un escaneo o un archivo. Hasta ${limit} por envío.`)}</small>`
    }
    const until = new Date(request.expiresAt).toLocaleDateString(es ? 'es-US' : 'en-US', { month: 'long', day: 'numeric', timeZone: request.person.timezone ?? 'UTC' })
    return html(status, es ? 'es' : 'en', request.title, `<p class="lead">${es ? `${from} te pide` : `${from} is asking you for`}</p><h1 dir="auto">${escape(request.title)}</h1>${notice}
<p id="large" class="note bad" role="alert" hidden>${tooLarge(es)}</p>
<form method="post" action="?" enctype="multipart/form-data" data-max="${maxBytes}"><input type="hidden" name="submission" value="${crypto.randomUUID()}">${asks.map(field).join('')}
<label class="label" for="note">${t('Anything to add?', '¿Algo más que agregar?')} <span class="soft">${t('optional', 'opcional')}</span></label><textarea id="note" name="note" rows="2" maxlength="10000" placeholder="${t('For example, if you don’t have it', 'Por ejemplo, si no lo tienes')}">${escape(typed[''] ?? '')}</textarea>
<button data-busy="${t('Sending…', 'Enviando…')}">${t('Send', 'Enviar')}</button></form>`,
    `${es ? `Solo ${escape(request.from)} recibe lo que envíes. Abierto hasta el ${until}.` : `Only ${escape(request.from)} gets what you send. Open until ${until}.`}${request.channel === 'link' || request.state === 'stopped' ? '' : ` <a href="?stop=1">${t('Stop messages', 'No recibir más mensajes')}</a>`}`)
  }
  const tooLarge = (es: boolean) => es ? `Es demasiado grande. Envía hasta ${limit} a la vez, en varias partes si hace falta. No se guardó nada.` : `That is too large. Send up to ${limit} at a time, in parts if you need to. Nothing was saved.`

  /** Says what happened and where to turn, and gives back what was typed. */
  function closed(request: ReachRequest, unsent: string[] = []) {
    const es = isSpanish(request.person.language), t = (en: string, spanish: string) => es ? spanish : en, from = escape(request.from)
    const why = request.state === 'answered' || request.state === 'done' ? t(`${from} has what it asked for here.`, `${from} ya tiene lo que pidió aquí.`)
      : request.state === 'replaced' ? t(`${from} replaced this link. Use the one in their newest message.`, `${from} cambió este enlace. Usa el de su mensaje más reciente.`)
        : request.state === 'cancelled' ? t(`${from} no longer needs this.`, `${from} ya no necesita esto.`) : t('This link has run out.', 'Este enlace venció.')
    return html(unsent.length ? 409 : 410, es ? 'es' : 'en', t('This link is closed', 'Este enlace está cerrado'), `<h1>${t('This link is closed', 'Este enlace está cerrado')}</h1><p>${why} ${t('To reach them, reply to the message this link came in.', 'Para comunicarte, responde al mensaje donde venía este enlace.')}</p>
${unsent.length ? `<p class="note bad" role="alert">${t('What you just sent did not arrive.', 'Lo que acabas de enviar no llegó.')}</p>` : ''}${unsent.some(Boolean) ? `<label class="label" for="copy">${t('Your words, to copy', 'Tu texto, para copiarlo')}</label><textarea id="copy" rows="5" readonly>${escape(unsent.filter(Boolean).join('\n\n'))}</textarea>` : ''}`)
  }

  function stopping(request: ReachRequest, done: boolean) {
    const es = isSpanish(request.person.language), t = (en: string, spanish: string) => es ? spanish : en, from = escape(request.from)
    const title = done ? t('Messages stopped', 'No recibirás más mensajes') : t('Stop messages?', '¿No recibir más mensajes?'), how = request.channel === 'email' ? t('email', 'correo') : t('phone', 'teléfono')
    return html(200, es ? 'es' : 'en', title, `<h1>${title}</h1>${done ? `<p role="status">${t(`${from} will not write to you by ${how} here again.`, `${from} no volverá a escribirte por ${how} aquí.`)}</p>` : `<p>${t(`${from} will stop writing to this ${how} address or number.`, `${from} dejará de escribir a esta dirección o número de ${how}.`)}</p>
<form method="post" action="?stop=1"><button>${t('Stop messages', 'No recibir más mensajes')}</button></form>`}`, takesAnswers(request, Date.now()) ? `<a href="?">${t('Back to the request', 'Volver a la solicitud')}</a>` : '')
  }

  return async (http, token) => {
    const stop = new URL(http.url).searchParams.has('stop'), post = http.method === 'POST'
    if (!post && http.method !== 'GET' && http.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD, POST' } })
    const seen = http.method === 'GET' && !stop && !ROBOTS.test(http.headers.get('user-agent') ?? '')
    const request = post && stop ? await reach.page.stop(token) : await reach.page.open(token, seen)
    // Nothing is known about this visitor, so both languages and no names.
    if (!request) return html(404, 'en', 'Link not found', '<h1>This link does not work</h1><p>Check that you opened all of it, or ask the person who sent it for a new one.</p><p lang="es">Este enlace no funciona. Revisa que esté completo o pide otro a quien te lo envió.</p>')
    const es = isSpanish(request.person.language), alert = (text: string, kind = 'bad') => `<div class="note ${kind}" role="${kind === 'bad' ? 'alert' : 'status'}">${text}</div>`
    if (stop) return stopping(request, post)
    const open = takesAnswers(request, Date.now())
    if (!post) return open ? page(request, 200) : closed(request)
    // Refused before it is read, so a huge upload cannot fill the server's memory. The rest is the form's own text.
    if (!(Number(http.headers.get('content-length') ?? NaN) <= maxBytes + 100_000)) return page(request, 413, alert(tooLarge(es)))
    const form = await http.formData().catch(() => new FormData()), typed: Record<string, string> = {}, files: ReachUpload[] = []
    for (const ask of request.asks) for (const value of form.getAll(`ask-${ask.id}`)) {
      if (typeof value === 'string') typed[ask.id] = lines(value)
      else if (value.size || value.name) files.push({ askId: ask.id, name: value.name, bytes: new Uint8Array(await value.arrayBuffer()) })
    }
    const note = lines(String(form.get('note') ?? '')), kept = { ...typed, '': note }
    if (!files.length && !Object.values(kept).some((text) => text.trim())) return open ? page(request, 422, alert(es ? 'Adjunta un archivo o escribe una respuesta.' : 'Attach a file or write an answer first.')) : closed(request)
    const receipt = await reach.page.answer(token, { submissionId: String(form.get('submission') ?? ''), answers: typed, files, note })
    const now = await reach.page.open(token) ?? request
    if (!receipt) return closed(now, Object.values(kept))
    return result(now, receipt, kept)
  }

  function result(request: ReachRequest, receipt: ReachReceipt, typed: Record<string, string>) {
    const es = isSpanish(request.person.language), from = escape(request.from), saved = receipt.received.some((item) => item.file?.scan !== 'blocked') || receipt.outcome === 'duplicate'
    const refused = receipt.refused.map((file) => `<li><b dir="auto">${escape(file.name)}</b>: ${file.reason}</li>`).join('')
    const bad = refused && `<div class="note bad" role="alert">${es ? 'No se guardó:' : 'Not saved:'}<ul>${refused}</ul></div>`
    if (!takesAnswers(request, Date.now())) return html(200, es ? 'es' : 'en', es ? 'Recibido' : 'Received', `<h1>${es ? 'Listo, gracias' : 'Done, thank you'}</h1><p role="status">${es ? `${from} ya lo tiene. Puedes cerrar esta página.` : `${from} has it. You can close this page.`}</p>${bad}`)
    const good = saved ? `<div class="note good" role="status">${es ? `Guardado. ${from} ya lo tiene.` : `Saved. ${from} has it.`} ${receipt.outcome === 'filed' || receipt.outcome === 'duplicate' ? es ? 'Todavía falta lo de abajo.' : 'What is below is still needed.' : ''}</div>` : ''
    return page(request, saved ? 200 : 422, good + bad, saved ? {} : typed)
  }
}
