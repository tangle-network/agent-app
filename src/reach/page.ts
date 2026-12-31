import { darkTheme, lightTheme, themeToCssVars, type AgentAppTheme } from '../theme'
import { DEFAULT_REACH_ACCEPT, isSpanish, openAsks } from './rules'
import type { ReachService } from './service'
import type { ReachAsk, ReachChannel, ReachReceipt, ReachRequest, ReachUpload } from './types'

export interface ReachPageOptions {
  reach: ReachService
  /** The app's name, shown above who is asking. */
  name: string
  /** Inline SVG from the app's own code, shown beside the name. */
  mark?: string
  theme?: { light: AgentAppTheme; dark?: AgentAppTheme }
}

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const speak = (request: ReachRequest) => {
  const es = isSpanish(request.person.language)
  return { lang: es ? 'es' as const : 'en' as const, from: escape(request.from), t: (en: string, spanish: string) => es ? spanish : en }
}
const alert = (html: string, kind: 'bad' | 'good' = 'bad') => html && `<div class="note ${kind}" role="${kind === 'bad' ? 'alert' : 'status'}">${html}</div>`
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
.note{margin:1rem 0 0;padding:.75rem .875rem;border-radius:.625rem;border:1px solid;color:hsl(var(--foreground))}.bad{border-color:hsl(var(--destructive));background:hsl(var(--destructive)/.08)}.good{border-color:hsl(var(--success));background:hsl(var(--success)/.08)}
.note ul{margin:.25rem 0 0;padding-left:1.1rem}
fieldset{border:0;padding:0;margin:1.5rem 0 0;min-width:0}legend,.label{display:block;padding:0;margin:0 0 .5rem;font-weight:600}.label{margin-top:1.5rem}
.soft{font-weight:400;color:hsl(var(--muted-foreground))}small{display:block;margin-top:.375rem;font-size:.875rem;color:hsl(var(--muted-foreground))}
input[type=file],textarea{display:block;width:100%;font:inherit;color:inherit;background:var(--bg-input);border:1px solid hsl(var(--input));border-radius:.625rem;padding:.75rem}
input[type=file]{border-style:dashed;padding:1rem}
input[type=file]::file-selector-button{font:inherit;font-weight:600;color:inherit;background:hsl(var(--card));border:1px solid hsl(var(--input));border-radius:.5rem;padding:.5rem .875rem;margin:0 .75rem 0 0;cursor:pointer}
.option{display:flex;gap:.75rem;align-items:center;min-height:2.875rem;padding:.5rem .875rem;border:1px solid hsl(var(--input));border-radius:.625rem;cursor:pointer}.option+.option{margin-top:.5rem}.none{display:flex;gap:.625rem;align-items:center;width:fit-content;min-height:2.75rem;margin-top:.25rem;color:hsl(var(--muted-foreground));cursor:pointer}.option:has(:checked){border-color:hsl(var(--primary));box-shadow:0 0 0 1px hsl(var(--primary))}
input[type=radio],input[type=checkbox]{flex:none;width:1.15rem;height:1.15rem;margin:0;accent-color:hsl(var(--primary))}
button{display:block;width:100%;min-height:3rem;margin-top:1.5rem;padding:.75rem 1rem;font:inherit;font-weight:600;color:hsl(var(--primary-foreground));background:hsl(var(--primary));border:0;border-radius:.625rem;cursor:pointer}button:disabled{opacity:.6}
.after{padding:1rem .25rem 0;font-size:.875rem;color:hsl(var(--muted-foreground))}.after a{color:inherit;display:block;width:fit-content;padding:.5rem 0}
:focus-visible{outline:3px solid hsl(var(--ring));outline-offset:2px}`

/** Saves a wait on a phone: says a file is too large before sending it, and stops a second press. */
const SCRIPT = `const f=document.querySelector('form[data-max]');f?.addEventListener('submit',e=>{let n=0;for(const i of f.querySelectorAll('[type=file]'))for(const x of i.files)n+=x.size;
const a=document.getElementById('large');if(n>+f.dataset.max){e.preventDefault();for(const o of document.querySelectorAll('.note'))o.hidden=o!==a;a.scrollIntoView({block:'center'});return}const b=f.querySelector('button');b.disabled=true;b.textContent=b.dataset.busy});
addEventListener('pageshow',e=>{if(e.persisted)location.reload()})`

/** The private page: who asks, what for, and a place to answer. Plain forms, so it needs no script, account or cookie. */
export function createReachPage({ reach, name, mark = '', theme }: ReachPageOptions): (request: Request, token: string) => Promise<Response> {
  const vars = (value: AgentAppTheme) => Object.entries(themeToCssVars(value)).map(([key, color]) => `${key}:${color}`).join(';')
  const dark = theme ? theme.dark : darkTheme
  const colors = `:root{color-scheme:light;${vars(theme?.light ?? lightTheme)}}${dark ? `@media(prefers-color-scheme:dark){:root{color-scheme:dark;${vars(dark)}}}` : ''}`
  const { maxBytes, isOpen } = reach.page, limit = `${Math.floor(maxBytes / 1048576)} MB`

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
    const { lang, from, t } = speak(request)
    const field = (ask: ReachAsk) => {
      const id = `ask-${ask.id}`, label = `${escape(ask.label)}${ask.required === false ? ` <span class="soft">${t('optional', 'opcional')}</span>` : ''}`
      if (ask.kind === 'choice') return `<fieldset><legend>${label}</legend>${ask.options!.map((option) => `<label class="option"><input type="radio" name="${id}" value="${escape(option)}"${typed[ask.id] === option ? ' checked' : ''}><span>${escape(option)}</span></label>`).join('')}</fieldset>`
      // Saying so ends the wait. Leaving the field empty would only bring another reminder.
      const none = ask.required === false ? '' : `<label class="none"><input type="checkbox" name="none-${ask.id}" value="1"${typed[`none-${ask.id}`] ? ' checked' : ''}><span>${t('I don’t have this', 'No lo tengo')}</span></label>`
      if (ask.kind === 'text') return `<label class="label" for="${id}">${label}</label><textarea id="${id}" name="${id}" rows="3" maxlength="10000">${escape(typed[ask.id] ?? '')}</textarea>${none}`
      return `<label class="label" for="${id}">${label}</label><input id="${id}" name="${id}" type="file" multiple accept="${escape((ask.accept ?? DEFAULT_REACH_ACCEPT).join(','))}" aria-describedby="${id}-max"><small id="${id}-max">${t(`A photo, scan or file. Up to ${limit} at a time.`, `Una foto, un escaneo o un archivo. Hasta ${limit} por envío.`)}</small>${none}`
    }
    const until = new Date(request.expiresAt).toLocaleDateString(`${lang}-US`, { month: 'long', day: 'numeric', timeZone: request.person.timezone ?? 'UTC' })
    return html(status, lang, request.title, `<p class="lead"><b dir="auto">${from}</b> ${t('is asking you for', 'te pide')}</p><h1 dir="auto">${escape(request.title)}</h1>${notice}
<p id="large" class="note bad" role="alert" hidden>${tooLarge(request)}</p>
<form method="post" action="?" enctype="multipart/form-data" data-max="${maxBytes}"><input type="hidden" name="submission" value="${crypto.randomUUID()}">${openAsks(request).map(field).join('')}
<label class="label" for="note">${t('Anything to add?', '¿Algo más que agregar?')} <span class="soft">${t('optional', 'opcional')}</span></label><textarea id="note" name="note" rows="2" maxlength="10000" placeholder="${t('A question, or anything they should know', 'Una pregunta o algo que deban saber')}">${escape(typed[''] ?? '')}</textarea>
<button data-busy="${t('Sending…', 'Enviando…')}">${t('Send', 'Enviar')}</button></form>`,
    `${t(`Only ${from} gets what you send. Open until ${until}.`, `Solo ${from} recibe lo que envíes. Abierto hasta el ${until}.`)}${request.channel === 'link' || request.state === 'stopped' ? '' : ` <a href="?stop=1">${t('Stop messages', 'No recibir más mensajes')}</a>`}`)
  }
  const tooLarge = (request: ReachRequest) => speak(request).t(`That is too large. Send up to ${limit} at a time, in parts if you need to. Nothing was saved.`, `Es demasiado grande. Envía hasta ${limit} a la vez, en varias partes si hace falta. No se guardó nada.`)

  /** Says what happened and where to turn, and gives back what was typed. */
  function closed(request: ReachRequest, unsent: string[] = []) {
    const { lang, from, t } = speak(request)
    const why = request.complete ? t(`${from} has what it asked for here.`, `${from} ya tiene lo que pidió aquí.`)
        : request.state === 'answered' || request.state === 'done' ? t(`${from} is not taking more answers here.`, `${from} ya no recibe respuestas aquí.`)
        : request.state === 'cancelled' ? t(`${from} no longer needs this.`, `${from} ya no necesita esto.`) : t('This link has run out.', 'Este enlace venció.')
    return html(unsent.length ? 409 : 410, lang, t('This link is closed', 'Este enlace está cerrado'), `<h1>${t('This link is closed', 'Este enlace está cerrado')}</h1><p>${why} ${t('To reach them, reply to the message this link came in.', 'Para comunicarte, responde al mensaje donde venía este enlace.')}</p>
${alert(unsent.length ? t('What you just sent did not arrive.', 'Lo que acabas de enviar no llegó.') : '')}${unsent.some(Boolean) ? `<label class="label" for="copy">${t('Your words, to copy', 'Tu texto, para copiarlo')}</label><textarea id="copy" rows="5" readonly>${escape(unsent.filter(Boolean).join('\n\n'))}</textarea>` : ''}`)
  }

  function stopping(request: ReachRequest, channel: ReachChannel, done: boolean) {
    const { lang, from, t } = speak(request)
    const title = done ? t('Messages stopped', 'No recibirás más mensajes') : t('Stop messages?', '¿No recibir más mensajes?'), here = channel === 'email' ? t('this email address', 'este correo') : t('this number', 'este número')
    return html(200, lang, title, `<h1>${title}</h1>${done ? `<p role="status">${t(`${from} will not write to ${here} again.`, `${from} no volverá a escribir a ${here}.`)}</p>` : `<p>${t(`${from} will not write to ${here} again. You can still answer on this page.`, `${from} no volverá a escribir a ${here}. Todavía puedes responder en esta página.`)}</p>
<form method="post" action="?stop=1"><button>${t('Stop messages', 'No recibir más mensajes')}</button></form>`}`, isOpen(request) ? `<a href="?">${t('Back to the request', 'Volver a la solicitud')}</a>` : '')
  }

  return async (http, token) => {
    const stop = new URL(http.url).searchParams.has('stop'), post = http.method === 'POST'
    if (!post && http.method !== 'GET' && http.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD, POST' } })
    const seen = http.method === 'GET' && !stop && !ROBOTS.test(http.headers.get('user-agent') ?? '')
    const request = post && stop ? await reach.page.stop(token) : await reach.page.open(token, seen)
    // Nothing is known about this visitor, so both languages and no names.
    if (!request) return html(404, 'en', 'Link not found', '<h1>This link does not work</h1><p>Check that you opened all of it, or ask the person who sent it for a new one.</p><p lang="es">Este enlace no funciona. Revisa que esté completo o pide otro a quien te lo envió.</p>')
    const to = stop ? await reach.page.sentTo(token, request) : null
    if (to) return stopping(request, to.channel, post)
    const open = isOpen(request)
    if (!post) return open ? page(request, 200) : closed(request)
    // Refused before it is read, so a huge upload cannot fill the server's memory. The rest is the form's own text.
    if (!(Number(http.headers.get('content-length') ?? NaN) <= maxBytes + 100_000)) return open ? page(request, 413, alert(tooLarge(request))) : closed(request, [''])
    const form = await http.formData().catch(() => new FormData()), typed: Record<string, string> = {}, files: ReachUpload[] = []
    for (const ask of request.asks) for (const value of form.getAll(`ask-${ask.id}`)) {
      if (typeof value === 'string') typed[ask.id] = lines(value)
      else if (value.size || value.name) files.push({ askId: ask.id, name: value.name, bytes: new Uint8Array(await value.arrayBuffer()) })
    }
    const note = lines(String(form.get('note') ?? '')), kept: Record<string, string> = { ...typed, '': note }
    const declines = request.asks.filter((ask) => form.has(`none-${ask.id}`)).map((ask) => ask.id)
    for (const id of declines) kept[`none-${id}`] = ''
    if (!files.length && !declines.length && !Object.values(kept).some((text) => text.trim())) return open ? page(request, 422, alert(speak(request).t('Attach a file or write an answer first.', 'Adjunta un archivo o escribe una respuesta.'))) : closed(request)
    const receipt = await reach.page.answer(token, { submissionId: String(form.get('submission') ?? ''), answers: typed, declines, files, note })
    const now = await reach.page.open(token) ?? request
    if (!receipt) return closed(now, Object.values(kept))
    return result(now, receipt, kept)
  }

  function result(request: ReachRequest, { received, refused, outcome }: ReachReceipt, typed: Record<string, string>) {
    const { lang, from, t } = speak(request), saved = received.some((item) => item.file?.scan !== 'blocked') || outcome === 'duplicate'
    const bad = alert(refused.length ? `${t('Not saved:', 'No se guardó:')}<ul>${refused.map((file) => `<li><b dir="auto">${escape(file.name)}</b>: ${file.reason}</li>`).join('')}</ul>` : '')
    if (!isOpen(request)) {
      if (!saved) return html(422, lang, t('Not saved', 'No se guardó'), `<h1>${t('Not saved', 'No se guardó')}</h1>${bad}<p>${t(`${from} already has an answer here. To send more, reply to the message this link came in.`, `${from} ya tiene una respuesta aquí. Para enviar algo más, responde al mensaje donde venía este enlace.`)}</p>`)
      // It came after the last answer. It is kept, and nobody has read it yet, so the page says exactly that.
      const late = outcome === 'held', heading = late ? t('Saved', 'Guardado') : t('Done, thank you', 'Listo, gracias')
      const words = late ? t(`${from} already has an answer here, so someone there will look at what you just sent.`, `${from} ya tiene una respuesta aquí, así que alguien revisará lo que acabas de enviar.`)
        : request.complete ? t(`${from} has it. You can close this page.`, `${from} ya lo tiene. Puedes cerrar esta página.`)
          : t(`${from} has what you sent and knows you do not have the rest. You can close this page.`, `${from} tiene lo que enviaste y sabe que no tienes lo demás. Puedes cerrar esta página.`)
      return html(200, lang, heading, `<h1>${heading}</h1><p role="status">${words}</p>${bad}`)
    }
    const again = received.some((item) => item.state === 'held' && item.askId && request.answered.includes(item.askId))
    const good = saved ? t(`Saved. ${from} has it.`, `Guardado. ${from} ya lo tiene.`)
      + (again ? t(' You had already answered part of it, so someone there will look at both.', ' Ya habías respondido una parte, así que alguien revisará las dos.') : '') + (outcome === 'held' ? '' : t(' What is below is still needed.', ' Todavía falta lo de abajo.')) : ''
    return page(request, saved ? 200 : 422, alert(good, 'good') + bad, saved ? {} : typed)
  }
}
